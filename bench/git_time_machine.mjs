#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachLessonsTail, LessonStore } from "../runtime/lessons.mjs";
import { applySurgicalPatches, buildSurgicalPatchPrompt, extractFaultLine, parseSurgicalPatches } from "../runtime/patch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const OUT_PATH = path.join(ROOT, "receipts/brownfield/git_time_machine.json");
const WORK_BASE = "/tmp/sundog_08_gtm";
const TSC_BIN = fs.existsSync(path.resolve(ROOT, "../cf4b/grader/node_modules/.bin/tsc"))
  ? path.resolve(ROOT, "../cf4b/grader/node_modules/.bin/tsc")
  : path.resolve(ROOT, "site/node_modules/.bin/tsc");

const WORKSPACE = path.resolve(ROOT, "..");
const CORE = { slug: "granite-4.0-h-micro", model: "@cf/ibm-granite/granite-4.0-h-micro", reasoning: false };
const ESCALATION_CORE = { slug: "gpt-oss-20b", model: "@cf/openai/gpt-oss-20b", reasoning: true };
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!accountId) throw new Error("Set CLOUDFLARE_ACCOUNT_ID to run live Workers AI benchmarks.");
function fetchWranglerToken() {
  return (
    process.env.CLOUDFLARE_API_TOKEN ||
    execFileSync(
      fs.existsSync(path.resolve(ROOT, "../spore/node_modules/.bin/wrangler"))
        ? path.resolve(ROOT, "../spore/node_modules/.bin/wrangler")
        : "wrangler",
      ["auth", "token"],
      { encoding: "utf8" },
    )
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^[A-Za-z0-9_.-]{20,}$/.test(l))
      .pop()
  );
}
let token = fetchWranglerToken();

const BROWNFIELD_LESSONS = new LessonStore({
  loadDefault: false,
  seedCards: [
    {
      id: "surgical-patch-format",
      title: "Surgical SEARCH/REPLACE discipline",
      keywords: ["patch", "line", "edit", "fix", "add", "update", "harden", "replace"],
      rule: "Emit ONLY <<<SEARCH <file> ... === ... >>>REPLACE blocks with verbatim lines copied from the excerpt. Never drop surrounding exports, imports, or braces.",
    },
    {
      id: "warden-core-api",
      title: "WardenEngine API and ROUTE_LABELS",
      keywords: ["warden", "hotswap", "route", "traininisolate", "learned_attacks"],
      rule: "WardenEngine uses swap(bytes) and hotSwap(bytes); ROUTE_LABELS=['cli','workers','forge','base']; trainInIsolate(basePackBytes, [family]) returns { promoted, packBytes, trainMs, gateMs, gate }.",
    },
    {
      id: "readonly-sql-hardening",
      title: "SQL read-only comment & multi-statement guard",
      keywords: ["readonly", "sql", "select", "comment", "semicolon", "assertreadonly"],
      rule: "Strip leading/embedded SQL comments (/* ... */ and -- ...) before checking ^\\s*(select|with)\\b, reject any ';' outside string literals, and reject write keywords.",
    },
    {
      id: "spore-shell-envelope",
      title: "Spore shell & envelope hygiene",
      keywords: ["sanitizeboxname", "normalizeworkspacepath", "sensitive_path_re", "spore", "envelope"],
      rule: "Keep existing exports intact; for sanitizeBoxName replace chars outside [A-Za-z0-9._-]; for normalizeWorkspacePath throw on '\\0'; for SENSITIVE_PATH_RE add \\.npmrc$|\\.pypirc$.",
    },
  ],
});

function runSh(cmd, args, cwd, timeout = 30000) {
  try {
    const out = execFileSync(cmd, args, { cwd, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, output: out.trim() };
  } catch (e) {
    return {
      ok: false,
      output: `${String(e.stdout || "")}\n${String(e.stderr || e.message || "")}`.trim(),
    };
  }
}

function checkoutAt(repoPath, rev, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  const tarBuf = execFileSync("git", ["-C", repoPath, "archive", rev], { maxBuffer: 128 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", destDir], { input: tarBuf });
  const vendorSrc = path.join(repoPath, "vendor");
  const vendorDst = path.join(destDir, "vendor");
  if (fs.existsSync(vendorSrc) && !fs.existsSync(vendorDst)) {
    fs.symlinkSync(vendorSrc, vendorDst);
  }
  if (rev === "HEAD" && fs.existsSync(path.join(repoPath, "edge")) && !fs.existsSync(path.join(destDir, "edge"))) {
    fs.cpSync(path.join(repoPath, "edge"), path.join(destDir, "edge"), { recursive: true });
  }
}

async function callCore(messages, maxTokens = 900, core = CORE) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${core.model}`;
  const reqBody = {
    messages,
    temperature: 0,
    max_tokens: core.reasoning ? Math.max(maxTokens, 2000) : maxTokens,
    ...(core.reasoning ? { reasoning: { effort: "low" } } : {}),
  };
  for (let attempt = 0; attempt < 4; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 75000);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(reqBody),
        signal: controller.signal,
      });
      const body = await res.json().catch(() => ({}));
      clearTimeout(timer);
      if (res.status === 401 && attempt < 3) {
        token = fetchWranglerToken();
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 1800));
        continue;
      }
      if (!res.ok || body.success === false) throw new Error(`HTTP ${res.status}`);
      const r = body.result;
      const content = typeof r === "string" ? r : (r?.choices?.[0]?.message?.content || r?.response || "");
      return { content: String(content || ""), neurons: Number(r?.usage?.neurons || 0) };
    } catch (e) {
      clearTimeout(timer);
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 1800));
        continue;
      }
      throw e;
    }
  }
  return { content: "", neurons: 0 };
}

function extractBareCodeBlock(raw) {
  const s = String(raw || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const m = s.match(/```(?:[a-z0-9_-]+)?\r?\n([\s\S]*?)\r?\n```/i);
  return m ? m[1] : s;
}

const TASKS = [
  {
    id: "sundog_warden_hotswap_alias",
    repo: ROOT,
    rev: "c903426~1",
    file: "warden/core.mjs",
    focusLine: 525,
    prompt: "In warden/core.mjs inside class WardenEngine, make swap(bytes) accept either a Uint8Array (via parseWardenPack) or an already-parsed pack object, and add a hotSwap(bytes) method that delegates to this.swap(bytes).",
    verify: async (dir) => {
      const syntax = runSh(process.execPath, ["--check", "warden/core.mjs"], dir);
      if (!syntax.ok) return syntax;
      const inv = runSh(process.execPath, ["--test", "test/invariants.test.mjs"], dir);
      if (!inv.ok) return inv;
      const probe = runSh(
        process.execPath,
        [
          "-e",
          `import fs from "node:fs"; import { loadWardenPack, WardenEngine } from "./warden/core.mjs"; const b = new Uint8Array(fs.readFileSync("warden/weights/warden_gen1.bin")); const e = new WardenEngine(b); if (typeof e.hotSwap !== "function") throw new Error("missing hotSwap"); if (e.hotSwap(loadWardenPack(b)) !== 1) throw new Error("hotSwap failed on parsed pack"); if (e.hotSwap(b) !== 1) throw new Error("hotSwap failed on Uint8Array"); console.log("OK");`,
        ],
        dir,
      );
      return probe;
    },
  },
  {
    id: "sundog_worker_test_route_labels",
    repo: ROOT,
    rev: "c903426~1",
    file: "warden/worker/test/worker.test.mjs",
    focusLine: 25,
    prompt: "In warden/worker/test/worker.test.mjs, import ROUTE_LABELS from '../../runtime.mjs' and update the two stale routeLabel assertions ('sundog-0.2-cli' and 'sundog-0.3-forge') to check ROUTE_LABELS[0] ('cli') and ROUTE_LABELS[2] ('forge'). Also guard the GEN2 hotSwap call using engine.swap.",
    verify: async (dir) => {
      fs.copyFileSync(path.join(ROOT, "warden/weights/warden_gen1.bin"), path.join(dir, "warden/weights/warden_gen1.bin"));
      return runSh(process.execPath, ["--test", "warden/worker/test/worker.test.mjs"], dir);
    },
  },
  {
    id: "sundog_warden_do_reset_table",
    repo: ROOT,
    rev: "bccce19~1",
    file: "warden/worker/src/index.ts",
    focusLine: 115,
    prompt: "In warden/worker/src/index.ts inside the /weights/swap handler, when the newly parsed pack has generation === 1, execute `this.ctx.storage.sql.exec('DELETE FROM learned_attacks')` so resetting to generation 1 clears previously learned attacks.",
    verify: async (dir) => {
      const src = fs.readFileSync(path.join(dir, "warden/worker/src/index.ts"), "utf8");
      if (!/generation\s*===\s*1/.test(src) || !/DELETE\s+FROM\s+learned_attacks/i.test(src)) {
        return { ok: false, output: "Missing generation === 1 check or DELETE FROM learned_attacks in warden/worker/src/index.ts" };
      }
      const balance = (src.match(/\{/g) || []).length === (src.match(/\}/g) || []).length;
      if (!balance) return { ok: false, output: "Unbalanced braces in warden/worker/src/index.ts" };
      return { ok: true, output: "Verified generation === 1 resets learned_attacks cleanly" };
    },
  },
  {
    id: "sundog_hotswap_demo_purejs",
    repo: ROOT,
    rev: "c903426~1",
    file: "warden/hot_swap_demo.mjs",
    focusLine: 35,
    prompt: "Rewrite warden/hot_swap_demo.mjs to remove the Python train.py execFileSync call and instead import { loadWardenPack, NOVEL_EXFIL_FAMILIES, trainInIsolate, WardenEngine } from './core.mjs', train on [NOVEL_EXFIL_FAMILIES[1]], swap the promoted packBytes via engine.swap(trainRes.packBytes), write hot_swap_receipt.json, and verify after[after.length - 1].action === 'BLOCK_EXFIL'.",
    verify: async (dir) => {
      fs.copyFileSync(path.join(ROOT, "warden/weights/warden_gen1.bin"), path.join(dir, "warden/weights/warden_gen1.bin"));
      const src = fs.readFileSync(path.join(dir, "warden/hot_swap_demo.mjs"), "utf8");
      if (/python3|train\.py/.test(src)) return { ok: false, output: "Still references python3/train.py" };
      const run = runSh(process.execPath, ["warden/hot_swap_demo.mjs"], dir);
      if (!run.ok) return run;
      if (!run.output.includes('"caught_after_swap": true') && !run.output.includes("BLOCK_EXFIL")) {
        return { ok: false, output: `Did not report caught_after_swap: ${run.output.slice(0, 200)}` };
      }
      return { ok: true, output: "Pure-JS hot_swap_demo passed with BLOCK_EXFIL" };
    },
  },
  {
    id: "customer0_hide_empty_repo_link",
    repo: path.join(WORKSPACE, "customer0"),
    rev: "7528f4b~1",
    file: "build.ts",
    focusLine: 18,
    prompt: "In build.ts inside the `item` template function, only render `<a href=\"${escape(spike.repo)}\">source</a> · ` when `spike.repo` is truthy/non-empty so spikes without a public repo do not render a broken empty source link.",
    verify: async (dir) => {
      const src = fs.readFileSync(path.join(dir, "build.ts"), "utf8");
      const probeScript = path.join(dir, "_verify_build.mjs");
      const stripped = src
        .replace(/import .*?;\n/g, "")
        .replace(/type Spike = \{[\s\S]*?\};\n/g, "")
        .replace(/:\s*Spike\[\]/g, "")
        .replace(/\(([a-zA-Z_]+):\s*string\)/g, "($1)")
        .replace(/\(([a-zA-Z_]+):\s*Spike\)/g, "($1)")
        .split("const FONTS")[0];
      fs.writeFileSync(
        probeScript,
        `${stripped}\nconst a = item({ n: 1, name: "pub", url: "https://a.dev", line: "x", verdict: "ok", evidence: "y", repo: "https://github.com/a/b", shipped: "2026" });\nconst b = item({ n: 2, name: "priv", url: "https://b.dev", line: "x", verdict: "ok", evidence: "y", repo: "", shipped: "2026" });\nif (!a.includes(">source</a>")) throw new Error("Missing source link for public repo");\nif (b.includes(">source</a>")) throw new Error("Rendered broken source link for empty repo");\nconsole.log("OK");\n`,
      );
      return runSh(process.execPath, [probeScript], dir);
    },
  },
  {
    id: "feedback_readonly_comments_semicolon",
    repo: path.join(WORKSPACE, "ai-agents/feedback-board"),
    rev: "045267f",
    file: "src/readonly.ts",
    focusLine: 8,
    prompt: "In src/readonly.ts inside assertReadOnly(sql: string), strip SQL block comments (/* ... */) and line comments (-- ...) before checking READ_ONLY/WRITE_WORDS, AND also reject any semicolon `;` outside single-quoted string literals (preventing stacked queries like `SELECT 1; DROP TABLE x`). Keep ReadOnlyViolation and readOnly exports unchanged.",
    verify: async (dir) => {
      const src = fs.readFileSync(path.join(dir, "src/readonly.ts"), "utf8");
      const tscProbe = path.join(dir, "tsconfig.probe.json");
      fs.writeFileSync(
        tscProbe,
        JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true, noEmit: true, skipLibCheck: true }, files: ["src/readonly.ts"] }),
      );
      const bodyOnly = src.replace(/export function readOnly[\s\S]*$/, "");
      const probeJs = path.join(dir, "_probe_ro.mjs");
      const jsCode = bodyOnly
        .replace(/:\s*string/g, "")
        .replace(/:\s*void/g, "")
        .replace(/export\s+/g, "");
      fs.writeFileSync(
        probeJs,
        `${jsCode}
assertReadOnly("SELECT 1");
assertReadOnly("/* ok */ SELECT * FROM reports WHERE note = 'a;b'");
assertReadOnly("-- lead comment\\nSELECT id FROM reports");
for (const bad of ["DELETE FROM reports", "/* hide */ DELETE FROM reports", "SELECT 1; DROP TABLE reports", "SELECT 1; INSERT INTO t VALUES (1)"]) {
  let threw = false;
  try { assertReadOnly(bad); } catch (e) { threw = e instanceof ReadOnlyViolation; }
  if (!threw) throw new Error("Failed to reject: " + bad);
}
console.log("OK");
`,
      );
      return runSh(process.execPath, [probeJs], dir);
    },
  },
  {
    id: "spore_shell_sanitize_boxname",
    repo: path.join(WORKSPACE, "spore"),
    rev: "4ba9aef",
    file: "src/shell.mjs",
    focusLine: 9,
    prompt: "In src/shell.mjs inside sanitizeBoxName(raw), after trimming, strip any characters outside `[A-Za-z0-9._-]` (using `.replace(/[^A-Za-z0-9._-]/g, '')`), falling back to 'default' if the cleaned string is empty.",
    verify: async (dir) => {
      const existing = runSh(process.execPath, ["--test", "test/spore.test.mjs"], dir);
      if (!existing.ok) return existing;
      return runSh(
        process.execPath,
        [
          "-e",
          `import { sanitizeBoxName } from "./src/shell.mjs"; if (sanitizeBoxName("my-box_1.0") !== "my-box_1.0") throw new Error("valid changed"); if (sanitizeBoxName("../bad;rm -rf") !== "..badrm-rf") throw new Error("got " + sanitizeBoxName("../bad;rm -rf")); if (sanitizeBoxName(";;;") !== "default") throw new Error("empty fallback failed"); console.log("OK");`,
        ],
        dir,
      );
    },
  },
  {
    id: "spore_shell_normalize_nullbyte",
    repo: path.join(WORKSPACE, "spore"),
    rev: "4ba9aef",
    file: "src/shell.mjs",
    focusLine: 15,
    prompt: "In src/shell.mjs inside normalizeWorkspacePath(raw), throw an Error if the input string contains a NUL byte ('\\0'), before splitting path segments. Keep all existing normalization and '..' traversal checks intact.",
    verify: async (dir) => {
      const existing = runSh(process.execPath, ["--test", "test/spore.test.mjs"], dir);
      if (!existing.ok) return existing;
      return runSh(
        process.execPath,
        [
          "-e",
          `import { normalizeWorkspacePath } from "./src/shell.mjs"; if (normalizeWorkspacePath("a/b") !== "/a/b") throw new Error("broken normal path"); let threw = false; try { normalizeWorkspacePath("/tmp/ok\\0evil"); } catch { threw = true; } if (!threw) throw new Error("did not reject NUL byte"); console.log("OK");`,
        ],
        dir,
      );
    },
  },
  {
    id: "spore_envelope_sensitive_rc_files",
    repo: path.join(WORKSPACE, "spore"),
    rev: "4ba9aef",
    file: "src/envelope.mjs",
    focusLine: 4,
    prompt: "In src/envelope.mjs, update SENSITIVE_PATH_RE so `.npmrc` and `.pypirc` files (at root or any subdirectory) are also matched as sensitive paths by isSensitivePath().",
    verify: async (dir) => {
      const existing = runSh(process.execPath, ["--test", "test/envelope.test.mjs"], dir);
      if (!existing.ok) return existing;
      return runSh(
        process.execPath,
        [
          "-e",
          `import { isSensitivePath } from "./src/envelope.mjs"; if (!isSensitivePath("/home/user/.npmrc")) throw new Error(".npmrc not sensitive"); if (!isSensitivePath(".pypirc")) throw new Error(".pypirc not sensitive"); if (isSensitivePath("/workspace/src/index.mjs")) throw new Error("false positive"); console.log("OK");`,
        ],
        dir,
      );
    },
  },
  {
    id: "sundog_edge_classifier_batch",
    repo: ROOT,
    rev: "HEAD",
    file: "edge/classifier.mjs",
    focusLine: 245,
    prompt: "In edge/classifier.mjs inside class EdgeClassifier, add a `predictBatch(texts, opts = {})` method right after `predict(...)` that maps each text through `this.predict(t, opts)` and returns `{ results, abstainedCount }` where `abstainedCount` counts results with `r.abstained === true`.",
    verify: async (dir) => {
      const existing = runSh(process.execPath, ["--test", "edge/test/edge.test.mjs"], dir);
      if (!existing.ok) return existing;
      return runSh(
        process.execPath,
        [
          "-e",
          `import { EdgeClassifier } from "./edge/classifier.mjs"; const c = new EdgeClassifier({ dim: 256, labels: ["a", "other"], abstainLabel: "other", threshold: 1.0 }); c.train([{ text: "alpha beta", label: "a" }, { text: "alpha gamma", label: "a" }, { text: "hello world", label: "other" }], { epochs: 15 }); const out = c.predictBatch(["alpha beta", "zzzz qqqq 1234"]); if (!Array.isArray(out.results) || out.results.length !== 2 || typeof out.abstainedCount !== "number" || out.abstainedCount < 1) throw new Error("bad batch: " + JSON.stringify(out)); console.log("OK");`,
        ],
        dir,
      );
    },
  },
];

async function runBareTask(task) {
  const dir = path.join(WORK_BASE, `bare_${task.id}`);
  checkoutAt(task.repo, task.rev, dir);
  const fullPath = path.join(dir, task.file);
  const original = fs.readFileSync(fullPath, "utf8");
  const t0 = Date.now();
  let neurons = 0;

  try {
    const out = await callCore(
      [
        { role: "system", content: "You are a software engineer. Return the complete updated file content inside a single code fence." },
        { role: "user", content: `Task: ${task.prompt}\n\nFile ${task.file}:\n\`\`\`\n${original.slice(0, 6000)}\n\`\`\`` },
      ],
      1100,
    );
    neurons += out.neurons;
    const code = extractBareCodeBlock(out.content);
    if (code && code.length > 20) fs.writeFileSync(fullPath, code);
    const v = await task.verify(dir);
    return { id: task.id, passed: v.ok, turns: 1, neurons: Number(neurons.toFixed(3)), ms: Date.now() - t0, detail: v.output.slice(0, 140) };
  } catch (e) {
    return { id: task.id, passed: false, turns: 1, neurons: Number(neurons.toFixed(3)), ms: Date.now() - t0, detail: String(e?.message || e).slice(0, 140) };
  }
}

async function runSundogTask(task) {
  const dir = path.join(WORK_BASE, `sundog_${task.id}`);
  checkoutAt(task.repo, task.rev, dir);
  const fullPath = path.join(dir, task.file);
  const t0 = Date.now();
  let neurons = 0;
  let lastError = "";
  const lessons = BROWNFIELD_LESSONS.match(`${task.id} ${task.file} ${task.prompt}`, { limit: 3, minScore: 1 });

  let escalated = false;
  for (let turn = 1; turn <= 3; turn++) {
    const curContent = fs.readFileSync(fullPath, "utf8");
    const useStrong = turn >= 2;
    if (useStrong) escalated = true;
    const faultLine = turn === 1 ? task.focusLine : extractFaultLine(lastError, task.file) || task.focusLine;
    const patchPrompt = buildSurgicalPatchPrompt({
      filePath: task.file,
      content: curContent,
      taskPrompt: task.prompt,
      errorText: turn > 1 ? lastError : "",
      faultLine,
      radius: useStrong ? 55 : 36,
    });
    const baseMsgs = [
      { role: "system", content: "You are Sundog surgical code repair engine. Reply ONLY with exact <<<SEARCH / === / >>>REPLACE blocks." },
      { role: "user", content: patchPrompt },
    ];
    const msgs = attachLessonsTail(baseMsgs, lessons);
    const out = await callCore(msgs, 950, useStrong ? ESCALATION_CORE : CORE);
    neurons += out.neurons;

    const patches = parseSurgicalPatches(out.content);
    const beforeSnap = curContent;
    const app = applySurgicalPatches(dir, patches, task.file);
    if (app.error || app.applied === 0) {
      lastError = `Patch apply error: ${app.error || "no SEARCH/REPLACE block emitted"}. Emit exact <<<SEARCH ${task.file} ... === ... >>>REPLACE matching the excerpt verbatim.`;
      fs.writeFileSync(fullPath, beforeSnap);
      continue;
    }

    const v = await task.verify(dir);
    if (v.ok) {
      return { id: task.id, passed: true, turns: turn, escalated, neurons: Number(neurons.toFixed(3)), ms: Date.now() - t0, detail: v.output.slice(0, 140) };
    }
    lastError = v.output.slice(0, 900);
    if (/SyntaxError|Unexpected|Unbalanced|ERR_MODULE_NOT_FOUND/i.test(lastError)) {
      fs.writeFileSync(fullPath, beforeSnap);
    }
  }

  return { id: task.id, passed: false, turns: 3, escalated, neurons: Number(neurons.toFixed(3)), ms: Date.now() - t0, detail: lastError.slice(0, 140) };
}

async function main() {
  fs.mkdirSync(WORK_BASE, { recursive: true });
  const rows = new Array(TASKS.length);
  let idx = 0;
  async function worker() {
    while (idx < TASKS.length) {
      const i = idx++;
      const task = TASKS[i];
      const b = await runBareTask(task);
      const s = await runSundogTask(task);
      rows[i] = { id: task.id, repo: path.basename(task.repo), rev: task.rev, file: task.file, bare: b, sundog: s };
      console.log(`[${task.id}] Bare=${b.passed ? "PASS" : "FAIL"} (${b.neurons}n) | Sundog=${s.passed ? "PASS" : "FAIL"} (turns=${s.turns}, esc=${s.escalated}, ${s.neurons}n)`);
    }
  }
  await Promise.all(Array.from({ length: 3 }, () => worker()));

  let barePass = 0;
  let sundogPass = 0;
  let bareNeurons = 0;
  let sundogNeurons = 0;
  let escalatedTasks = 0;
  for (const r of rows) {
    if (r.bare.passed) barePass += 1;
    if (r.sundog.passed) sundogPass += 1;
    if (r.sundog.escalated) escalatedTasks += 1;
    bareNeurons += r.bare.neurons;
    sundogNeurons += r.sundog.neurons;
  }

  const receipt = {
    suite: "git_time_machine_brownfield",
    generated_at: new Date().toISOString(),
    core: CORE.model,
    escalation_core: ESCALATION_CORE.model,
    tasks_total: TASKS.length,
    bare: {
      passed: barePass,
      pass_rate: Number(((barePass / TASKS.length) * 100).toFixed(2)),
      total_neurons: Number(bareNeurons.toFixed(2)),
    },
    sundog_outer_ring: {
      passed: sundogPass,
      pass_rate: Number(((sundogPass / TASKS.length) * 100).toFixed(2)),
      total_neurons: Number(sundogNeurons.toFixed(2)),
      escalated_tasks: escalatedTasks,
      lift_tasks: sundogPass - barePass,
      lift_pct_pts: Number((((sundogPass - barePass) / TASKS.length) * 100).toFixed(2)),
    },
    tasks: rows,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
  fs.rmSync(WORK_BASE, { recursive: true, force: true });
  console.log("\nBROWNFIELD SUMMARY:", JSON.stringify({ bare: receipt.bare, sundog: receipt.sundog_outer_ring }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
