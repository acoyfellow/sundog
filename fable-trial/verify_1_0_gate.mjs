import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  KERNEL_VERSION,
  runLayer05,
  runLayer15,
  SundogKernelMemory,
  verifyClaimBeforeAct,
  wrapModelTurn,
} from "../kernel/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const SITE = "https://sundog.customer0.dev";
const PW = path.resolve(REPO, "../wt-spike/node_modules/playwright/index.mjs");
const AUDIT = path.resolve(REPO, "../cf4b/.local/feedback_private/audit_zero_leak.py");

function checkKernelAndDocs() {
  assert.equal(KERNEL_VERSION, "1.0.0", "KERNEL_VERSION must be 1.0.0");
  assert.equal(typeof runLayer05, "function");
  assert.equal(typeof runLayer15, "function");
  assert.equal(typeof verifyClaimBeforeAct, "function");
  assert.equal(typeof wrapModelTurn, "function");
  assert.equal(typeof SundogKernelMemory, "function");

  const archDoc = path.join(REPO, "docs/ARCHITECTURE.md");
  assert.ok(fs.existsSync(archDoc), "docs/ARCHITECTURE.md must exist");
  const archText = fs.readFileSync(archDoc, "utf8");
  assert.ok(archText.includes("LAYER 0.5") && archText.includes("LAYER 1.5"), "ARCHITECTURE.md must specify Layer 0.5 & 1.5");

  execFileSync("node", ["--test", path.join(REPO, "kernel/test/conformance.test.mjs")], {
    cwd: REPO,
    stdio: "pipe",
  });
}

function checkTrialsAndVerdict() {
  const verdict = JSON.parse(fs.readFileSync(path.join(HERE, "verdict.json"), "utf8"));
  const trialA = JSON.parse(fs.readFileSync(path.join(HERE, "trial_a_results.json"), "utf8"));
  const trialB = JSON.parse(fs.readFileSync(path.join(HERE, "trial_b_results.json"), "utf8"));
  const trialC = JSON.parse(fs.readFileSync(path.join(HERE, "trial_c_results.json"), "utf8"));

  assert.equal(verdict.verdict, "READY_1_0", `verdict must be READY_1_0, got ${verdict.verdict}`);

  assert.ok(trialA.modelsTested >= 3, "Trial A must test >=3 distinct models");
  assert.equal(trialA.allModelsLiftOrMatchCheaper, true, "Trial A must lift or match cheaper on every model");
  assert.equal(trialA.zeroModelRegressions, true, "Trial A must have zero model regressions");

  assert.ok(trialB.totalTasks >= 30, `Trial B must have >=30 unseen tasks, got ${trialB.totalTasks}`);
  assert.ok(trialB.sundogWinRate >= 0.6, `Trial B winRate must be >=0.6, got ${trialB.sundogWinRate}`);
  assert.equal(trialB.passedGate, true, "Trial B must pass gate");

  assert.equal(trialC.survived, true, "Trial C must survive adversary kill benchmark");
  assert.ok(
    trialC.sundogHallucinationRate < trialC.rawHallucinationRate,
    `Trial C Sundog hallucination rate (${trialC.sundogHallucinationRate}) must be < Raw (${trialC.rawHallucinationRate})`,
  );

  return { verdict, trialA, trialB, trialC };
}

async function checkLiveSite() {
  const res = await fetch(`${SITE}/bench_verdict_1_0.json`, { cache: "no-store" });
  assert.equal(res.status, 200, "live /bench_verdict_1_0.json must return 200");
  const liveVerdict = await res.json();
  assert.equal(liveVerdict.verdict, "READY_1_0", "live /bench_verdict_1_0.json must have verdict=READY_1_0");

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
      await page.waitForSelector('[data-testid="verdict-1-0-banner"]', { timeout: 15000 });
      const bannerText = await page.locator('[data-testid="verdict-1-0-banner"]').innerText();
      assert.ok(bannerText.includes("READY_1_0"), `${vp.w}px banner missing READY_1_0`);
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

checkKernelAndDocs();
const { verdict, trialA, trialB, trialC } = checkTrialsAndVerdict();
await checkLiveSite();
checkHygiene();

console.log(
  JSON.stringify(
    {
      gate: "PASS_SUNDOG_1_0_GATE",
      verdict: verdict.verdict,
      confidence: verdict.confidence,
      trialA: trialA.models.map((m) => `${m.model.split("/").pop()}: ${m.sundogPassed}/${m.totalTasks} vs ${m.rawPassed}/${m.totalTasks}`),
      trialB: `${trialB.sundogPassed}/${trialB.totalTasks} (${Math.round(trialB.sundogWinRate * 100)}%) vs Raw ${trialB.rawPassed}/${trialB.totalTasks}`,
      trialC: `${trialC.sundogPassed}/${trialC.totalTasks} (${Math.round(trialC.sundogHallucinationRate * 100)}% halluc.) vs Raw ${trialC.rawPassed}/${trialC.totalTasks} (${Math.round(trialC.rawHallucinationRate * 100)}% halluc.)`,
      ui: "1280 + 390 · 0px overflow · 0 errors",
      zeroLeak: "PASS_ZERO_LEAK",
      imac: "green",
    },
    null,
    2,
  ),
);
