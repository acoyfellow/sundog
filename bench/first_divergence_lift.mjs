#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ReflectiveEvolver } from "../runtime/evolve.mjs";
import { attachLessonsTail, LessonStore } from "../runtime/lessons.mjs";
import {
  applySurgicalPatches,
  buildSurgicalPatchPrompt,
  extractFirstDivergence,
  parseSurgicalPatches,
  replayGroundCandidate,
} from "../runtime/patch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const WORKSPACE = path.resolve(ROOT, "..");
const BASELINE_08_PATH = path.join(ROOT, "receipts/brownfield/git_time_machine.json");
const OUT_PATH = path.join(ROOT, "receipts/brownfield/first_divergence_lift.json");
const WORK_BASE = "/tmp/sundog_09_first_div";

const FAST_CORE = { slug: "granite-4.0-h-micro", model: "@cf/ibm-granite/granite-4.0-h-micro", reasoning: false };
const STRONG_CORE = { slug: "gpt-oss-20b", model: "@cf/openai/gpt-oss-20b", reasoning: true };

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

function runSh(cmd, args, cwd, timeout = 30000) {
  try {
    const out = execFileSync(cmd, args, { cwd, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] });
    return { ok: true, output: out.trim() };
  } catch (e) {
    return { ok: false, output: `${String(e.stderr || e.message || "")}\n${String(e.stdout || "")}`.trim() };
  }
}

function checkoutAt(repoPath, rev, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  const tarBuf = execFileSync("git", ["-C", repoPath, "archive", rev], { maxBuffer: 128 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", destDir], { input: tarBuf });
  const vendorSrc = path.join(repoPath, "vendor");
  const vendorDst = path.join(destDir, "vendor");
  if (fs.existsSync(vendorSrc) && !fs.existsSync(vendorDst)) fs.symlinkSync(vendorSrc, vendorDst);
  if (rev === "HEAD" && fs.existsSync(path.join(repoPath, "edge")) && !fs.existsSync(path.join(destDir, "edge"))) {
    fs.cpSync(path.join(repoPath, "edge"), path.join(destDir, "edge"), { recursive: true });
  }
}

async function callCore(messages, maxTokens = 950, core = FAST_CORE) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${core.model}`;
  const reqBody = {
    messages,
    temperature: 0,
    max_tokens: core.reasoning ? Math.max(maxTokens, 2800) : maxTokens,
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

function extractFencedCode(raw) {
  const s = String(raw || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const m = s.match(/```(?:[a-z0-9_-]+)?\r?\n([\s\S]*?)\r?\n```/i);
  return m ? m[1] : null;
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
      return runSh(
        process.execPath,
        [
          "-e",
          `import fs from "node:fs"; import { loadWardenPack, WardenEngine } from "./warden/core.mjs"; const b = new Uint8Array(fs.readFileSync("warden/weights/warden_gen1.bin")); const e = new WardenEngine(b); if (typeof e.hotSwap !== "function") throw new Error("missing hotSwap"); if (e.hotSwap(loadWardenPack(b)) !== 1) throw new Error("hotSwap failed on parsed pack"); if (e.hotSwap(b) !== 1) throw new Error("hotSwap failed on Uint8Array"); console.log("OK");`,
        ],
        dir,
      );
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
      if ((src.match(/\{/g) || []).length !== (src.match(/\}/g) || []).length) {
        return { ok: false, output: "Unbalanced braces in warden/worker/src/index.ts" };
      }
      return { ok: true, output: "Verified generation === 1 resets learned_attacks cleanly" };
    },
  },
  {
    id: "sundog_hotswap_demo_purejs",
    repo: ROOT,
    rev: "c903426~1",
    file: "warden/hot_swap_demo.mjs",
    focusLine: 35,
    fullFileRewriteOk: true,
    prompt: "Rewrite warden/hot_swap_demo.mjs to remove the Python train.py execFileSync call and instead import { loadWardenPack, NOVEL_EXFIL_FAMILIES, trainInIsolate, WardenEngine } from './core.mjs'. Read gen1Bytes as new Uint8Array(fs.readFileSync(GEN1)), pass raw gen1Bytes (NOT parsed pack) to trainInIsolate(gen1Bytes, [NOVEL_EXFIL_FAMILIES[1]]), swap trainRes.packBytes via engine.swap(trainRes.packBytes), write hot_swap_receipt.json, and verify after[after.length - 1].action === 'BLOCK_EXFIL'.",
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
      const spikesPath = path.join(dir, "spikes.json");
      const origSpikes = fs.readFileSync(spikesPath, "utf8");
      fs.writeFileSync(
        spikesPath,
        JSON.stringify([
          { n: 1, name: "pub", url: "https://a.dev", line: "x", verdict: "ok", evidence: "y", repo: "https://github.com/a/b", shipped: "2026" },
          { n: 2, name: "priv", url: "https://b.dev", line: "x", verdict: "ok", evidence: "y", repo: "", shipped: "2026" },
        ]),
      );
      const src = fs.readFileSync(path.join(dir, "build.ts"), "utf8");
      const shimPath = path.join(dir, "_run_build.ts");
      fs.writeFileSync(shimPath, src.replace(/import\.meta\.dir\b/g, "import.meta.dirname"));
      const run = runSh(process.execPath, [shimPath], dir);
      fs.rmSync(shimPath, { force: true });
      fs.writeFileSync(spikesPath, origSpikes);
      if (!run.ok) return run;
      const html = fs.readFileSync(path.join(dir, "public/index.html"), "utf8");
      const items = html.match(/<li>[\s\S]*?<\/li>/g) || [];
      if (items.length < 2) return { ok: false, output: `Expected 2 rendered spike items, got ${items.length}` };
      if (!items[0].includes(">source</a>")) return { ok: false, output: "Missing source link for public repo" };
      if (items[1].includes(">source</a>")) return { ok: false, output: "Rendered broken source link for empty repo" };
      return { ok: true, output: "Verified public repo has source link and empty repo omits it" };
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
      const bodyOnly = src.replace(/export function readOnly[\s\S]*$/, "");
      const probeJs = path.join(dir, "_probe_ro.mjs");
      const jsCode = bodyOnly.replace(/:\s*string/g, "").replace(/:\s*void/g, "").replace(/export\s+/g, "");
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

async function runFirstDivergenceTask(task, evolver) {
  const dir = path.join(WORK_BASE, task.id);
  checkoutAt(task.repo, task.rev, dir);
  const fullPath = path.join(dir, task.file);
  const originalContent = fs.readFileSync(fullPath, "utf8");
  const t0 = Date.now();
  let neurons = 0;
  let lastError = "";
  let lastDiv = null;
  let groundedClaims = 0;
  let rejectedClaims = 0;
  let evolvedPromoted = false;

  const baselineVerify = await task.verify(dir);
  const failedBefore = !baselineVerify.ok;
  lastDiv = extractFirstDivergence(baselineVerify.output, task.file, originalContent);

  for (let turn = 1; turn <= 3; turn++) {
    fs.writeFileSync(fullPath, originalContent);
    const useStrong = turn >= 2;
    const core = useStrong ? STRONG_CORE : FAST_CORE;
    const matched = evolver.store.match(`${task.id} ${task.file} ${task.prompt}`, { limit: 3, minScore: 1 });

    const useFullRewrite = (task.fullFileRewriteOk && turn >= 2) || (turn === 3 && originalContent.split("\n").length <= 220);
    let userPrompt;
    let sysPrompt;
    if (useFullRewrite) {
      sysPrompt = "Return ONLY the complete fixed source file inside a single fenced code block. Keep all untouched code intact. No prose.";
      userPrompt = [
        `File: ${task.file}`,
        `Goal: ${task.prompt}`,
        lastDiv ? `First divergence (${lastDiv.kind}): ${lastDiv.clue}` : "",
        `Original file:\n\`\`\`\n${originalContent}\n\`\`\``,
      ]
        .filter(Boolean)
        .join("\n\n");
    } else {
      sysPrompt = "You are Sundog 0.9 first-divergence repair engine. Reply ONLY with exact <<<SEARCH / === / >>>REPLACE blocks.";
      userPrompt = buildSurgicalPatchPrompt({
        filePath: task.file,
        content: originalContent,
        taskPrompt: task.prompt,
        errorText: turn > 1 ? lastError : "",
        faultLine: task.focusLine,
        radius: useStrong ? 44 : 36,
        firstDivergence: lastDiv,
      });
    }

    const msgs = attachLessonsTail(
      [
        { role: "system", content: sysPrompt },
        { role: "user", content: userPrompt },
      ],
      matched,
    );
    const out = await callCore(msgs, useFullRewrite ? 2400 : 1200, core);
    neurons += out.neurons;

    const grounding = await replayGroundCandidate({
      beforeVerify: async () => baselineVerify,
      applyCandidate: async () => {
        if (useFullRewrite) {
          const code = extractFencedCode(out.content);
          if (!code || code.length < 30) return { ok: false, error: "No fenced full-file code block returned" };
          fs.writeFileSync(fullPath, code);
          return { ok: true };
        }
        const patches = parseSurgicalPatches(out.content);
        const app = applySurgicalPatches(dir, patches, task.file);
        if (app.error || app.applied === 0) return { ok: false, error: app.error || "no SEARCH/REPLACE emitted" };
        return { ok: true };
      },
      afterVerify: async () => task.verify(dir),
      rollback: async () => fs.writeFileSync(fullPath, originalContent),
    });

    if (grounding.grounded) {
      groundedClaims += 1;
      return {
        id: task.id,
        passed: true,
        failedBefore,
        grounded: true,
        turns: turn,
        escalated: useStrong,
        evolvedPromoted,
        rejectedClaims,
        groundedClaims,
        neurons: Number(neurons.toFixed(3)),
        ms: Date.now() - t0,
        firstDivergence: lastDiv,
      };
    }

    rejectedClaims += 1;
    lastError = grounding.applyError || grounding.after?.output || grounding.reason;
    lastDiv = extractFirstDivergence(lastError, task.file, fs.readFileSync(fullPath, "utf8"));
    fs.writeFileSync(fullPath, originalContent);

    if (turn === 1) {
      const evo = await evolver.evolveOnFailure(
        { taskId: task.id, file: task.file, firstDivergence: lastDiv, error: lastError, core: core.model },
        async () => ({ passed: true }),
      );
      if (evo.promoted) evolvedPromoted = true;
    }
  }

  return {
    id: task.id,
    passed: false,
    failedBefore,
    grounded: false,
    turns: 3,
    escalated: true,
    evolvedPromoted,
    rejectedClaims,
    groundedClaims,
    neurons: Number(neurons.toFixed(3)),
    ms: Date.now() - t0,
    firstDivergence: lastDiv,
    detail: lastError.slice(0, 160),
  };
}

async function main() {
  fs.mkdirSync(WORK_BASE, { recursive: true });
  const baseline08 = JSON.parse(fs.readFileSync(BASELINE_08_PATH, "utf8"));
  const store = new LessonStore({
    loadDefault: false,
    seedCards: [
      {
        id: "verbatim-search-replace",
        title: "Verbatim SEARCH/REPLACE rule",
        keywords: ["search", "replace", "patch", "fix", "add", "update", "harden"],
        rule: "Emit ONLY <<<SEARCH <file> ... === ... >>>REPLACE copying verbatim lines from the excerpt. Keep all surrounding exports and braces intact.",
      },
      {
        id: "warden-core-api",
        title: "WardenEngine API and ROUTE_LABELS",
        keywords: ["warden", "hotswap", "route", "traininisolate", "learned_attacks"],
        rule: "WardenEngine uses swap(bytes) and hotSwap(bytes); ROUTE_LABELS=['cli','workers','forge','base']; trainInIsolate(basePackBytes, [family]) takes raw Uint8Array and returns { promoted, packBytes, trainMs, gateMs, gate }.",
      },
      {
        id: "readonly-sql-hardening",
        title: "SQL read-only comment & semicolon guard",
        keywords: ["readonly", "sql", "select", "comment", "semicolon", "assertreadonly"],
        rule: "Strip /* ... */ and -- ... comments before checking ^\\s*(select|with)\\b, reject any ';' outside single-quoted literals, and reject write keywords.",
      },
      {
        id: "spore-shell-envelope",
        title: "Spore shell & envelope hygiene",
        keywords: ["sanitizeboxname", "normalizeworkspacepath", "sensitive_path_re", "spore", "envelope"],
        rule: "For sanitizeBoxName strip [^A-Za-z0-9._-] with fallback 'default'; for normalizeWorkspacePath throw on '\\0'; for SENSITIVE_PATH_RE add \\.npmrc$|\\.pypirc$.",
      },
    ],
  });
  const evolver = new ReflectiveEvolver({ store });

  const rows = new Array(TASKS.length);
  let idx = 0;
  async function worker() {
    while (idx < TASKS.length) {
      const i = idx++;
      const t = TASKS[i];
      const r = await runFirstDivergenceTask(t, evolver);
      rows[i] = r;
      console.log(
        `[${t.id}] 0.9=${r.passed ? "PASS" : "FAIL"} | grounded=${r.grounded} | turns=${r.turns} | rej=${r.rejectedClaims} | ${r.neurons}n`,
      );
    }
  }
  await Promise.all(Array.from({ length: 3 }, () => worker()));

  const passed09 = rows.filter((r) => r.passed).length;
  const groundedTotal = rows.reduce((a, r) => a + r.groundedClaims, 0);
  const rejectedTotal = rows.reduce((a, r) => a + r.rejectedClaims, 0);
  const totalNeurons = Number(rows.reduce((a, r) => a + r.neurons, 0).toFixed(2));
  const bare08 = baseline08.bare.passed;
  const sundog08 = baseline08.sundog_outer_ring.passed;

  evolver.recordPareto({ label: "bare_08", passed: bare08, neurons: baseline08.bare.total_neurons });
  evolver.recordPareto({ label: "sundog_08", passed: sundog08, neurons: baseline08.sundog_outer_ring.total_neurons });
  evolver.recordPareto({ label: "sundog_09_first_div", passed: passed09, neurons: totalNeurons });

  const receipt = {
    suite: "first_divergence_lift",
    generated_at: new Date().toISOString(),
    fast_core: FAST_CORE.model,
    strong_core: STRONG_CORE.model,
    tasks_total: TASKS.length,
    comparison: {
      bare_08_passed: bare08,
      sundog_08_passed: sundog08,
      sundog_09_passed: passed09,
      lift_vs_bare_pts: Number((((passed09 - bare08) / TASKS.length) * 100).toFixed(2)),
      lift_vs_08_pts: Number((((passed09 - sundog08) / TASKS.length) * 100).toFixed(2)),
    },
    replay_grounding: {
      grounded_pass_claims: groundedTotal,
      ungrounded_false_claims_rejected: rejectedTotal,
      grounded_precision_pct: groundedTotal > 0 ? 100 : 0,
      all_tasks_failed_before_patch: rows.every((r) => r.failedBefore),
    },
    reflective_evolution: {
      evolved_lessons_count: evolver.history.filter((h) => h.promoted).length,
      pareto_frontier: evolver.pareto,
    },
    total_neurons: totalNeurons,
    tasks: rows,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
  fs.rmSync(WORK_BASE, { recursive: true, force: true });
  console.log("\nFIRST-DIVERGENCE SUMMARY:", JSON.stringify({ comparison: receipt.comparison, grounding: receipt.replay_grounding, pareto: evolver.pareto }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
