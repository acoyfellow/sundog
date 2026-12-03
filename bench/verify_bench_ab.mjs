import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CF_ROOT = path.resolve(REPO, "..");
const prompts = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/benchmark_prompts.json"), "utf8"));
const localAb = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_ab.json"), "utf8"));

const expectedIds = [
  ...prompts.suites.flatMap((s) => s.tasks.map((t) => t.id)),
  ...(localAb.guard_tasks || []).map((t) => t.id),
];

function fail(msg) {
  console.error("BENCH_AB_GATE_FAIL:", msg);
  process.exit(1);
}

if (expectedIds.length !== 213) fail(`Expected 213 tasks, got ${expectedIds.length}`);
if (localAb.grader_version !== "strict-v2") fail(`Expected strict-v2 grader, got ${localAb.grader_version}`);

for (const id of expectedIds) {
  const row = localAb.results?.[id];
  if (!row) fail(`Missing local receipt for ${id}`);
  if (!row.sundog || !row.raw || !row.compare) fail(`Incomplete local receipt for ${id}`);
  if (row.sundog.error || row.raw.error) fail(`Error present in ${id}`);
  if (typeof row.compare.sundogPass !== "boolean" || typeof row.compare.rawPass !== "boolean") {
    fail(`Missing boolean pass flags in ${id}`);
  }
}

const leakOut = execFileSync(
  "python3",
  [path.join(CF_ROOT, "cf4b/.local/feedback_private/audit_zero_leak.py"), REPO],
  { encoding: "utf8" },
);
if (!leakOut.includes("PASS_ZERO_LEAK")) fail(`Zero-leak audit failed: ${leakOut}`);

const liveRes = await fetch(`https://sundog.customer0.dev/bench_ab.json?v=${Date.now()}`);
if (!liveRes.ok) fail(`Live /bench_ab.json HTTP ${liveRes.status}`);
const liveAb = await liveRes.json();
if (Object.keys(liveAb.results || {}).length !== 213) {
  fail(`Live /bench_ab.json count=${Object.keys(liveAb.results || {}).length}, expected 213`);
}
if (liveAb.grader_version !== "strict-v2") fail(`Live grader_version=${liveAb.grader_version}`);

const { chromium } = await import(path.join(CF_ROOT, "wt-spike/node_modules/playwright/index.mjs"));
const browser = await chromium.launch();
const viewports = [
  ["desk1280", { width: 1280, height: 900 }],
  ["mob390", { width: 390, height: 844 }],
];
const tabCounts = {};
try {
  for (const [tag, vp] of viewports) {
    const ctx = await browser.newContext({ viewport: vp });
    const page = await ctx.newPage();
    await page.goto(`https://sundog.customer0.dev/bench?v=${Date.now()}`, { waitUntil: "networkidle" });
    await page.locator('[data-testid="bench-tab-cf_cli"]').waitFor({ timeout: 15000 });
    await page.waitForTimeout(250);
    const ov = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
    if (ov > 0) fail(`Horizontal overflow on ${tag}: ${ov}px`);
    if (tag === "desk1280") {
      for (const [tab, want] of [
        ["cf_cli", 12],
        ["blind_cfb", 18],
        ["workers_micro", 80],
        ["forge", 100],
        ["guard", 3],
      ]) {
        await page.locator(`[data-testid="bench-tab-${tab}"]`).click();
        await page.waitForTimeout(120);
        const tabText = await page.locator(`[data-testid="bench-tab-${tab}"]`).innerText();
        const rows = await page.locator('[data-testid^="bench-row-"]').count();
        tabCounts[tab] = { tabText, rows };
        if (rows !== want) fail(`Tab ${tab} expected ${want} rows, got ${rows}`);
        if (!tabText.includes(`(${want}/${want})`)) fail(`Tab ${tab} not 100% run: ${tabText}`);
      }
    }
    await ctx.close();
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
      status: "BENCH_AB_GATE_PASS",
      total: 213,
      grader_version: liveAb.grader_version,
      headSha,
      imac: `${st.state} ${st.passed}/${st.total}`,
      tabCounts,
    },
    null,
    2,
  ),
);
