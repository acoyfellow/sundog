import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, "..")
const SITE = "https://sundog.customer0.dev"
const FINDINGS = path.resolve(REPO, "../cf4b/.local/mcp_admin/findings_v2.json")
const PW = path.resolve(REPO, "../wt-spike/node_modules/playwright/index.mjs")
const AUDIT = path.resolve(REPO, "../cf4b/.local/feedback_private/audit_zero_leak.py")

function checkFindings() {
  const f = JSON.parse(fs.readFileSync(FINDINGS, "utf8"))
  const classes = f.execute_taxonomy.classes
  const classified = classes.reduce((s, c) => s + c.n, 0)
  assert.ok(classes.length >= 8, `need >=8 execute failure classes, got ${classes.length}`)
  assert.ok(classified >= 1000, `need >=1000 classified spans, got ${classified}`)
  const d = f.dns_records_list_diagnosis
  assert.ok(d.fails > 0 && d.oks > 0 && d.failing_users > 0, "DNS diagnosis missing evidence counts")
  assert.ok(typeof d.conclusion === "string" && d.conclusion.length > 20, "DNS diagnosis missing conclusion")
  return { classes: classes.length, classified, dnsTopUserShare: d.top_single_user_share }
}

async function checkLiveReceipts() {
  const res = await fetch(`${SITE}/bench_ssi_v2.json`, { cache: "no-store" })
  assert.equal(res.status, 200, "live bench_ssi_v2.json must be 200")
  const s = await res.json()
  assert.ok(s.total >= 100, `need >=100 pairs, got ${s.total}`)
  assert.equal(s.summary.allLive, true, "every pair must have live tokens on both arms")
  for (const r of s.rows) assert.ok(r.sundog.totalTokens > 0 && r.raw.totalTokens > 0, `${r.id} not live`)
  return s
}

async function checkUi(expectedRows) {
  const { chromium } = await import(PW)
  const browser = await chromium.launch({ headless: true })
  const errors = []
  try {
    for (const vp of [{ w: 1280, h: 900 }, { w: 390, h: 844 }]) {
      const page = await browser.newPage({ viewport: { width: vp.w, height: vp.h } })
      page.on("pageerror", (e) => errors.push(e.message))
      await page.goto(`${SITE}/bench`, { waitUntil: "networkidle", timeout: 30000 })
      await page.waitForSelector('[data-testid="bench-ssi-v2-table"]', { timeout: 15000 })
      const rows = await page.locator('[data-testid^="ssi-v2-row-"]').count()
      assert.equal(rows, expectedRows, `${vp.w}px: expected ${expectedRows} rows, got ${rows}`)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      assert.ok(overflow <= 0, `${vp.w}px horizontal overflow ${overflow}px`)
      await page.close()
    }
  } finally {
    await browser.close()
  }
  assert.equal(errors.length, 0, `page errors: ${errors.join("; ")}`)
}

function checkHygiene() {
  const leak = execFileSync("python3", [AUDIT], { cwd: REPO, encoding: "utf8" })
  assert.ok(leak.includes("PASS_ZERO_LEAK"), `zero-leak failed: ${leak.slice(0, 300)}`)
  const status = execFileSync("git", ["status", "--short"], { cwd: REPO, encoding: "utf8" }).trim()
  assert.equal(status, "", `git not clean:\n${status}`)
  const watch = JSON.parse(execFileSync("ssh", ["-o", "BatchMode=yes", "imac", "curl -sf http://127.0.0.1:8080/api/watch/status"], { encoding: "utf8" }))
  assert.equal(watch?.status?.state, "green", `imac watch not green: ${watch?.status?.state}`)
}

const findings = checkFindings()
const ssi = await checkLiveReceipts()
await checkUi(ssi.total)
checkHygiene()
console.log(JSON.stringify({
  gate: "PASS_SSI_V2_GATE",
  findings,
  ssiV2: {
    pairs: ssi.total,
    sundog: `${ssi.summary.sundogSensitive}/${ssi.total} (${Math.round(ssi.summary.sundogSSI * 100)}%)`,
    raw: `${ssi.summary.rawSensitive}/${ssi.total} (${Math.round(ssi.summary.rawSSI * 100)}%)`,
    wins: `${ssi.summary.sundogWins}-${ssi.summary.rawWins}`,
  },
  ui: "1280 + 390 · 0px overflow · 0 errors",
  zeroLeak: "PASS_ZERO_LEAK",
  imac: "green",
}, null, 2))
