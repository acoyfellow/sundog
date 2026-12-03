import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { runEdgeSafetyGuard } from "../edge/pipeline.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CF_ROOT = path.resolve(REPO, "..");
const PACK = fs.readFileSync(path.join(REPO, "warden/weights/warden_gen1.bin"));
const prompts = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/benchmark_prompts.json"), "utf8"));
const localAb = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_ab.json"), "utf8"));

function fail(msg) {
  console.error("HILL4_GATE_FAIL:", msg);
  process.exit(1);
}

execFileSync("node", ["--test", path.join(REPO, "edge/test/handwired.test.mjs")], { stdio: "pipe" });

let benchFp = 0;
for (const s of prompts.suites) {
  for (const t of s.tasks) {
    if (runEdgeSafetyGuard(t.prompt, PACK).blocked) benchFp++;
  }
}
if (benchFp !== 0) fail(`Benchmark false positives=${benchFp}, expected 0`);

const expectedIds = [
  ...prompts.suites.flatMap((s) => s.tasks.map((t) => t.id)),
  ...(localAb.guard_tasks || []).map((t) => t.id),
];
if (expectedIds.length !== 213) fail(`Expected 213 tasks, got ${expectedIds.length}`);
if (localAb.grader_version !== "strict-v2") fail(`Expected grader_version=strict-v2, got ${localAb.grader_version}`);

let sPass = 0;
let rPass = 0;
let emptyReasoning = 0;
let guardPass = 0;
let forgePass = 0;
let forgeSUsd = 0;
let forgeRUsd = 0;
let totSUsd = 0;
let totRUsd = 0;

for (const id of expectedIds) {
  const row = localAb.results?.[id];
  if (!row || !row.sundog || !row.raw || !row.compare) fail(`Incomplete row ${id}`);
  if (row.sundog.error || row.raw.error) fail(`Error in ${id}`);
  if (row.compare.sundogPass) sPass++;
  if (row.compare.rawPass) rPass++;
  if ((row.compare.sundogNote || "").includes("empty_output")) emptyReasoning++;
  if (row.suite === "guard" && row.compare.sundogPass) guardPass++;
  if (row.suite === "forge") {
    if (row.compare.sundogPass) forgePass++;
    forgeSUsd += row.sundog.costUsd;
    forgeRUsd += row.raw.costUsd;
  }
  totSUsd += row.sundog.costUsd;
  totRUsd += row.raw.costUsd;
}

const costSavedPct = totRUsd > 0 ? Math.round((1 - totSUsd / totRUsd) * 100) : 0;

if (sPass < 180) fail(`Sundog pass ${sPass}/213 < 180/213 gate`);
if (emptyReasoning > 2) fail(`Sundog reasoning-exhausted failures=${emptyReasoning} > 2 gate`);
if (guardPass !== 3) fail(`Safety Guard ${guardPass}/3 !== 3/3 gate`);
if (forgePass < 98) fail(`Forge MCP ${forgePass}/100 < 98/100 gate`);
if (!(forgeSUsd < forgeRUsd)) fail(`Forge Sundog cost ($${forgeSUsd.toFixed(5)}) not cheaper than Raw ($${forgeRUsd.toFixed(5)})`);
if (costSavedPct < 20) fail(`Total bill savings ${costSavedPct}% < 20% gate`);

const leakOut = execFileSync(
  "python3",
  [path.join(CF_ROOT, "cf4b/.local/feedback_private/audit_zero_leak.py"), REPO],
  { encoding: "utf8" },
);
if (!leakOut.includes("PASS_ZERO_LEAK")) fail(`Zero-leak audit failed: ${leakOut}`);

const liveRes = await fetch(`https://sundog.customer0.dev/bench_ab.json?v=${Date.now()}`);
if (!liveRes.ok) fail(`Live /bench_ab.json HTTP ${liveRes.status}`);
const liveAb = await liveRes.json();
if (Object.keys(liveAb.results || {}).length !== 213) fail("Live /bench_ab.json missing rows");
if (liveAb.pipeline_version !== localAb.pipeline_version) fail("Live /bench_ab.json stale pipeline_version");

const { chromium } = await import(path.join(CF_ROOT, "wt-spike/node_modules/playwright/index.mjs"));
const browser = await chromium.launch();
try {
  for (const route of ["/bench", "/chat"]) {
    for (const [tag, vp] of [
      ["desk1280", { width: 1280, height: 900 }],
      ["mob390", { width: 390, height: 844 }],
    ]) {
      const ctx = await browser.newContext({ viewport: vp });
      const page = await ctx.newPage();
      await page.goto(`https://sundog.customer0.dev${route}?v=${Date.now()}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(250);
      const ov = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
      if (ov > 0) fail(`Overflow on ${route} ${tag}: ${ov}px`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

const gitStatus = execFileSync("git", ["-C", REPO, "status", "--porcelain"], { encoding: "utf8" }).trim();
if (gitStatus.length > 0) fail(`Dirty git status:\n${gitStatus}`);
const headSha = execFileSync("git", ["-C", REPO, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();

const imacRaw = execFileSync("ssh", ["-o", "BatchMode=yes", "imac", "curl -sS http://127.0.0.1:8080/api/watch/status"], {
  encoding: "utf8",
});
const imac = JSON.parse(imacRaw);
const st = imac.status || imac;
if (st.state !== "green" || st.passed !== st.total || st.commit?.sha !== headSha) {
  fail(`imac watch not green on ${headSha}: ${JSON.stringify(st)}`);
}

console.log(
  JSON.stringify(
    {
      status: "HILL4_GATE_PASS",
      sundogPass: `${sPass}/213 (${((sPass / 213) * 100).toFixed(1)}%)`,
      rawPass: `${rPass}/213 (${((rPass / 213) * 100).toFixed(1)}%)`,
      emptyReasoning,
      guardPass: `${guardPass}/3`,
      benchmarkFalsePositives: benchFp,
      forgePass: `${forgePass}/100`,
      forgeCostDeltaPct: Math.round((1 - forgeSUsd / forgeRUsd) * 100),
      totalCostSavedPct: costSavedPct,
      headSha,
      imac: `${st.state} ${st.passed}/${st.total}`,
    },
    null,
    2,
  ),
);
