import assert from "node:assert/strict";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const LOCAL = "http://127.0.0.1:4491";
const PROD = "https://sundog.customer0.dev";
const PW = path.resolve(REPO, "../wt-spike/node_modules/playwright/index.mjs");
const AUDIT = path.resolve(REPO, "../cf4b/.local/feedback_private/audit_zero_leak.py");

async function testChatJudgeSse(baseUrl) {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      origin: baseUrl,
    },
    body: JSON.stringify({
      message: "Using the real `cf` CLI, create a KV namespace named `cfbench-judge-test`.",
      history: [],
      stream: true,
    }),
    signal: AbortSignal.timeout(45000),
  });
  assert.equal(res.status, 200, `${baseUrl}/api/chat must return 200`);
  const txt = await res.text();
  assert.ok(txt.includes("event: judge"), `${baseUrl}/api/chat SSE must emit event: judge`);
  const lines = txt.split("\n");
  let judgePayload = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === "event: judge" && lines[i + 1]?.startsWith("data:")) {
      judgePayload = JSON.parse(lines[i + 1].slice(5).trim());
      break;
    }
  }
  assert.ok(judgePayload, "missing parsed judge payload");
  assert.ok(["sundog", "raw", "tie"].includes(judgePayload.winner), `invalid judge winner: ${judgePayload.winner}`);
  assert.ok(typeof judgePayload.rationale === "string" && judgePayload.rationale.length > 10, "missing judge rationale");
  return judgePayload;
}

async function testPagesInPlaywright(baseUrl) {
  const { chromium } = await import(PW);
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const routes = ["/", "/lab", "/lab/warden", "/lab/routing", "/lab/benchmarks", "/lab/field", "/lab/run"];
  try {
    for (const vp of [
      { w: 1280, h: 900 },
      { w: 390, h: 844 },
    ]) {
      const page = await browser.newPage({ viewport: { width: vp.w, height: vp.h } });
      page.on("pageerror", (e) => errors.push(`${baseUrl} (${vp.w}): ${e.message}`));
      for (const r of routes) {
        await page.goto(`${baseUrl}${r}`, { waitUntil: "networkidle", timeout: 30000 });
        if (r === "/") {
          await page.waitForSelector('[data-testid="home-mental-snapshot"]', { timeout: 10000 });
        } else {
          await page.waitForSelector('[data-testid="lab-subnav"]', { timeout: 10000 });
        }
        const ov = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(ov <= 0, `${baseUrl}${r} (${vp.w}px) horizontal overflow ${ov}px`);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
  assert.equal(errors.length, 0, `Playwright errors: ${errors.join("; ")}`);
}

const localJudge = await testChatJudgeSse(LOCAL);
const prodJudge = await testChatJudgeSse(PROD);
await testPagesInPlaywright(LOCAL);
await testPagesInPlaywright(PROD);

const leak = execFileSync("python3", [AUDIT], { cwd: REPO, encoding: "utf8" });
assert.ok(leak.includes("PASS_ZERO_LEAK"), `zero-leak failed: ${leak.slice(0, 200)}`);

const status = execFileSync("git", ["status", "--short"], { cwd: REPO, encoding: "utf8" }).trim();
assert.equal(status, "", `git status not clean:\n${status}`);

const watch = JSON.parse(
  execFileSync("ssh", ["-o", "BatchMode=yes", "imac", "curl -sf http://127.0.0.1:8080/api/watch/status"], {
    encoding: "utf8",
  }),
);
assert.equal(watch?.status?.state, "green", `imac watch not green: ${watch?.status?.state}`);

console.log(
  JSON.stringify(
    {
      gate: "PASS_UX_SUBPAGES_JUDGE_GATE",
      localPort: LOCAL,
      localJudge: { winner: localJudge.winner, rationale: localJudge.rationale },
      prodJudge: { winner: prodJudge.winner, rationale: prodJudge.rationale },
      routesVerified: ["/", "/lab", "/lab/warden", "/lab/routing", "/lab/benchmarks", "/lab/field", "/lab/run"],
      viewports: "1280x900 + 390x844 · 0px overflow",
      zeroLeak: "PASS_ZERO_LEAK",
      imac: "green",
    },
    null,
    2,
  ),
);
