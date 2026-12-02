import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WANT_VERSION = "0.94";
const WANT_RECEIPTS = 54;
const SOTAS = ["claude-opus-5-5", "gemini-4-argon", "gemini-4-neon", "gpt-6.1-sol"];
const SOTA_LABELS = ["Claude Opus 5.5", "Gemini 4 Argon", "Gemini 4 Neon", "GPT 6.1 Sol"];

function run(cmd, args, cwd = ROOT) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function main() {
  const portable = process.env.SUNDOG_PORTABLE === "1";

  const auditScript = path.resolve(ROOT, "../cf4b/.local/feedback_private/audit_zero_leak.py");
  if (!portable) assert.ok(fs.existsSync(auditScript), `missing required zero-leak audit script: ${auditScript}`);
  if (fs.existsSync(auditScript)) {
    const out = run("python3", [auditScript]);
    assert.ok(out.includes("PASS_ZERO_LEAK"), `zero-leak audit failed: ${out}`);
    console.log("OK  zero_leak_audit (PASS_ZERO_LEAK)");
  }

  run("npm", ["test"]);
  console.log("OK  npm test (all test suites including fail-closed ResidualAdapter)");

  const demoOut = run("node", ["bin/sundog.mjs", "demo", "--json"]);
  const demoJson = JSON.parse(demoOut);
  assert.equal(demoJson.ok, true);
  assert.equal(demoJson.act1.poisonedRejected, true);
  assert.equal(demoJson.act2.afterEquivalent, true);
  assert.equal(demoJson.act3.goodPatchGrounded, true);
  console.log(`OK  sundog demo --json (all 4 acts passed in ${demoJson.elapsedMs} ms)`);

  const wb = run("node", ["warden/bench.mjs", "--check"]);
  assert.ok(wb.includes("OK warden --check"), wb);
  console.log("OK  warden/bench.mjs --check");

  const vr = run("python3", ["bench/verify_receipts.py"]);
  assert.ok(vr.includes(`VERIFIED ${WANT_RECEIPTS}/${WANT_RECEIPTS} ZERO-MOCK RECEIPTS`), vr);
  console.log(`OK  verify_receipts.py (${WANT_RECEIPTS}/${WANT_RECEIPTS})`);

  const bench = JSON.parse(fs.readFileSync(path.join(ROOT, "site/public/benchmarks.json"), "utf8"));
  assert.equal(bench.meta?.version, WANT_VERSION);
  assert.equal(bench.meta?.verified_receipts, WANT_RECEIPTS);
  for (const id of SOTAS) {
    assert.ok(bench.cf_cli.rows.some((r) => r.id === id), `missing ${id} in cf_cli.rows`);
    assert.ok(bench.blind_cfb.rows.some((r) => r.id === id), `missing ${id} in blind_cfb.rows`);
    assert.ok(Boolean(bench.blind_cfb.matrix[id]), `missing ${id} in blind_cfb.matrix`);
    assert.ok(bench.workers_micro.some((r) => r.id === id), `missing ${id} in workers_micro`);
    assert.ok(bench.workers_micro.some((r) => r.id === id && typeof r.forge === "number"), `missing forge for ${id}`);
  }
  console.log("OK  benchmarks.json (all 4 SOTAs across all 4 suites + matrix)");

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.version, `${WANT_VERSION}.0`);
  assert.equal(pkg.exports["./edge/residual-adapter"], "./edge/residual-adapter.mjs");

  const surfaceFiles = [
    "README.md",
    "site/public/llms.txt",
    "site/public/snippets.json",
    "site/src/ShowcaseApp.ts",
  ];
  const forbidden = [
    "40/40",
    "40 receipts",
    "53/53",
    "53 receipts",
    "Sundog 0.92 ·",
    "Sundog 0.93 ·",
    "Use Sundog 0.92",
    "Use Sundog 0.93",
    "Beat the frontier clouds",
    "Frontier Cloud · 97%",
  ];
  for (const rel of surfaceFiles) {
    const txt = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const bad of forbidden) {
      assert.ok(!txt.includes(bad), `stale surface string "${bad}" found in ${rel}`);
    }
  }
  console.log("OK  surface consistency (0 stale 0.92 / 40/40 / 97% strings)");

  const pitchPath = path.resolve(ROOT, "../loop-lab/pitch-workers-ai-dsv41-loop.md");
  if (!portable) assert.ok(fs.existsSync(pitchPath), `missing loop-lab pitch: ${pitchPath}`);
  if (fs.existsSync(pitchPath)) {
    const pitch = fs.readFileSync(pitchPath, "utf8");
    assert.ok(pitch.includes("residual_adapter_ablation.json"), "loop-lab pitch missing honest ablation ref");
    assert.ok(!pitch.includes("`531`-byte (`3.12%`) zero-init `WorkspaceEntry`"), "loop-lab pitch still has confounded claim");
    console.log("OK  loop-lab pitch Section 4 corrected");
  }

  const gwHealth = await fetch("https://sundog-gw.customer0.dev/health");
  assert.equal(gwHealth.status, 200);
  const gwJson = await gwHealth.json();
  assert.equal(gwJson.version, `${WANT_VERSION}.0`);
  console.log(`OK  live https://sundog-gw.customer0.dev/health (v${gwJson.version})`);

  const liveRes = await fetch(`https://sundog.customer0.dev/benchmarks.json?v=${Date.now()}`);
  assert.equal(liveRes.status, 200);
  const liveBench = await liveRes.json();
  assert.equal(liveBench.meta?.version, WANT_VERSION);
  assert.equal(liveBench.meta?.verified_receipts, WANT_RECEIPTS);
  console.log(`OK  live https://sundog.customer0.dev/benchmarks.json (${WANT_VERSION}, ${WANT_RECEIPTS} receipts)`);

  const pwPath = path.resolve(ROOT, "../wt-spike/node_modules/playwright/index.mjs");
  if (!portable) assert.ok(fs.existsSync(pwPath), `missing Playwright runtime: ${pwPath}`);
  if (fs.existsSync(pwPath)) {
    const { chromium } = await import(pwPath);
    const browser = await chromium.launch();
    try {
      const tabs = ["Live cf CLI (12)", "Blind cf-build-bench (18)", "Workers Micro (80)", "Forge MCP (100)"];
      for (const vp of [
        { w: 1280, h: 900, mobile: false },
        { w: 390, h: 844, mobile: true },
      ]) {
        const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h } });
        const page = await ctx.newPage();
        const errs = [];
        page.on("pageerror", (e) => errs.push(e.message));

        await page.goto(`https://sundog.customer0.dev/?v=${Date.now()}`, { waitUntil: "networkidle" });
        await page.waitForTimeout(300);
        const homeOverflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        assert.equal(homeOverflow, 0, `home ${vp.w}x${vp.h} overflow=${homeOverflow}`);
        const homeH1 = await page.locator("h1").first().innerText();
        assert.ok(homeH1.includes("Match frontier clouds for free."), `home ${vp.w}x${vp.h} unexpected H1: ${homeH1}`);
        assert.ok((await page.locator("svg").count()) >= 1, `home ${vp.w}x${vp.h} missing interactive blueprint SVG`);
        await page.locator('[data-testid="demo-run-all"]').click();
        await page.locator('[data-testid="demo-all-passed"]').waitFor({ timeout: 5000 });
        const demoBanner = await page.locator('[data-testid="demo-all-passed"]').innerText();
        assert.ok(demoBanner.includes("4/4 ACTS VERIFIED LIVE"), `home ${vp.w}x${vp.h} unexpected demo banner: ${demoBanner}`);
        const postDemoOverflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        assert.equal(postDemoOverflow, 0, `home post-demo ${vp.w}x${vp.h} overflow=${postDemoOverflow}`);

        await page.goto(`https://sundog.customer0.dev/lab?v=${Date.now()}`, { waitUntil: "networkidle" });
        await page.waitForTimeout(350);
        const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
        assert.equal(overflow, 0, `lab ${vp.w}x${vp.h} overflow=${overflow}`);
        assert.equal(errs.length, 0, `${vp.w}x${vp.h} page errors: ${errs.join("; ")}`);
        for (const tab of tabs) {
          await page.locator("#benchmarks").getByRole("button", { name: tab }).click();
          await page.waitForTimeout(120);
          const txt = await page.locator("#benchmarks").innerText();
          for (const s of SOTA_LABELS) {
            assert.ok(txt.includes(s), `${vp.w}x${vp.h} missing ${s} on ${tab}`);
          }
          if (tab === "Blind cf-build-bench (18)" || tab === "Forge MCP (100)") {
            const plotImgs = page.locator('#benchmarks img[src^="data:image/svg+xml"]');
            const imgSrc = await (vp.mobile ? plotImgs.nth(1) : plotImgs.first()).getAttribute("src");
            const decodedSvg = decodeURIComponent(imgSrc || "");
            if (vp.mobile) {
              assert.ok(decodedSvg.includes("Frontier"), `mobile ${vp.w}x${vp.h} WinnerPlot SVG missing Frontier on ${tab}`);
              assert.ok(txt.includes("Frontier Cloud · 100%"), `mobile ${vp.w}x${vp.h} WinnerPlot legend missing Frontier Cloud · 100% on ${tab}`);
            } else {
              assert.ok(decodedSvg.includes("Frontier Cloud · 100%"), `desktop ${vp.w}x${vp.h} WinnerPlot SVG missing Frontier Cloud · 100% on ${tab}`);
            }
          }
        }
        await page.locator("#matrix").getByRole("button", { name: "Blind cf-build-bench (18)" }).click();
        await page.waitForTimeout(120);
        const matTxt = await page.locator("#matrix").innerText();
        for (const s of SOTA_LABELS) {
          assert.ok(matTxt.includes(s), `${vp.w}x${vp.h} matrix missing ${s}`);
        }
        await ctx.close();
      }
      console.log("OK  live Playwright / and /lab @ 1280x900 & 390x844 (0px overflow, hero H1, desktop+mobile WinnerPlot Frontier 100%, all 4 SOTAs)");
    } finally {
      await browser.close();
    }
  }

  const dirty = run("git", ["status", "--short"]).trim();
  assert.equal(dirty, "", `dirty git status:\n${dirty}`);
  const headSha = run("git", ["rev-parse", "--short", "HEAD"]).trim();
  console.log(`OK  clean git status @ ${headSha}`);

  if (process.env.SUNDOG_SKIP_WATCH !== "1") {
    try {
      const watchJson = run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=4", "imac", "curl -sS http://127.0.0.1:8080/api/watch/status"]);
      const st = JSON.parse(watchJson).status;
      assert.equal(st.state, "green", `imac /watch state=${st.state}`);
      assert.equal(st.passed, st.total, `imac /watch ${st.passed}/${st.total}`);
      assert.equal(st.commit?.sha, headSha, `imac /watch sha=${st.commit?.sha} !== HEAD=${headSha}`);
      console.log(`OK  imac /watch green (${st.passed}/${st.total}) on ${headSha}`);
    } catch (e) {
      throw new Error(`imac /watch check failed: ${e.message}`);
    }
  }

  console.log("RELEASE_GATE_PASS");
}

main().catch((err) => {
  console.error("RELEASE_GATE_FAIL:", err.message || err);
  process.exit(1);
});
