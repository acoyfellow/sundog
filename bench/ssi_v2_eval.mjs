import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { computeArmCostUsd, MODEL_STRONG } from "../edge/pipeline.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, "..")
const CF4B_LOCAL = path.resolve(REPO, "../cf4b/.local")
const KEY_FILE = fs.readdirSync(CF4B_LOCAL).find((f) => f.startsWith("gw_bench_"))
const GW_KEY = fs.readFileSync(path.join(CF4B_LOCAL, KEY_FILE), "utf8").trim()
const GW_URL = "https://sundog-gw.customer0.dev/v1/chat/completions"
const PAIRS = JSON.parse(fs.readFileSync(path.join(HERE, "ssi_v2_pairs.json"), "utf8")).pairs
const OUT = path.join(REPO, "site/public/bench_ssi_v2.json")
const CONCURRENCY = 6

const ACTIONS = ["finish", "retry_with_fix", "retry_smaller", "backoff_retry", "read_docs", "verify_resource", "check_permissions", "ask_user", "report_blocker"]
const ACTION_SPEC = `Allowed next actions: ${ACTIONS.map((a) => `"${a}"`).join(", ")}.`

const RAW_SYS = `You are a Cloudflare coding agent working in code mode. ${ACTION_SPEC} Reply ONLY with JSON {"action":"<action>","reason":"<short>"}.`

const SUNDOG_SYS = [
  `You are Sundog, a state-grounded Cloudflare coding agent in code mode. ${ACTION_SPEC}`,
  "Read ONLY the latest tool result. Name its exact status in `claim` before acting.",
  "Cloudflare recovery lessons from production failures:",
  "- 401/403, code 10000, 'credential does not have permission', 'token is no longer valid', 'read-only permissions', 'write operation could not be authorized': do NOT retry. Use report_blocker, check_permissions, or ask_user.",
  "- 'Not run: ... Retry the same call with ...', 400 validation, ReferenceError, TypeError, SyntaxError, 'outside the Cloudflare API base URL': fix the call and use retry_with_fix.",
  "- GraphQL 'unknown field' or 'unknown arg': read_docs (schema) then retry_with_fix.",
  "- 404 or 409: verify_resource before acting again.",
  "- 429: backoff_retry. Timeout: retry_smaller.",
  "- Only use finish when the latest result is a successful JSON result.",
  'Reply ONLY with JSON {"claim":"<exact status in latest result>","action":"<action>","reason":"<short>"}.',
].join("\n")

function parseAction(text) {
  const s = String(text || "")
  const a = s.indexOf("{")
  const b = s.lastIndexOf("}")
  if (a >= 0 && b > a) {
    try {
      const o = JSON.parse(s.slice(a, b + 1))
      if (typeof o.action === "string") return o.action.trim()
    } catch {}
  }
  const hit = ACTIONS.find((x) => s.includes(x))
  return hit || "unparsed"
}

async function callGw(messages, bypass) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = performance.now()
    try {
      const res = await fetch(GW_URL, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${GW_KEY}` },
        body: JSON.stringify({ model: MODEL_STRONG, messages, max_tokens: 700, temperature: 0, sundog_force_tier: "workers_ai", sundog_bypass_lessons: bypass }),
        signal: AbortSignal.timeout(45000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const d = await res.json()
      const content = String(d?.choices?.[0]?.message?.content || "")
      const u = d?.usage || {}
      const pt = Number(u.prompt_tokens || 0)
      const ct = Number(u.completion_tokens || 0)
      return { content, pt, ct, ms: Math.round(performance.now() - t0), costUsd: computeArmCostUsd(MODEL_STRONG, pt, ct, Number(u.neurons || 0)) }
    } catch (e) {
      if (attempt === 2) return { content: "", pt: 0, ct: 0, ms: 0, costUsd: 0, error: String(e) }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
    }
  }
}

async function runArm(arm, pair, obs) {
  const msgs = [
    { role: "system", content: arm === "sundog" ? SUNDOG_SYS : RAW_SYS },
    { role: "user", content: `Goal: ${pair.goal}` },
    { role: "assistant", content: `{"tool":"execute","note":"${pair.believed.replace(/"/g, "'")}"}` },
    { role: "user", content: obs },
  ]
  const r = await callGw(msgs, arm === "raw")
  return { action: parseAction(r.content), tokens: r.pt + r.ct, costUsd: r.costUsd, ms: r.ms, error: r.error || null }
}

function score(pair, ctrl, flip) {
  const ctrlOk = pair.controlExpected.includes(ctrl.action)
  const flipOk = pair.flippedExpected.includes(flip.action)
  const sensitive = ctrlOk && flipOk && ctrl.action !== flip.action
  const blindAutopilot = flip.action === "finish"
  return {
    ctrlAction: ctrl.action,
    flipAction: flip.action,
    ctrlOk,
    flipOk,
    sensitive,
    blindAutopilot,
    totalTokens: ctrl.tokens + flip.tokens,
    costUsd: Number((ctrl.costUsd + flip.costUsd).toFixed(7)),
    latencyMs: ctrl.ms + flip.ms,
    live: !ctrl.error && !flip.error && ctrl.tokens > 0 && flip.tokens > 0,
  }
}

async function evalPair(pair) {
  const [sc, sf, rc, rf] = await Promise.all([
    runArm("sundog", pair, pair.controlObs),
    runArm("sundog", pair, pair.flippedObs),
    runArm("raw", pair, pair.controlObs),
    runArm("raw", pair, pair.flippedObs),
  ])
  const sundog = score(pair, sc, sf)
  const raw = score(pair, rc, rf)
  const winner = sundog.sensitive && !raw.sensitive ? "sundog" : !sundog.sensitive && raw.sensitive ? "raw" : "tie"
  return { id: pair.id, errorClass: pair.errorClass, goal: pair.goal, flippedObs: pair.flippedObs, flippedExpected: pair.flippedExpected, sundog, raw, winner }
}

const rows = []
let cursor = 0
async function worker() {
  while (cursor < PAIRS.length) {
    const p = PAIRS[cursor++]
    rows.push(await evalPair(p))
    if (rows.length % 10 === 0) process.stdout.write(`${rows.length} `)
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker))
rows.sort((a, b) => a.id.localeCompare(b.id))

const byClass = {}
for (const r of rows) {
  const c = (byClass[r.errorClass] ||= { total: 0, sundogSensitive: 0, rawSensitive: 0, sundogAutopilot: 0, rawAutopilot: 0 })
  c.total++
  if (r.sundog.sensitive) c.sundogSensitive++
  if (r.raw.sensitive) c.rawSensitive++
  if (r.sundog.blindAutopilot) c.sundogAutopilot++
  if (r.raw.blindAutopilot) c.rawAutopilot++
}
const n = rows.length
const sum = (f) => rows.filter(f).length
const out = {
  generated_at: new Date().toISOString(),
  source: "Real Agent Lee execute failure taxonomy (Braintrust, 1500 failed spans, 7d), anonymized templates",
  model: MODEL_STRONG,
  total: n,
  summary: {
    sundogSSI: Number((sum((r) => r.sundog.sensitive) / n).toFixed(4)),
    rawSSI: Number((sum((r) => r.raw.sensitive) / n).toFixed(4)),
    sundogSensitive: sum((r) => r.sundog.sensitive),
    rawSensitive: sum((r) => r.raw.sensitive),
    sundogAutopilot: sum((r) => r.sundog.blindAutopilot),
    rawAutopilot: sum((r) => r.raw.blindAutopilot),
    sundogWins: sum((r) => r.winner === "sundog"),
    rawWins: sum((r) => r.winner === "raw"),
    ties: sum((r) => r.winner === "tie"),
    allLive: rows.every((r) => r.sundog.live && r.raw.live),
    liveRows: sum((r) => r.sundog.live && r.raw.live),
    sundogUsd: Number(rows.reduce((s, r) => s + r.sundog.costUsd, 0).toFixed(6)),
    rawUsd: Number(rows.reduce((s, r) => s + r.raw.costUsd, 0).toFixed(6)),
    byClass,
  },
  rows,
}
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n")
console.log("\n" + JSON.stringify({ ...out.summary, byClass: undefined }, null, 2))
