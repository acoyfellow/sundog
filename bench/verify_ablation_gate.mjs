import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runTortureSuite } from "./torture_suite.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const SITE = "https://sundog.customer0.dev";
const PW = path.resolve(REPO, "../wt-spike/node_modules/playwright/index.mjs");
const AUDIT = path.resolve(REPO, "../cf4b/.local/feedback_private/audit_zero_leak.py");

function checkLocalAblationAndTorture() {
  const torture = runTortureSuite();
  assert.equal(torture.total, 10, "Torture Suite must have 10 valid TypeScript cases");
  assert.equal(torture.falseCorruptions, 0, `expected 0/10 false corruptions, got ${torture.falseCorruptions}`);
  assert.equal(torture.passedAll, true, "all 10 Torture Suite cases must compile cleanly after Layer 1.5");

  const abl = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_ablation.json"), "utf8"));
  assert.ok(abl.arms.length >= 6, "bench_ablation.json must have >=6 arms");
  assert.equal(abl.tortureSuite.falseCorruptions, 0);
  assert.equal(abl.findings.fullBeatsWishes, true, "Full Sundog Kernel must beat Wishes-Only");
  assert.equal(abl.findings.fullBeatsRegex, true, "Full Sundog Kernel must beat Regex-Only");
  assert.equal(abl.findings.compilerBeatsRegex, true, "Compiler/Schema Gate must beat Regex-Only");
  return abl;
}

async function checkLiveSite(expectedArms) {
  const res = await fetch(`${SITE}/bench_ablation.json`, { cache: "no-store" });
  assert.equal(res.status, 200, "live /bench_ablation.json must return 200");
  const live = await res.json();
  assert.equal(live.tortureSuite.falseCorruptions, 0);
  assert.equal(live.findings.fullBeatsWishes, true);
  assert.equal(live.findings.fullBeatsRegex, true);

  const { chromium } = await import(PW);
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    for (const vp of [
      { w: 1280, h: 900 },
      { w: 390, h: 844 },
    ]) {
      const page = await browser.newPage({ viewport: { width: vp.w, height: vp.h } });
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(`${SITE}/bench`, { waitUntil: "networkidle", timeout: 30000 });
      await page.waitForSelector('[data-testid="bench-ablation-table"]', { timeout: 15000 });
      const rows = await page.locator('[data-testid^="ablation-row-"]').count();
      assert.equal(rows, expectedArms, `${vp.w}px expected ${expectedArms} ablation rows, got ${rows}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `${vp.w}px horizontal overflow ${overflow}px`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  assert.equal(errors.length, 0, `Playwright errors: ${errors.join("; ")}`);
}

function checkHygiene() {
  const leak = execFileSync("python3", [AUDIT], { cwd: REPO, encoding: "utf8" });
  assert.ok(leak.includes("PASS_ZERO_LEAK"), `zero-leak audit failed: ${leak.slice(0, 250)}`);

  const status = execFileSync("git", ["status", "--short"], { cwd: REPO, encoding: "utf8" }).trim();
  assert.equal(status, "", `git status not clean:\n${status}`);

  const watch = JSON.parse(
    execFileSync("ssh", ["-o", "BatchMode=yes", "imac", "curl -sf http://127.0.0.1:8080/api/watch/status"], {
      encoding: "utf8",
    }),
  );
  assert.equal(watch?.status?.state, "green", `imac watch not green: ${watch?.status?.state}`);
}

const abl = checkLocalAblationAndTorture();
await checkLiveSite(abl.arms.length);
checkHygiene();

console.log(
  JSON.stringify(
    {
      gate: "PASS_ABLATION_GATE",
      tortureFalseCorruptions: `${abl.tortureSuite.falseCorruptions}/${abl.tortureSuite.total}`,
      arms: abl.arms.map((a) => `${a.label}: ${a.totalPassed}/${a.totalTasks} (${Math.round(a.passRate * 100)}%) · $${a.totalCostUsd.toFixed(4)}`),
      ui: "1280 + 390 · 0px overflow · 0 errors",
      zeroLeak: "PASS_ZERO_LEAK",
      imac: "green",
    },
    null,
    2,
  ),
);
