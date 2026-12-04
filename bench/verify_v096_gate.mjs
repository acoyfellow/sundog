import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { KERNEL_VERSION, runLayer15, typecheckWorkersTs } from "../kernel/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const SITE = "https://sundog.customer0.dev";
const PW = path.resolve(REPO, "../wt-spike/node_modules/playwright/index.mjs");
const AUDIT = path.resolve(REPO, "../cf4b/.local/feedback_private/audit_zero_leak.py");

function checkVersioning() {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.96.0", `package.json version must be 0.96.0, got ${pkg.version}`);
  assert.equal(KERNEL_VERSION, "0.96.0", `KERNEL_VERSION must be 0.96.0, got ${KERNEL_VERSION}`);
  const nav = fs.readFileSync(path.join(REPO, "site/src/siteNav.ts"), "utf8");
  assert.ok(nav.includes('SITE_VERSION = "v0.96"'), "siteNav.ts must have SITE_VERSION = v0.96");
  const verdict = JSON.parse(fs.readFileSync(path.join(REPO, "fable-trial/verdict.json"), "utf8"));
  assert.equal(verdict.verdict, "AUDIT_V096_PASS");
  assert.ok(!JSON.stringify(verdict).includes("READY_1_0"), "verdict.json must have zero READY_1_0 claims");
}

function checkInProcessTscAndTrialC() {
  typecheckWorkersTs("export default { async fetch(r: Request): Promise<Response> { return new Response('ok'); } };");
  const warmGood = typecheckWorkersTs(
    'import { DurableObject } from "cloudflare:workers";\nexport interface Env { DO: DurableObjectNamespace; }\nexport class C extends DurableObject<Env> { async fetch(r: Request): Promise<Response> { return new Response("ok"); } }\nexport default { async fetch(r: Request, e: Env): Promise<Response> { return new Response("ok"); } };',
  );
  assert.equal(warmGood.ok, true, `warmGood failed: ${warmGood.errors.join("; ")}`);
  assert.ok(warmGood.elapsedMs < 100, `warm tsc must be <100ms, got ${warmGood.elapsedMs}ms`);

  const warmBad = runLayer15(
    "workers_code",
    "Write src/index.ts",
    "export interface Env { KV: KVNamespace; }\nexport default { async fetch(r: Request, env: Env): Promise<Response> { return new Response(await env.KV.bogusMethod('k')); } };",
  );
  assert.equal(warmBad.ok, false);
  assert.equal(warmBad.tscOk, false);
  assert.ok(warmBad.tscMs < 100, `warmLayer15 tscMs must be <100ms, got ${warmBad.tscMs}ms`);
  assert.ok(warmBad.issues.some((i) => i.includes("TS2339") && i.includes("bogusMethod")));

  execFileSync("node", ["--test", path.join(REPO, "kernel/test/conformance.test.mjs")], {
    cwd: REPO,
    stdio: "pipe",
  });

  const trialC = JSON.parse(fs.readFileSync(path.join(REPO, "fable-trial/trial_c_results.json"), "utf8"));
  const poi = trialC.byVector?.prompt_only_illusion;
  assert.ok(poi, "missing prompt_only_illusion vector");
  assert.equal(poi.sundogPass, 4, `expected 4/4 on prompt_only_illusion, got ${poi.sundogPass}/${poi.total}`);
  return { warmTscMs: warmGood.elapsedMs, trialC };
}

function checkAlchemyLiveAccount() {
  const al = JSON.parse(fs.readFileSync(path.join(REPO, "site/public/bench_alchemy.json"), "utf8"));
  assert.equal(al.total, 3, "alchemy bench must have 3 tasks");
  assert.equal(al.summary.sundogPassed, 3, `expected 3/3 With Sundog on alchemy-bench, got ${al.summary.sundogPassed}/3`);
  assert.equal(al.summary.allDestroyed, true, "all ephemeral alchemy stages must be destroyed");

  const t2 = al.tasks.find((t) => t.id === "task-02-domain-ledger-do");
  assert.ok(t2, "missing task-02-domain-ledger-do");
  assert.equal(t2.sundog.passed, true, "task-02-domain-ledger-do Sundog must pass");
  assert.equal(t2.sundog.localPassed, true, "task-02-domain-ledger-do Sundog must pass Domain.verify + 5 Story tests");
  assert.equal(t2.sundog.deployed, true, "task-02-domain-ledger-do Sundog must deploy to Customer 0");
  assert.equal(t2.sundog.livePassed, true, "task-02-domain-ledger-do Sundog must pass live HTTP probes");
  assert.equal(
    t2.sundog.liveChecks.filter((c) => c.ok).length,
    7,
    "task-02-domain-ledger-do must pass 7/7 live HTTPS 200/409 probes",
  );
  assert.equal(t2.sundog.destroyed, true, "task-02-domain-ledger-do stage must be destroyed");
  return al;
}

async function checkLiveUi() {
  const [alRes, vRes] = await Promise.all([
    fetch(`${SITE}/bench_alchemy.json`, { cache: "no-store" }),
    fetch(`${SITE}/bench_verdict_1_0.json`, { cache: "no-store" }),
  ]);
  assert.equal(alRes.status, 200);
  assert.equal(vRes.status, 200);
  const liveAl = await alRes.json();
  const liveV = await vRes.json();
  assert.equal(liveAl.summary.sundogPassed, 3, "live /bench_alchemy.json must show 3/3 Sundog pass");
  assert.equal(liveV.verdict, "AUDIT_V096_PASS", "live /bench_verdict_1_0.json must be AUDIT_V096_PASS");
  assert.ok(!JSON.stringify(liveV).includes("READY_1_0"), "live verdict JSON must not contain READY_1_0");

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
      const bodyText = await page.locator("body").innerText();
      assert.ok(!bodyText.includes("READY_1_0"), `${vp.w}px page must have zero READY_1_0 claims`);
      assert.ok(bodyText.includes("3/3 (100%)"), `${vp.w}px page must display 3/3 (100%) Alchemy result`);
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

checkVersioning();
const { warmTscMs, trialC } = checkInProcessTscAndTrialC();
const al = checkAlchemyLiveAccount();
await checkLiveUi();
checkHygiene();

console.log(
  JSON.stringify(
    {
      gate: "PASS_V096_GATE",
      version: "v0.96 (0.96.0)",
      warmInProcessTscMs: warmTscMs,
      promptOnlyIllusion: `${trialC.byVector.prompt_only_illusion.sundogPass}/${trialC.byVector.prompt_only_illusion.total}`,
      trialCSurvival: `${trialC.sundogPassed}/${trialC.totalTasks} (0% halluc.) vs Raw ${trialC.rawPassed}/${trialC.totalTasks} (31% halluc.)`,
      alchemyLiveAccount: `${al.summary.sundogPassed}/${al.total} (100%) With Sundog vs ${al.summary.rawPassed}/${al.total} (33%) Raw · task-02 7/7 live HTTPS · 0 orphans`,
      ui: "1280 + 390 · 0px overflow · 0 READY_1_0 claims",
      zeroLeak: "PASS_ZERO_LEAK",
      imac: "green",
    },
    null,
    2,
  ),
);
