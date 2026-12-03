import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const SITE_URL = "https://sundog.customer0.dev";
const PW_PATH = path.resolve(REPO, "../wt-spike/node_modules/playwright/index.mjs");
const AUDIT_SCRIPT = path.resolve(REPO, "../cf4b/.local/feedback_private/audit_zero_leak.py");

async function main() {
  const [alRes, ssiRes] = await Promise.all([
    fetch(`${SITE_URL}/bench_alchemy.json`, { cache: "no-store" }),
    fetch(`${SITE_URL}/bench_ssi.json`, { cache: "no-store" }),
  ]);
  assert.equal(alRes.status, 200, "live /bench_alchemy.json must return 200");
  assert.equal(ssiRes.status, 200, "live /bench_ssi.json must return 200");

  const al = await alRes.json();
  const ssi = await ssiRes.json();

  assert.equal(al.total, 3, "alchemy bench must have 3 tasks");
  assert.equal(al.account, "Customer 0", "alchemy bench must target Customer 0");
  assert.equal(al.summary.allDestroyed, true, "all ephemeral alchemy stages must be destroyed");
  assert.ok(al.summary.sundogPassed >= 2, `sundog alchemy pass count >= 2 (got ${al.summary.sundogPassed})`);
  assert.ok(al.summary.sundogPassed >= al.summary.rawPassed, "sundog must match or beat raw on alchemy bench");

  for (const t of al.tasks) {
    for (const arm of ["sundog", "raw"]) {
      const a = t[arm];
      assert.ok(a, `${t.id} missing ${arm}`);
      assert.equal(a.destroyed, true, `${t.id} ${arm} not destroyed`);
      assert.equal(a.destroyExit, 0, `${t.id} ${arm} destroy exit != 0`);
      assert.ok(a.turns >= 1, `${t.id} ${arm} must run >= 1 turn`);
      if (a.passed) {
        assert.equal(a.localPassed, true, `${t.id} ${arm} passed without local proof`);
        assert.equal(a.deployed, true, `${t.id} ${arm} passed without deploy`);
        assert.equal(a.livePassed, true, `${t.id} ${arm} passed without live HTTP checks`);
        assert.ok(a.liveChecks.length >= 5, `${t.id} ${arm} must have >= 5 live HTTP probes`);
      }
    }
  }

  assert.ok(ssi.total >= 18, `SSI must have >= 18 counterfactual probes (got ${ssi.total})`);
  for (const cat of ["stale_rollback", "lingering_error", "swapped_output"]) {
    assert.ok((ssi.summary.byCategory?.[cat]?.total || 0) >= 6, `SSI missing >= 6 rows in ${cat}`);
  }
  assert.ok(
    ssi.summary.sundogSSI > ssi.summary.rawSSI,
    `Sundog SSI (${ssi.summary.sundogSSI}) must beat Raw SSI (${ssi.summary.rawSSI})`,
  );
  for (const r of ssi.rows) {
    assert.ok(r.sundog.totalTokens > 0 && r.raw.totalTokens > 0, `${r.id} missing live token counts`);
  }

  const { chromium } = await import(PW_PATH);
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  try {
    for (const vp of [
      { name: "desktop", width: 1280, height: 900 },
      { name: "mobile", width: 390, height: 844 },
    ]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(`${vp.name}: ${e.message}`));
      await page.goto(`${SITE_URL}/bench`, { waitUntil: "networkidle", timeout: 30000 });
      await page.waitForSelector('[data-testid="bench-alchemy-table"]', { timeout: 15000 });
      const ov1 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(ov1 <= 0, `${vp.name} alchemy tab horizontal overflow: ${ov1}px`);
      const alchemyRows = await page.locator('[data-testid^="alchemy-row-"]').count();
      assert.equal(alchemyRows, 3, `${vp.name} expected 3 alchemy rows, got ${alchemyRows}`);

      await page.click('[data-testid="bench-tab-ssi"]');
      await page.waitForSelector('[data-testid="bench-ssi-table"]', { timeout: 10000 });
      const ov2 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(ov2 <= 0, `${vp.name} ssi tab horizontal overflow: ${ov2}px`);
      const ssiRows = await page.locator('[data-testid^="ssi-row-"]').count();
      assert.equal(ssiRows, 18, `${vp.name} expected 18 ssi rows, got ${ssiRows}`);
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  assert.equal(errors.length, 0, `Playwright page errors: ${errors.join("; ")}`);

  const leakOut = execFileSync("python3", [AUDIT_SCRIPT], { cwd: REPO, encoding: "utf8" });
  assert.ok(leakOut.includes("PASS_ZERO_LEAK"), `Zero-leak audit failed: ${leakOut}`);

  const gitStatus = execFileSync("git", ["status", "--short"], { cwd: REPO, encoding: "utf8" }).trim();
  assert.equal(gitStatus, "", `git status not clean:\n${gitStatus}`);

  const imacRaw = execFileSync(
    "ssh",
    ["-o", "BatchMode=yes", "imac", "curl -sf http://127.0.0.1:8080/api/watch/status"],
    { encoding: "utf8" },
  );
  const imac = JSON.parse(imacRaw);
  const imacStatus = imac?.status?.state || imac?.latest?.status || imac?.status;
  assert.equal(imacStatus, "green", `iMac observer status not green: ${imacStatus}`);

  console.log(
    JSON.stringify(
      {
        gate: "PASS_ALCHEMY_SSI_GATE",
        alchemy: {
          sundog: `${al.summary.sundogPassed}/${al.total}`,
          raw: `${al.summary.rawPassed}/${al.total}`,
          allDestroyed: al.summary.allDestroyed,
        },
        ssi: {
          sundog: `${ssi.summary.sundogSensitive}/${ssi.total} (${Math.round(ssi.summary.sundogSSI * 100)}%)`,
          raw: `${ssi.summary.rawSensitive}/${ssi.total} (${Math.round(ssi.summary.rawSSI * 100)}%)`,
          wins: `${ssi.summary.sundogWins}-${ssi.summary.rawWins}`,
        },
        playwright: "1280x900 + 390x844 · 0px overflow · 0 errors",
        zeroLeak: "PASS_ZERO_LEAK",
        imac: imacStatus,
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error("GATE_FAIL:", e?.stack || String(e));
  process.exit(1);
});
