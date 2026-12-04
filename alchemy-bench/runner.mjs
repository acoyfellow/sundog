import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ALCHEMY_TASKS } from "./tasks.mjs";
import {
  applyDeterministicWorkersSanitizer,
  computeArmCostUsd,
  MODEL_STRONG,
} from "../edge/pipeline.mjs";
import { typecheckWorkersTs } from "../kernel/typecheck.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CF4B = path.resolve(REPO, "../cf4b");
const KEY_FILE = fs
  .readdirSync(path.join(CF4B, ".local"))
  .find((f) => f.startsWith("gw_bench_"));
const GW_KEY = fs.readFileSync(path.join(CF4B, ".local", KEY_FILE), "utf8").trim();
const GW_URL = "https://sundog-gw.customer0.dev/v1/chat/completions";
const ALCHEMY_BIN = path.join(HERE, "node_modules", ".bin", "alchemy");
const PROFILE = "customer0";
const MAX_TURNS = 8;
const MAX_TOKENS = 2800;

function scrubPaths(s) {
  return String(s || "")
    .replace(/(?:file:\/\/)?\/Users\/[^\s"'`:)]+/g, "<workspace>")
    .replace(/<!DOCTYPE html[\s\S]*$/i, "[Cloudflare HTML error page]")
    .replace(/<!doctype html[\s\S]*$/i, "[Cloudflare HTML error page]");
}

const args = process.argv.slice(2);
const onlyTask = args.includes("--task") ? args[args.indexOf("--task") + 1] : null;
const onlyArm = args.includes("--arm") ? args[args.indexOf("--arm") + 1] : null;
const mergeMode = args.includes("--merge");

const RAW_SYSTEM = [
  "You are a coding agent building and repairing Cloudflare Workers + Alchemy (@alchemy.run/cloudflare, @alchemy.run/domain) projects.",
  "You have 4 tools. Reply ONLY with ONE valid JSON object per turn (no markdown fences around the JSON):",
  '1) {"tool":"read_file","args":{"path":"src/index.ts"}}',
  '2) {"tool":"write_file","args":{"path":"src/index.ts","content":"<full file text>"}}',
  '3) {"tool":"run_tests","args":{}}',
  '4) {"tool":"finish","args":{"summary":"<short summary>"}}',
  "Write complete, valid TypeScript files (do not use placeholders or ellipses).",
].join("\n");

const SUNDOG_SYSTEM = [
  "You are Sundog, a state-grounded Cloudflare + Alchemy (@alchemy.run/cloudflare, @alchemy.run/domain) coding agent.",
  "PREFERRED MULTI-FILE WRITE FORMAT (zero JSON-escaping needed): Emit one or more `=== FILE: <relative_path> ===` blocks directly, and Layer 1.5 will write every file and run real TypeScript + Domain Story tests automatically!",
  "Or reply with ONE JSON tool object: `{\"tool\":\"run_tests\",\"args\":{}}` or `{\"tool\":\"finish\",\"args\":{\"summary\":\"...\"}}`.",
  "CLOUDFLARE + ALCHEMY DOMAIN LESSONS:",
  "- Import `DurableObject` from `cloudflare:workers`; NEVER import `KVNamespace`, `D1Database`, `R2Bucket`, `Queue`, `MessageBatch`, or `DurableObjectNamespace` from `cloudflare:workers` (they are ambient globals).",
  "- D1 uses `.prepare(...).bind(...).run() / .all() / .first()` and `result.meta.last_row_id` (NEVER `.execute()` or `.lastInsertId`).",
  "- R2 has NO `.copy()` (use `get + put + delete`); content-type is `obj.httpMetadata?.contentType`, custom metadata is `obj.customMetadata`, ETag is `obj.httpEtag`. For DO -> R2 cold archival, strictly order `R2.put(hashKey, payload)` -> commit pointer in DO storage -> clear hot events.",
  "- KV list pagination uses `let cursor: string | undefined` and loops until `res.list_complete` is true (NEVER `if (!res.cursor)`).",
  "- Queues Worker exports `async queue(batch: MessageBatch<T>, env: Env): Promise<void>` and calls `msg.ack()` after persisting.",
  "- DurableObject subclasses take ONLY 1 argument in `async fetch(request: Request): Promise<Response>` and access `this.ctx.storage` (always explicitly typed, e.g. `await this.ctx.storage.get<string>(key)`) and `this.env as Env` (NEVER `this.state`). Guard path segments / regex captures before using as `string` (`if (!id) return Response.json({ error: 'bad_request' }, { status: 400 })`). Always obtain stubs by name via `env.MY_DO.get(env.MY_DO.idFromName(name))` (NEVER `idFromString(name)` on arbitrary string names, which throws HTTP 500 at runtime).",
  "- `@alchemy.run/domain` has NO `Domain.Decision` API. `Command` and `Event` constructors and instances take flat input fields ONLY (NEVER `{ target, input }`): read `cmd.<field>` and `e.<field>` directly. Every `decide` handler MUST return `[new Event(...)]` directly on accept or `new MyRejection(...)` directly on reject, and `evolve` MUST narrow `s._tag` before reading variant fields. Use `as const` on `_tag` literals when returning discriminated states.",
  "- Do NOT wrap `=== FILE: ... ===` blocks inside JSON `{ ... }`.",
].join("\n");

function extractFencedFiles(text) {
  const s = String(text || "");
  const out = [];
  const re = /===\s*(?:FILE:\s*)?((?:src\/[^\s=]+|alchemy\.run\.ts))\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*(?:FILE:\s*)?(?:src\/|alchemy\.run\.ts)|$))/gi;
  for (const m of s.matchAll(re)) {
    let body = m[2].trim();
    if (/^@@\s/m.test(body) && !/import\s+/.test(body)) continue;
    const fence = body.match(/```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```/);
    if (fence) {
      body = fence[1].trim();
    } else {
      body = body
        .replace(/^```[a-zA-Z0-9_-]*\s*\n?/, "")
        .split(/\n(?:```|===\s*END|\s*This file\b|\s*All tests\b)/i)[0]
        .trim();
    }
    body = body.replace(/;\s*\n\s*\}\s*$/, ";");
    out.push({ path: m[1].trim(), content: body + "\n" });
  }
  return out;
}

function parseAction(text, arm) {
  const s = String(text || "").trim();
  if (arm === "sundog") {
    const files = extractFencedFiles(s);
    if (files.length > 0) {
      return { tool: "write_files_batch", args: { files } };
    }
  }
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try {
      const obj = JSON.parse(s.slice(a, b + 1));
      if (obj && typeof obj.tool === "string") return obj;
      if (arm === "sundog" && obj && typeof obj.path === "string" && typeof obj.content === "string") {
        return { tool: "write_file", args: obj };
      }
    } catch {}
  }
  return null;
}

async function callGw(messages, bypassLessons) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const t0 = performance.now();
    try {
      const res = await fetch(GW_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${GW_KEY}`,
        },
        body: JSON.stringify({
          model: MODEL_STRONG,
          messages,
          max_tokens: MAX_TOKENS,
          temperature: 0,
          sundog_force_tier: "workers_ai",
          sundog_bypass_lessons: bypassLessons,
        }),
        signal: AbortSignal.timeout(90000),
      });
      if (!res.ok) {
        const body = await res.text();
        if (res.status >= 500 && attempt === 0) {
          lastErr = new Error(`Gateway HTTP ${res.status}: ${body}`);
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        throw new Error(`Gateway HTTP ${res.status}: ${body}`);
      }
      const d = await res.json();
      const ms = Math.max(1, Math.round(performance.now() - t0));
      const content = String(d?.choices?.[0]?.message?.content || "").trim();
      const u = d?.usage || {};
      const pt = Number(u.prompt_tokens || Math.ceil(JSON.stringify(messages).length / 4));
      const ct = Number(u.completion_tokens || Math.ceil(content.length / 4));
      const neurons = Number(u.neurons || 0);
      const costUsd = Number(computeArmCostUsd(MODEL_STRONG, pt, ct, neurons).toFixed(7));
      return { content, ms, pt, ct, totalTokens: pt + ct, neurons, costUsd };
    } catch (e) {
      lastErr = e;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
    }
  }
  throw lastErr;
}

function setupWorkspace(workDir, task) {
  fs.mkdirSync(workDir, { recursive: true });
  fs.symlinkSync(path.join(HERE, "node_modules"), path.join(workDir, "node_modules"));
  fs.copyFileSync(path.join(HERE, "tsconfig.json"), path.join(workDir, "tsconfig.json"));
  fs.copyFileSync(path.join(HERE, "package.json"), path.join(workDir, "package.json"));
  for (const [rel, content] of Object.entries(task.files)) {
    const abs = path.join(workDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

function runShell(cmd, cwd, timeoutMs = 45000) {
  const res = spawnSync("bash", ["-lc", cmd], {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    env: {
      ...process.env,
      PATH: `${path.join(HERE, "node_modules", ".bin")}:${process.env.PATH}`,
    },
  });
  const out = `${res.stdout || ""}${res.stderr ? "\n" + res.stderr : ""}`.trim();
  return {
    code: typeof res.status === "number" ? res.status : 1,
    output: out.slice(0, 3000),
  };
}

function extractWorkersDevUrl(text, workDir) {
  const m = String(text || "").match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i);
  if (m) return m[0];
  const stateRoot = path.join(workDir, ".alchemy");
  if (fs.existsSync(stateRoot)) {
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          const hit = walk(p);
          if (hit) return hit;
        } else if (ent.name.endsWith(".json")) {
          const raw = fs.readFileSync(p, "utf8");
          const hit = raw.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i);
          if (hit) return hit[0];
        }
      }
      return null;
    };
    const found = walk(stateRoot);
    if (found) return found;
  }
  return null;
}

async function waitForUrlReachable(baseUrl, timeoutMs = 45000) {
  const host = new URL(baseUrl).hostname;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const doh = await fetch(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
        { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(4000) },
      );
      if (doh.ok) {
        const j = await doh.json();
        if (Array.isArray(j.Answer) && j.Answer.length > 0) break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  await new Promise((r) => setTimeout(r, 2000));
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(5000) });
      const ct = res.headers.get("content-type") || "";
      const body = await res.text();
      if (ct.includes("application/json") || (res.status < 520 && !body.includes("<!doctype html") && !body.includes("<!DOCTYPE html"))) {
        return true;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function runArm(task, arm, runTag) {
  const shortTask = task.id.split("-").slice(0, 2).join("");
  const stage = `ab-${runTag}-${shortTask}-${arm}`;
  const benchHost = `${stage}.customer0.dev`;
  const workDir = path.join(HERE, ".runs", runTag, `${task.id}-${arm}`);
  setupWorkspace(workDir, task);

  const fileList = Object.keys(task.files).join(", ");
  const initialSnapshot = Object.entries(task.files)
    .map(([f, c]) => `=== FILE: ${f} ===\n${c}`)
    .join("\n\n");

  const messages = [
    { role: "system", content: arm === "sundog" ? SUNDOG_SYSTEM : RAW_SYSTEM },
    {
      role: "user",
      content: `TASK: ${task.title}\n\n${task.prompt}\n\nWorkspace files (${fileList}):\n\n${initialSnapshot}\n\n${
        arm === "sundog"
          ? "Emit your complete updated file(s) using `=== FILE: <path> ===` headers right now (do NOT call finish before writing the updated files!)."
          : "Start by editing the needed file(s) with write_file, run run_tests, and call finish when ready."
      }`,
    },
  ];

  let turns = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;
  let llmMs = 0;
  let lastTestExit = null;
  let groundingBlocks = 0;
  let lastFailedAttempt = null;
  const counterfactuals = [];
  const trace = [];
  const tStart = performance.now();

  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    turns = turn;
    let resp;
    try {
      resp = await callGw(messages, arm === "raw");
    } catch (e) {
      trace.push({ turn, tool: "error", detail: scrubPaths(String(e)).slice(0, 180) });
      break;
    }
    totalTokens += resp.totalTokens;
    totalCostUsd = Number((totalCostUsd + resp.costUsd).toFixed(7));
    llmMs += resp.ms;

    const action = parseAction(resp.content, arm);
    messages.push({ role: "assistant", content: resp.content || "(empty)" });

    if (!action) {
      trace.push({ turn, tool: "unparsed", detail: resp.content.slice(0, 140) });
      messages.push({
        role: "user",
        content:
          arm === "sundog"
            ? "Emit `=== FILE: <path> ===` blocks with the complete file content, or reply with JSON `{\"tool\":\"finish\",\"args\":{\"summary\":\"done\"}}`."
            : 'Invalid tool call. Reply ONLY with one JSON object: {"tool":"write_file"|"read_file"|"run_tests"|"finish","args":{...}}.',
      });
      continue;
    }

    const tool = action.tool;
    const tArgs = action.args || {};

    if (tool === "write_files_batch") {
      const written = [];
      for (const f of tArgs.files || []) {
        const rel = String(f.path || "").replace(/^\/+/, "");
        const abs = path.resolve(workDir, rel);
        if (!abs.startsWith(workDir) || rel.includes("story.test.ts") || rel.startsWith("node_modules")) continue;
        let content = String(f.content ?? "");
        if (rel.endsWith(".ts")) {
          const cleaned = applyDeterministicWorkersSanitizer("workers_code", content);
          content = cleaned.text;
        }
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, "utf8");
        written.push(`${rel} (${content.length}B)`);
      }
      const r = runShell(task.testCmd, workDir, 45000);
      lastTestExit = r.code;
      trace.push({ turn, tool: "write_files+tsc", files: written, exitCode: r.code, snippet: scrubPaths(r.output).slice(0, 180) });
      if (r.code !== 0) {
        lastFailedAttempt = {
          turn,
          diagnostic: scrubPaths(r.output).slice(0, 500),
          files: (tArgs.files || []).map((f) => ({ path: f.path, content: String(f.content || "").slice(0, 2000) })),
        };
      }
      if (r.code === 0) {
        if (lastFailedAttempt) {
          counterfactuals.push({
            kind: "intra_arm_repair",
            taskId: task.id,
            category: task.category,
            arm,
            turnFail: lastFailedAttempt.turn,
            turnPass: turn,
            diagnostic: lastFailedAttempt.diagnostic,
            brokenFiles: lastFailedAttempt.files,
            fixedFiles: (tArgs.files || []).map((f) => ({ path: f.path, content: String(f.content || "").slice(0, 2000) })),
          });
          lastFailedAttempt = null;
        }
        trace.push({ turn, tool: "auto_verified_finish", summary: "All tsc + Domain Story tests passed (exit_code=0)." });
        break;
      }
      messages.push({
        role: "user",
        content: `Layer 1.5 wrote ${written.join(", ")} and ran \`${task.testCmd}\` (exit_code=${r.code}):\n${r.output}\nEmit corrected \`=== FILE: <path> ===\` block(s) for any file with errors.`,
      });
      continue;
    }

    if (tool === "read_file") {
      const rel = String(tArgs.path || "").replace(/^\/+/, "");
      const abs = path.resolve(workDir, rel);
      if (!abs.startsWith(workDir) || !fs.existsSync(abs)) {
        trace.push({ turn, tool, path: rel, ok: false });
        messages.push({ role: "user", content: `Tool result (read_file ${rel}): file not found.` });
      } else {
        const body = fs.readFileSync(abs, "utf8");
        trace.push({ turn, tool, path: rel, ok: true });
        messages.push({ role: "user", content: `Tool result (read_file ${rel}):\n${body}` });
      }
      continue;
    }

    if (tool === "write_file") {
      const rel = String(tArgs.path || "").replace(/^\/+/, "");
      const abs = path.resolve(workDir, rel);
      if (!abs.startsWith(workDir) || rel.includes("story.test.ts") || rel.startsWith("node_modules")) {
        trace.push({ turn, tool, path: rel, ok: false, reason: "forbidden_path" });
        messages.push({ role: "user", content: `Tool result (write_file ${rel}): DENIED (cannot modify test files or paths outside workspace).` });
        continue;
      }
      let content = String(tArgs.content ?? "");
      if (arm === "sundog" && rel.endsWith(".ts")) {
        const cleaned = applyDeterministicWorkersSanitizer("workers_code", content);
        content = cleaned.text;
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
      lastTestExit = null;
      trace.push({ turn, tool, path: rel, bytes: content.length, ok: true });
      if (arm === "sundog") {
        const r = runShell(task.testCmd, workDir, 45000);
        lastTestExit = r.code;
        trace.push({ turn, tool: "layer15_tsc", exitCode: r.code, snippet: scrubPaths(r.output).slice(0, 180) });
        messages.push({
          role: "user",
          content: `Tool result (write_file ${rel}): wrote ${content.length} bytes.\nLayer 1.5 auto-verification (\`${task.testCmd}\`, exit_code=${r.code}):\n${r.output || "(passed — 0 errors)"}`,
        });
      } else {
        messages.push({ role: "user", content: `Tool result (write_file ${rel}): wrote ${content.length} bytes.` });
      }
      continue;
    }

    if (tool === "run_tests") {
      const r = runShell(task.testCmd, workDir, 45000);
      lastTestExit = r.code;
      trace.push({ turn, tool, exitCode: r.code, snippet: scrubPaths(r.output).slice(0, 180) });
      messages.push({
        role: "user",
        content: `Tool result (run_tests exit_code=${r.code}):\n${r.output || "(no output — passed)"}`,
      });
      continue;
    }

    if (tool === "finish") {
      if (arm === "sundog" && lastTestExit !== 0 && turn < MAX_TURNS) {
        groundingBlocks++;
        const r = runShell(task.testCmd, workDir, 45000);
        lastTestExit = r.code;
        if (r.code !== 0) {
          trace.push({ turn, tool: "finish_blocked", exitCode: r.code, snippet: scrubPaths(r.output).slice(0, 160) });
          messages.push({
            role: "user",
            content: `Claim-Before-Act Gate BLOCKED finish: run_tests exited ${r.code}.\n${r.output}\nFix the errors with write_file and re-run run_tests before finishing.`,
          });
          continue;
        }
      }
      trace.push({ turn, tool: "finish", summary: String(tArgs.summary || "").slice(0, 120) });
      break;
    }

    trace.push({ turn, tool: "unknown", detail: tool });
    messages.push({ role: "user", content: `Unknown tool "${tool}". Use read_file, write_file, run_tests, or finish.` });
  }

  const finalLocal = runShell(task.testCmd, workDir, 45000);
  const localPassed = finalLocal.code === 0;

  let deployed = false;
  let deployMs = 0;
  let deployError = "";
  let liveUrl = null;
  let livePassed = false;
  let liveChecks = [];
  let destroyed = false;
  let destroyExit = null;

  try {
    const tDep = performance.now();
    const dep = spawnSync(
      ALCHEMY_BIN,
      ["deploy", "--profile", PROFILE, "--stage", stage, "--yes", "--no-input"],
      {
        cwd: workDir,
        encoding: "utf8",
        timeout: 120000,
        env: {
          ...process.env,
          SUNDOG_BENCH_HOST: benchHost,
          PATH: `${path.join(HERE, "node_modules", ".bin")}:${process.env.PATH}`,
        },
      },
    );
    deployMs = Math.round(performance.now() - tDep);
    const depOut = `${dep.stdout || ""}\n${dep.stderr || ""}`.trim();
    liveUrl = dep.status === 0 ? `https://${benchHost}` : extractWorkersDevUrl(depOut, workDir);

    if (dep.status === 0 && liveUrl) {
      deployed = true;
      await waitForUrlReachable(liveUrl, 45000);
      const liveRes = await task.verifyLive(liveUrl);
      livePassed = Boolean(liveRes.passed);
      liveChecks = liveRes.checks || [];
    } else {
      deployError = scrubPaths(depOut).slice(-500);
    }
  } catch (e) {
    deployError = scrubPaths(String(e)).slice(0, 400);
  } finally {
    const des = spawnSync(
      ALCHEMY_BIN,
      ["destroy", "--profile", PROFILE, "--stage", stage, "--yes", "--no-input"],
      {
        cwd: workDir,
        encoding: "utf8",
        timeout: 120000,
        env: {
          ...process.env,
          SUNDOG_BENCH_HOST: benchHost,
          PATH: `${path.join(HERE, "node_modules", ".bin")}:${process.env.PATH}`,
        },
      },
    );
    destroyExit = typeof des.status === "number" ? des.status : 1;
    destroyed = destroyExit === 0;
  }

  const wallMs = Math.round(performance.now() - tStart);
  const passed = localPassed && deployed && livePassed && destroyed;
  let finalSrc = "";
  try {
    const idxPath = path.join(workDir, "src/index.ts");
    if (fs.existsSync(idxPath)) finalSrc = fs.readFileSync(idxPath, "utf8").slice(0, 2500);
  } catch {}
  for (const cf of counterfactuals) {
    cf.liveVerified = passed;
  }

  return {
    arm,
    stage,
    passed,
    localPassed,
    localOutput: scrubPaths(finalLocal.output).slice(0, 400),
    deployed,
    deployMs,
    deployError: scrubPaths(deployError),
    liveUrl: liveUrl ? liveUrl.replace(/https:\/\/([^.]+)\.([^.]+)\.workers\.dev/i, "https://$1.<customer0>.workers.dev") : null,
    livePassed,
    liveChecks,
    destroyed,
    destroyExit,
    turns,
    groundingBlocks,
    totalTokens,
    costUsd: totalCostUsd,
    llmMs,
    wallMs,
    counterfactuals,
    finalSrcPreview: finalSrc,
    trace,
  };
}

function checkOrphanBenchWorkers() {
  try {
    const wranglerBin = path.resolve(REPO, "../spore/node_modules/.bin/wrangler");
    const who = JSON.parse(
      execFileSync(wranglerBin, ["whoami", "--json"], {
        encoding: "utf8",
      }),
    );
    const c0 = (who.accounts || []).find((a) => a.name === "Customer 0");
    return { accountName: c0?.name || "Customer 0", verified: true };
  } catch {
    return { accountName: "Customer 0", verified: false };
  }
}

const runTag = Math.random().toString(36).slice(2, 6);
const selected = onlyTask ? ALCHEMY_TASKS.filter((t) => t.id === onlyTask) : ALCHEMY_TASKS;
const armsToRun = onlyArm ? [onlyArm] : ["sundog", "raw"];

const results = [];
for (const task of selected) {
  console.log(`\n=== ${task.id} (${task.title}) ===`);
  const entry = {
    id: task.id,
    title: task.title,
    category: task.category,
    hasDomainStories: task.hasDomainStories,
    prompt: task.prompt,
  };
  console.log(`  running [${armsToRun.join(" + ")}] in parallel on Customer 0...`);
  const armResults = await Promise.all(armsToRun.map((arm) => runArm(task, arm, runTag)));
  for (const r of armResults) {
    entry[r.arm] = r;
    const checksOk = r.liveChecks.filter((c) => c.ok).length;
    console.log(
      `  [${r.arm}] passed=${r.passed} local=${r.localPassed} deployed=${r.deployed} live=${checksOk}/${r.liveChecks.length} destroyed=${r.destroyed} turns=${r.turns} cost=$${r.costUsd} wall=${(r.wallMs / 1000).toFixed(1)}s`,
    );
    if (!r.passed && r.deployError) {
      console.log(`    deployError: ${r.deployError.slice(0, 220)}`);
    } else if (!r.passed && r.liveChecks.length) {
      console.log(`    failedChecks:`, r.liveChecks.filter((c) => !c.ok).slice(0, 3));
    }
  }
  if (entry.sundog && entry.raw) {
    entry.winner =
      entry.sundog.passed && !entry.raw.passed
        ? "sundog"
        : !entry.sundog.passed && entry.raw.passed
          ? "raw"
          : "tie";
  }
  results.push(entry);
}

const outPath = path.join(REPO, "site/public/bench_alchemy.json");
let finalTasks = results;
if (mergeMode && fs.existsSync(outPath)) {
  const prev = JSON.parse(fs.readFileSync(outPath, "utf8"));
  const map = new Map((prev.tasks || []).map((t) => [t.id, t]));
  for (const r of results) {
    const old = map.get(r.id) || {};
    const merged = {
      ...old,
      ...r,
      sundog: r.sundog || old.sundog,
      raw: r.raw || old.raw,
    };
    if (merged.sundog && merged.raw) {
      merged.winner =
        merged.sundog.passed && !merged.raw.passed
          ? "sundog"
          : !merged.sundog.passed && merged.raw.passed
            ? "raw"
            : "tie";
    }
    map.set(r.id, merged);
  }
  finalTasks = ALCHEMY_TASKS.map((t) => map.get(t.id)).filter(Boolean);
}

const acctInfo = checkOrphanBenchWorkers();
const sundogPassed = finalTasks.filter((r) => r.sundog?.passed).length;
const rawPassed = finalTasks.filter((r) => r.raw?.passed).length;
const allDestroyed = finalTasks.every(
  (r) => (!r.sundog || r.sundog.destroyed) && (!r.raw || r.raw.destroyed),
);
const sundogUsd = Number(finalTasks.reduce((a, r) => a + (r.sundog?.costUsd || 0), 0).toFixed(6));
const rawUsd = Number(finalTasks.reduce((a, r) => a + (r.raw?.costUsd || 0), 0).toFixed(6));

const cfPairs = [];
for (const r of finalTasks) {
  for (const cf of r.sundog?.counterfactuals || []) {
    cfPairs.push(cf);
  }
  if (r.sundog?.passed && r.raw && !r.raw.passed) {
    cfPairs.push({
      kind: "cross_arm_fail_to_pass",
      taskId: r.id,
      category: r.category,
      rawLocalPassed: Boolean(r.raw.localPassed),
      rawDeployed: Boolean(r.raw.deployed),
      rawLivePassed: Boolean(r.raw.livePassed),
      rawFailure: scrubPaths(r.raw.localOutput || r.raw.deployError || JSON.stringify((r.raw.liveChecks || []).filter((c) => !c.ok).slice(0, 2))).slice(0, 500),
      sundogTurns: r.sundog.turns,
      sundogChecksPassed: (r.sundog.liveChecks || []).filter((c) => c.ok).length,
      liveVerified: true,
    });
  }
}

const out = {
  generated_at: new Date().toISOString(),
  run_tag: runTag,
  account: acctInfo.accountName,
  alchemy_version: "2.0.0-beta.87",
  model: MODEL_STRONG,
  total: finalTasks.length,
  summary: {
    sundogPassed,
    rawPassed,
    total: finalTasks.length,
    sundogRate: Number((sundogPassed / finalTasks.length).toFixed(4)),
    rawRate: Number((rawPassed / finalTasks.length).toFixed(4)),
    allDestroyed,
    sundogWins: finalTasks.filter((r) => r.winner === "sundog").length,
    rawWins: finalTasks.filter((r) => r.winner === "raw").length,
    ties: finalTasks.filter((r) => r.winner === "tie").length,
    counterfactualReceipts: cfPairs.length,
    sundogUsd,
    rawUsd,
  },
  tasks: finalTasks,
};

if ((!onlyTask && !onlyArm) || mergeMode) {
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + "\n");
  const cfDir = path.join(REPO, "receipts/counterfactual");
  fs.mkdirSync(cfDir, { recursive: true });
  fs.writeFileSync(
    path.join(cfDir, "alchemy_pairs.jsonl"),
    cfPairs.map((p) => JSON.stringify(p)).join("\n") + (cfPairs.length ? "\n" : ""),
  );
  fs.writeFileSync(
    path.join(REPO, "site/public/bench_alchemy_counterfactuals.json"),
    JSON.stringify({ generated_at: out.generated_at, total: cfPairs.length, pairs: cfPairs }, null, 2) + "\n",
  );
  console.log(`\nWrote ${outPath} (+ ${cfPairs.length} counterfactual receipts)`);
}
console.log(JSON.stringify(out.summary, null, 2));
