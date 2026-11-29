import crypto from "node:crypto";
import { execCfRaw, runSafeCf } from "./exec.mjs";
import { CLI_TASKS, cleanupAllForRun, countLeftoversForRun } from "./tasks.mjs";

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!accountId) {
  console.error("Set CLOUDFLARE_ACCOUNT_ID to a dedicated sandbox account before running verify-suite.");
  process.exit(2);
}

const mode = process.argv[2] || "both";
const graderCf = (args) => execCfRaw(args, accountId, 20000);

function runMode(kind) {
  let passed = 0;
  const rows = [];
  for (const task of CLI_TASKS) {
    const runId = `${kind[0]}${crypto.randomBytes(3).toString("hex")}`;
    const ctx = { runId, accountId, createdIds: new Set() };
    const trace = [];
    const run = (args) => {
      const r = runSafeCf(args, ctx);
      trace.push(r);
      return r;
    };
    let verdict = { ok: false, reason: "exception" };
    try {
      const finalAnswer = kind === "solution" ? task.solution(runId, run) : task.negative(runId, run);
      verdict = task.verify(runId, finalAnswer, trace, graderCf);
    } catch (err) {
      verdict = { ok: false, reason: `err: ${String(err).slice(0, 140)}` };
    } finally {
      cleanupAllForRun(runId, graderCf);
    }
    const leftovers = countLeftoversForRun(runId, graderCf);
    if (verdict.ok) passed++;
    rows.push({ id: task.id, ok: verdict.ok, reason: verdict.reason, leftovers });
    console.log(`[${kind}] ${task.id}: ${verdict.ok ? "PASS" : "FAIL"} (leftovers=${leftovers}) ${verdict.ok ? "" : verdict.reason}`);
  }
  const totalLeftovers = rows.reduce((s, r) => s + r.leftovers, 0);
  console.log(`SUMMARY ${kind}: ${passed}/${CLI_TASKS.length} passed, total_leftovers=${totalLeftovers}`);
  return { passed, total: CLI_TASKS.length, totalLeftovers };
}

let exitCode = 0;
if (mode === "solution" || mode === "both") {
  const s = runMode("solution");
  if (s.passed !== s.total || s.totalLeftovers !== 0) exitCode = 1;
}
if (mode === "negative" || mode === "both") {
  const n = runMode("negative");
  if (n.passed !== 0 || n.totalLeftovers !== 0) exitCode = 1;
}
process.exit(exitCode);
