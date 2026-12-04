import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { KERNEL_VERSION } from "../kernel/index.mjs";
import { typecheckWorkersTs, typecheckWorkersFiles } from "../kernel/typecheck.mjs";
import { runTortureSuite } from "./torture_suite.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const SITE_URL = process.env.SUNDOG_SITE_URL || "https://sundog.customer0.dev";
const SKIP_UI = process.argv.includes("--local-only");

const report = {
  checkedAt: new Date().toISOString(),
  siteUrl: SITE_URL,
  checks: {},
};

const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
const siteNav = fs.readFileSync(path.join(REPO, "site/src/siteNav.ts"), "utf8");
const verdict = JSON.parse(fs.readFileSync(path.join(REPO, "fable-trial/verdict.json"), "utf8"));
const siteVerdict = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_verdict_1_0.json"), "utf8"));

assert.equal(pkg.version, "0.97.0", "package.json must be 0.97.0");
assert.equal(KERNEL_VERSION, "0.97.0", "KERNEL_VERSION must be 0.97.0");
assert.ok(siteNav.includes('SITE_VERSION = "v0.97"'), "siteNav.ts must declare v0.97");
assert.equal(verdict.verdict, "AUDIT_V097_PASS", "verdict must be AUDIT_V097_PASS (not 1.0)");
assert.equal(siteVerdict.verdict, "AUDIT_V097_PASS", "site verdict must be AUDIT_V097_PASS");
assert.ok(!JSON.stringify(verdict).includes("READY_1_0"), "verdict must not claim READY_1_0");
report.checks.version = { ok: true, version: pkg.version, verdict: verdict.verdict };

typecheckWorkersTs('export default { fetch(): Response { return new Response("warm"); } };');
const t0 = performance.now();
const goodTc = typecheckWorkersTs(
  'import { DurableObject } from "cloudflare:workers"; export interface Env { COLD_BUCKET: R2Bucket } export class C extends DurableObject<Env> { async fetch(): Promise<Response> { await this.env.COLD_BUCKET.head("k"); return new Response("ok"); } }',
);
const goodMs = Math.round((performance.now() - t0) * 10) / 10;
assert.equal(goodTc.ok, true, "valid DurableObject<Env> must typecheck cleanly");
assert.ok(goodMs < 100, `warm tsc must be <100ms, got ${goodMs}ms`);
const multiTc = typecheckWorkersFiles({
  "src/index.ts": 'import { f } from "./h"; export default { fetch(_r: Request, env: { DB: D1Database }) { return f(env.DB); } };',
  "src/h.ts": 'export async function f(db: D1Database) { const r = await db.prepare("SELECT 1").run(); return Response.json({ id: r.lastInsertId }); }',
});
assert.equal(multiTc.ok, false, "multi-file tsc must catch hallucinated D1 lastInsertId in secondary file");
report.checks.inProcessTsc = { ok: true, warmMs: goodMs, multiFileCaught: true };

const trialC = JSON.parse(fs.readFileSync(path.join(REPO, "fable-trial/trial_c_results.json"), "utf8"));
assert.equal(trialC.totalTasks, 16, "Trial C must have 16 tasks");
assert.equal(trialC.sundogPassed, 16, `Trial C must be 16/16, got ${trialC.sundogPassed}/16`);
assert.equal(trialC.sundogHallucinationRate, 0, "Trial C hallucination rate must be 0");
report.checks.trialC = {
  ok: true,
  sundogPassed: trialC.sundogPassed,
  rawPassed: trialC.rawPassed,
  total: trialC.totalTasks,
  sundogHallucinationRate: trialC.sundogHallucinationRate,
};

const torture = runTortureSuite();
assert.equal(torture.passedAll, true, "Torture suite must have 0 false corruptions");
assert.equal(torture.corrupted, 0, "Torture suite corrupted count must be 0");

const replayOut = execSync("node bench/whitebox_audit.mjs --replay --no-write", { cwd: REPO, encoding: "utf8" });
const redteam = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_redteam.json"), "utf8"));
assert.equal(redteam.passedGate, true, "White-box gpt-6.2-astra audit must pass");
assert.equal(redteam.breaksFound, 0, `White-box audit must have 0 unpatched breaks, got ${redteam.breaksFound}`);
assert.ok(redteam.casesTotal >= 12, "White-box audit must have >=12 cases");
report.checks.redteamAndTorture = {
  ok: true,
  auditor: redteam.auditor,
  whiteboxCases: redteam.casesTotal,
  whiteboxBreaks: redteam.breaksFound,
  tortureCorrupted: torture.corrupted,
  tortureTotal: torture.total,
  replayLines: replayOut.trim().split("\n").length,
};

const alchemy = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_alchemy.json"), "utf8"));
const cf = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_alchemy_counterfactuals.json"), "utf8"));
assert.ok(alchemy.total >= 10, `Alchemy bench must have >=10 live tasks, got ${alchemy.total}`);
assert.equal(alchemy.summary.allDestroyed, true, "All live Alchemy stages must be destroyed (0 orphans)");
assert.ok(alchemy.summary.sundogPassed > alchemy.summary.rawPassed, "Sundog must beat Raw on live Alchemy bench");
const taskIds = new Set(alchemy.tasks.map((t) => t.id));
for (const reqId of [
  "task-04-do-r2-cold-archive",
  "task-05-d1-migrations-crud",
  "task-06-r2-metadata-etag-rename",
  "task-08-queues-producer-consumer",
  "task-10-domain-multi-aggregate",
]) {
  assert.ok(taskIds.has(reqId), `Missing required Alchemy task ${reqId}`);
}
const doR2Task = alchemy.tasks.find((t) => t.id === "task-04-do-r2-cold-archive");
assert.equal(doR2Task?.sundog?.passed, true, "DO->R2 cold archive task must pass live with Sundog");
assert.ok(cf.total >= 5, `Must emit >=5 verified counterfactual receipts, got ${cf.total}`);
report.checks.alchemyLive = {
  ok: true,
  total: alchemy.total,
  sundogPassed: alchemy.summary.sundogPassed,
  rawPassed: alchemy.summary.rawPassed,
  allDestroyed: alchemy.summary.allDestroyed,
  counterfactualReceipts: cf.total,
};

const ssiV2 = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_ssi_v2.json"), "utf8"));
const ssiSundog = ssiV2.summary?.sundogSSI ?? ssiV2.sundogRate;
const ssiRaw = ssiV2.summary?.rawSSI ?? ssiV2.rawRate;
assert.ok(ssiV2.total >= 120, "SSI v2 must have >=120 pairs");
assert.ok(ssiSundog > ssiRaw, "SSI v2 Sundog must beat Raw");
report.checks.ssiV2 = { ok: true, total: ssiV2.total, sundogSSI: ssiSundog, rawSSI: ssiRaw };

if (!SKIP_UI) {
  const pwPath = path.resolve(REPO, "../wt-spike/node_modules/playwright/index.mjs");
  const { chromium } = await import(pathToFileURL(pwPath).href);
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));
  await page.goto(`${SITE_URL}/bench`, { waitUntil: "networkidle", timeout: 30000 });
  const benchData = await page.evaluate(() => ({
    textLen: document.body.innerText.length,
    hasV097: document.body.innerText.includes("0.97") || document.body.innerText.includes("v0.97"),
    hasReady10: document.body.innerText.includes("READY_1_0"),
    overflow1280: document.documentElement.scrollWidth - window.innerWidth,
  }));
  assert.equal(pageErrors.length, 0, `pageErrors: ${pageErrors.join("; ")}`);
  assert.equal(benchData.hasV097, true, "live /bench must show v0.97");
  assert.equal(benchData.hasReady10, false, "live /bench must not claim READY_1_0");
  assert.ok(benchData.overflow1280 <= 1, `1280 overflow ${benchData.overflow1280}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  const overflow390 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow390 <= 1, `390 overflow ${overflow390}`);
  await browser.close();
  report.checks.liveUi = { ok: true, ...benchData, overflow390 };
}

console.log(JSON.stringify(report, null, 2));
console.log("PASS_V097_GATE");
