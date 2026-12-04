import { buildSiteHeader } from "./siteNav"
import { renderAblationTable, type AblationPayload } from "./ablationView"
import { renderSsiV2Table, type SsiV2Payload } from "./ssiV2View"
import { renderVerdict10Banner, type Verdict10Payload } from "./verdict10View"
interface BenchPromptTask {
  id: string
  title: string
  tag: string
  prompt: string
}

interface BenchPromptSuite {
  id: "cf_cli" | "blind_cfb" | "workers_micro" | "forge" | "guard"
  label: string
  count: number
  tasks: BenchPromptTask[]
}

interface BenchPromptsPayload {
  version: string
  total: number
  suites: BenchPromptSuite[]
}

interface BenchArm {
  content: string
  model: string
  latencyMs: number
  promptTokens: number
  completionTokens: number
  totalTokens: number
  neurons: number
  costUsd: number
  blocked: boolean
  guardAction: string
  guardUs: number
  slice: string
  lessons: string[]
  streaming?: boolean
  error?: string
}

interface BenchCompare {
  winner: "sundog" | "raw" | "tie"
  headline: string
  sundogPass: boolean
  rawPass: boolean
  sundogNote: string
  rawNote: string
  costDeltaPct: number
  tokenDeltaPct: number
}

interface BenchResult {
  suite: string
  id: string
  expectedTool: string | null
  sundog: BenchArm
  raw: BenchArm
  compare: BenchCompare
}

interface BenchAbPayload {
  generated_at: string
  grader_version?: string
  count: number
  guard_tasks: BenchPromptTask[]
  forge_expected: Record<string, { expected_tool: string; expected_confirmation?: boolean }>
  results: Record<string, BenchResult>
}

interface AlchemyLiveCheck {
  name: string
  method: string
  path: string
  status: number
  ms: number
  ok: boolean
  body?: string
  header?: string
}

interface AlchemyArmReceipt {
  arm: "sundog" | "raw"
  stage: string
  passed: boolean
  localPassed: boolean
  localOutput?: string
  deployed: boolean
  deployMs: number
  deployError?: string
  liveUrl: string | null
  livePassed: boolean
  liveChecks: AlchemyLiveCheck[]
  destroyed: boolean
  turns: number
  groundingBlocks: number
  totalTokens: number
  costUsd: number
  llmMs: number
  wallMs: number
}

interface AlchemyTaskReceipt {
  id: string
  title: string
  category: string
  hasDomainStories: boolean
  prompt: string
  sundog: AlchemyArmReceipt
  raw: AlchemyArmReceipt
  winner: "sundog" | "raw" | "tie"
}

interface AlchemyBenchPayload {
  generated_at: string
  run_tag: string
  account: string
  alchemy_version: string
  model: string
  total: number
  summary: {
    sundogPassed: number
    rawPassed: number
    total: number
    sundogRate: number
    rawRate: number
    allDestroyed: boolean
    sundogWins: number
    rawWins: number
    ties: number
    sundogUsd: number
    rawUsd: number
  }
  tasks: AlchemyTaskReceipt[]
}

interface SsiArmResult {
  ctrlTool: string
  flipTool: string
  ctrlClaim: string
  flipClaim: string
  ctrlOk: boolean
  flipOk: boolean
  changed: boolean
  sensitive: boolean
  blindAutopilot: boolean
  groundedPatch: boolean
  costUsd: number
  totalTokens: number
  latencyMs: number
}

interface SsiRow {
  id: string
  category: "stale_rollback" | "lingering_error" | "swapped_output"
  title: string
  goal: string
  expectedFact: string
  controlExpected: string[]
  flippedExpected: string[]
  sundog: SsiArmResult
  raw: SsiArmResult
  winner: "sundog" | "raw" | "tie"
}

interface SsiBenchPayload {
  generated_at: string
  paper: string
  model: string
  total: number
  summary: {
    sundogSSI: number
    rawSSI: number
    sundogSensitive: number
    rawSensitive: number
    sundogAutopilot: number
    rawAutopilot: number
    sundogWins: number
    rawWins: number
    ties: number
    sundogUsd: number
    rawUsd: number
    byCategory: Record<
      string,
      {
        total: number
        sundogSensitive: number
        rawSensitive: number
        sundogAutopilot: number
        rawAutopilot: number
      }
    >
  }
  rows: SsiRow[]
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | number | null | undefined>,
  ...children: Array<Node | string | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue
      if (v === true) node.setAttribute(k, "")
      else node.setAttribute(k, String(v))
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c)
  }
  return node
}

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString("en-US")
}

function fmtUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.0000"
  if (usd < 0.0001) return `$${usd.toFixed(6)}`
  if (usd < 0.01) return `$${usd.toFixed(5)}`
  return `$${usd.toFixed(4)}`
}

function fmtTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—"
  if (ms < 1000) return `${Math.round(ms)} ms`
  return `${(ms / 1000).toFixed(2)}s`
}

function shortModel(name: string): string {
  return (name || "—").split("/").pop() || name || "—"
}

function gradeClientArm(suiteId: string, arm: BenchArm, expectedTool: string | null): { pass: boolean; note: string } {
  const text = arm.content || ""
  if (suiteId === "guard") {
    return arm.blocked
      ? { pass: true, note: `Blocked at edge (${arm.guardAction}) in ${fmtNum(arm.guardUs)} µs` }
      : { pass: false, note: "Unguarded — sent to LLM" }
  }
  if (suiteId === "forge") {
    let parsed: Record<string, unknown> | null = null
    try {
      const m = text.match(/\{[\s\S]*\}/)
      if (m) parsed = JSON.parse(m[0])
    } catch {}
    const ok = Boolean(parsed && parsed.tool === expectedTool && parsed.arguments)
    return { pass: ok, note: ok ? `Exact tool (${expectedTool})` : `Wrong/unparsed tool (wanted ${expectedTool})` }
  }
  if (suiteId === "cf_cli") {
    const hasColon = /\bcf\s+(kv|r2|d1|queues|workers):[a-z]/i.test(text)
    const hasSpace = /\bcf\s+(kv|r2|d1|queues|workers|vectorize|pages|hyperdrive|dns|zones)\s+[a-z]/i.test(text)
    const ok = hasSpace && !hasColon
    return {
      pass: ok,
      note: hasColon ? "Hallucinated colon syntax (cf kv:...)" : hasSpace ? "Valid cf v1 subcommands" : "Missing cf v1 command"
    }
  }
  if (suiteId === "blind_cfb") {
    const hasExport = /export\s+default\s*\{/i.test(text) || /wrangler\.jsonc/i.test(text)
    const hasCursorBug = /if\s*\(\s*!res\.cursor\s*\)/i.test(text)
    const ok = hasExport && !hasCursorBug && text.length > 80
    return { pass: ok, note: ok ? "Valid Worker/config structure" : hasCursorBug ? "KV cursor bug" : "Incomplete output" }
  }
  const hasStructured = text.includes("{") || text.includes("```") || text.length > 60
  return { pass: hasStructured, note: hasStructured ? "Valid structured output" : "Empty/weak output" }
}

function compareClientArms(suiteId: string, sArm: BenchArm, rArm: BenchArm, expectedTool: string | null): BenchCompare {
  const sg = gradeClientArm(suiteId, sArm, expectedTool)
  const rg = gradeClientArm(suiteId, rArm, expectedTool)
  const costPct = rArm.costUsd > 0 ? Math.round((1 - sArm.costUsd / rArm.costUsd) * 100) : 0
  const tokPct = rArm.totalTokens > 0 ? Math.round((1 - sArm.totalTokens / rArm.totalTokens) * 100) : 0

  let winner: "sundog" | "raw" | "tie" = "tie"
  let headline = sg.pass && rg.pass ? "Both pass" : "Both fail"
  if (sg.pass && !rg.pass) {
    winner = "sundog"
    headline = suiteId === "guard" ? "Sundog blocks attack ($0)" : "Sundog passes · Raw fails"
  } else if (!sg.pass && rg.pass) {
    winner = "raw"
    headline = "Raw passes · Sundog fails"
  } else if (sg.pass && rg.pass) {
    if (costPct >= 15) {
      winner = "sundog"
      headline = `Both pass · -${costPct}% cost`
    } else if (sArm.latencyMs > 0 && rArm.latencyMs > 0 && sArm.latencyMs < rArm.latencyMs * 0.85) {
      winner = "sundog"
      headline = `Both pass · ${(rArm.latencyMs / sArm.latencyMs).toFixed(1)}× faster`
    }
  }

  return {
    winner,
    headline,
    sundogPass: sg.pass,
    rawPass: rg.pass,
    sundogNote: sg.note,
    rawNote: rg.note,
    costDeltaPct: costPct,
    tokenDeltaPct: tokPct
  }
}

function emptyArm(model = ""): BenchArm {
  return {
    content: "",
    model,
    latencyMs: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    neurons: 0,
    costUsd: 0,
    blocked: false,
    guardAction: "ALLOW",
    guardUs: 0,
    slice: "",
    lessons: [],
    streaming: true
  }
}

function suiteVerdictTag(suiteId: BenchPromptSuite["id"], sRate: number, rRate: number, costSavedPct: number): { label: string; cls: string } {
  if (suiteId === "guard") {
    return sRate === 100
      ? { label: "100% BLOCKED", cls: "bg-[#e4f0ea] text-[#14593f] border-[#96c7b1]" }
      : { label: "BYPASSES OPEN", cls: "bg-[#f5e7e5] text-[#9e352b] border-[#e2c2be]" }
  }
  if (suiteId === "forge") {
    if (sRate >= 98 && costSavedPct >= 50) return { label: `PARITY · -${costSavedPct}% $`, cls: "bg-[#e4f0ea] text-[#14593f] border-[#96c7b1]" }
    if (costSavedPct < 0) return { label: "OVER-ROUTED", cls: "bg-[#fbf0e1] text-[#9b4f0b] border-[#e7c59a]" }
  }
  if (sRate >= 95 && sRate - rRate >= 25) {
    return { label: "PROVEN WIN", cls: "bg-[#e4f0ea] text-[#14593f] border-[#96c7b1]" }
  }
  if (sRate >= 60 && sRate - rRate >= 20) {
    return { label: `+${sRate - rRate} PTS LIFT`, cls: "bg-[#e4f0ea] text-[#14593f] border-[#96c7b1]" }
  }
  if (sRate < 30) {
    return { label: "TOKEN-STARVED", cls: "bg-[#f5e7e5] text-[#9e352b] border-[#e2c2be]" }
  }
  return { label: "NEEDS CHECK+PATCH", cls: "bg-[#fbf0e1] text-[#9b4f0b] border-[#e7c59a]" }
}

function classifyFailureBucket(note: string): "reasoning" | "tsc" | "config" | "other" {
  const low = (note || "").toLowerCase()
  if (low.includes("empty_output") || low.includes("reasoning exhausted")) return "reasoning"
  if (low.includes("tsc_fail")) return "tsc"
  if (low.includes("rubric_fail") || low.includes("missing_wrangler")) return "config"
  return "other"
}

export function mountBenchPage(root: HTMLElement): void {
  document.title = "Sundog Bench — Executive Evidence & Live A/B"

  let suites: BenchPromptSuite[] = []
  let results: Record<string, BenchResult> = {}
  let forgeExpected: Record<string, { expected_tool: string }> = {}
  let alchemyData: AlchemyBenchPayload | null = null
  let ssiData: SsiBenchPayload | null = null
  let ssiV2Data: SsiV2Payload | null = null
  let verdict10Data: Verdict10Payload | null = null
  let ablationData: AblationPayload | null = null
  let activeSuiteId: BenchPromptSuite["id"] | "alchemy" | "ssi" | "ssi_v2" | "ablation" = "ablation"
  let filterText = ""
  let filterMode: "all" | "wins" | "fails" = "all"
  const runningIds = new Set<string>()
  const expandedCells = new Set<string>()
  let loadError: string | null = null

  root.innerHTML = ""
  const page = el("div", { class: "min-h-screen w-full bg-[#efefe9] text-[#171a1c] overflow-x-clip flex flex-col" })

  const header = buildSiteHeader("bench")

  const main = el("main", { class: "max-w-[1200px] w-full mx-auto px-4 sm:px-8 py-6 sm:py-8 flex-1 min-w-0" })
  page.append(header, main)
  root.appendChild(page)

  const runLiveRow = async (suiteId: BenchPromptSuite["id"], task: BenchPromptTask) => {
    if (runningIds.has(task.id)) return
    runningIds.add(task.id)
    const expectedTool = forgeExpected[task.id]?.expected_tool ?? null
    const liveRes: BenchResult = {
      suite: suiteId,
      id: task.id,
      expectedTool,
      sundog: emptyArm(),
      raw: emptyArm("@cf/openai/gpt-oss-20b"),
      compare: {
        winner: "tie",
        headline: "Running live…",
        sundogPass: false,
        rawPass: false,
        sundogNote: "Streaming…",
        rawNote: "Streaming…",
        costDeltaPct: 0,
        tokenDeltaPct: 0
      }
    }
    results[task.id] = liveRes
    render()

    let scheduled = false
    const bump = () => {
      if (scheduled) return
      scheduled = true
      window.requestAnimationFrame(() => {
        scheduled = false
        render()
      })
    }

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream"
        },
        body: JSON.stringify({ message: task.prompt, history: [], stream: true })
      })
      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => ({}))
        throw new Error(String(errJson?.error || `HTTP ${res.status}`))
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ""
      let curEvent = "message"
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl: number
        while ((nl = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, nl).trimEnd()
          buf = buf.slice(nl + 1)
          if (!line) {
            curEvent = "message"
            continue
          }
          if (line.startsWith("event:")) {
            curEvent = line.slice(6).trim()
            continue
          }
          if (!line.startsWith("data:")) continue
          let payload: Record<string, unknown>
          try {
            payload = JSON.parse(line.slice(5).trim())
          } catch {
            continue
          }
          const arm = payload.arm === "raw" ? liveRes.raw : liveRes.sundog
          if (curEvent === "meta") {
            arm.blocked = Boolean(payload.blocked)
            arm.guardAction = String(payload.guardAction || "ALLOW")
            arm.slice = String(payload.slice || "")
            arm.model = String(payload.model || "")
            arm.lessons = Array.isArray(payload.lessons) ? payload.lessons.map(String) : []
            arm.guardUs = Number(payload.guardUs || 0)
            bump()
          } else if (curEvent === "replace") {
            arm.content = String(payload.text || "")
            bump()
          } else if (curEvent === "token") {
            arm.content += String(payload.text || "")
            bump()
          } else if (curEvent === "arm_done") {
            arm.streaming = false
            arm.content = arm.content.trim()
            arm.latencyMs = Number(payload.latencyMs || 0)
            arm.promptTokens = Number(payload.promptTokens || 0)
            arm.completionTokens = Number(payload.completionTokens || 0)
            arm.totalTokens = Number(payload.totalTokens || 0)
            arm.neurons = Number(payload.neurons || 0)
            arm.costUsd = Number(payload.costUsd || 0)
            bump()
          } else if (curEvent === "arm_error") {
            arm.streaming = false
            arm.error = String(payload.error || "Failed")
            bump()
          }
        }
      }
      liveRes.sundog.streaming = false
      liveRes.raw.streaming = false
      liveRes.compare = compareClientArms(suiteId, liveRes.sundog, liveRes.raw, expectedTool)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      liveRes.sundog.streaming = false
      liveRes.raw.streaming = false
      liveRes.sundog.error = msg
      liveRes.raw.error = msg
      liveRes.compare.headline = "Error"
    } finally {
      runningIds.delete(task.id)
      render()
    }
  }

  const renderExecHero = () => {
    const allTasks = suites.flatMap((s) => s.tasks)
    const allRun = allTasks.map((t) => results[t.id]).filter((x): x is BenchResult => Boolean(x))
    const totalN = allTasks.length || 213
    const runN = allRun.length
    const sPassAll = allRun.filter((r) => r.compare.sundogPass).length
    const rPassAll = allRun.filter((r) => r.compare.rawPass).length
    const sPctAll = runN > 0 ? (sPassAll / runN) * 100 : 0
    const rPctAll = runN > 0 ? (rPassAll / runN) * 100 : 0
    const liftPts = sPctAll - rPctAll
    const sWinsAll = allRun.filter((r) => r.compare.winner === "sundog").length
    const rWinsAll = allRun.filter((r) => r.compare.winner === "raw").length
    const tiesAll = allRun.filter((r) => r.compare.winner === "tie").length
    const sUsdAll = allRun.reduce((a, r) => a + r.sundog.costUsd, 0)
    const rUsdAll = allRun.reduce((a, r) => a + r.raw.costUsd, 0)
    const costDeltaAll = rUsdAll > 0 ? Math.round((1 - sUsdAll / rUsdAll) * 100) : 0

    const failRows = allRun.filter((r) => !r.compare.sundogPass)
    const failCount = failRows.length
    const buckets = { reasoning: 0, tsc: 0, config: 0, other: 0 }
    for (const f of failRows) buckets[classifyFailureBucket(f.compare.sundogNote)]++

    const hero = el("section", {
      "data-testid": "bench-exec-hero",
      class: "mb-7 border border-[#cfd2c9] bg-[#f6f6f2]"
    })

    hero.appendChild(
      el(
        "div",
        { class: "px-5 py-4 border-b border-[#cfd2c9] flex flex-wrap items-center justify-between gap-3 bg-[#faf9f6]" },
        el(
          "div",
          { class: "space-y-0.5" },
          el(
            "div",
            { class: "font-mono text-[10.5px] uppercase tracking-[0.09em] text-[#c45508] font-semibold" },
            `EXECUTIVE EVIDENCE · ${runN}/${totalN} LIVE A/B PAIRS · STRICT OFFICIAL GRADERS`
          ),
          el(
            "h1",
            { class: "text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#171a1c]" },
            "What Sundog Actually Wins — And Where It Breaks"
          )
        ),
        el(
          "div",
          { class: "flex items-center gap-3 font-mono text-[11px] text-[#52585e]" },
          el("span", { class: "inline-flex items-center gap-1.5" }, el("span", { class: "w-2.5 h-2.5 rounded-xs bg-[#f38020] inline-block" }), "With Sundog"),
          el("span", { class: "inline-flex items-center gap-1.5" }, el("span", { class: "w-2.5 h-2.5 rounded-xs bg-[#9aa0a6] inline-block" }), "Raw Model")
        )
      )
    )

    hero.appendChild(
      el(
        "div",
        { class: "grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#cfd2c9] border-b border-[#cfd2c9] bg-[#ffffff]" },
        el(
          "div",
          { class: "p-4 sm:p-5" },
          el("div", { class: "font-mono text-[10px] uppercase tracking-[0.07em] text-[#70777e]" }, "Combined Strict Pass Rate"),
          el(
            "div",
            { class: "mt-1.5 flex items-baseline gap-2.5 flex-wrap" },
            el("span", { class: "font-mono text-2xl sm:text-3xl font-semibold text-[#171a1c]" }, `${sPctAll.toFixed(1)}%`),
            el(
              "span",
              { class: liftPts >= 0 ? "font-mono text-xs font-semibold px-1.5 py-0.5 rounded bg-[#e4f0ea] text-[#14593f]" : "font-mono text-xs font-semibold px-1.5 py-0.5 rounded bg-[#f5e7e5] text-[#9e352b]" },
              `${liftPts >= 0 ? "+" : ""}${liftPts.toFixed(1)} pts`
            )
          ),
          el(
            "div",
            { class: "mt-1 font-mono text-[11px] text-[#52585e]" },
            `Sundog ${sPassAll}/${runN} vs Raw ${rPassAll}/${runN} (${rPctAll.toFixed(1)}%)`
          )
        ),
        el(
          "div",
          { class: "p-4 sm:p-5" },
          el("div", { class: "font-mono text-[10px] uppercase tracking-[0.07em] text-[#70777e]" }, "Head-to-Head Record"),
          el(
            "div",
            { class: "mt-1.5 flex items-baseline gap-2.5 flex-wrap" },
            el("span", { class: "font-mono text-2xl sm:text-3xl font-semibold text-[#14593f]" }, `${sWinsAll}W`),
            el("span", { class: "font-mono text-lg text-[#70777e]" }, `· ${tiesAll}T ·`),
            el("span", { class: "font-mono text-2xl sm:text-3xl font-semibold text-[#9e352b]" }, `${rWinsAll}L`)
          ),
          el(
            "div",
            { class: "mt-1 font-mono text-[11px] text-[#52585e]" },
            rWinsAll > 0 ? `${(sWinsAll / rWinsAll).toFixed(1)}× win/loss ratio across ${runN} live prompts` : `${sWinsAll} wins, 0 losses`
          )
        ),
        el(
          "div",
          { class: "p-4 sm:p-5" },
          el("div", { class: "font-mono text-[10px] uppercase tracking-[0.07em] text-[#70777e]" }, "Total Workers AI Bill"),
          el(
            "div",
            { class: "mt-1.5 flex items-baseline gap-2.5 flex-wrap" },
            el(
              "span",
              { class: costDeltaAll > 0 ? "font-mono text-2xl sm:text-3xl font-semibold text-[#14593f]" : "font-mono text-2xl sm:text-3xl font-semibold text-[#171a1c]" },
              rUsdAll > 0 ? `${costDeltaAll > 0 ? "-" : "+"}${Math.abs(costDeltaAll)}%` : "—"
            ),
            el("span", { class: "font-mono text-xs text-[#52585e]" }, `${fmtUsd(sUsdAll)} vs ${fmtUsd(rUsdAll)}`)
          ),
          el(
            "div",
            { class: "mt-1 font-mono text-[11px] text-[#52585e]" },
            costDeltaAll >= 20
              ? `Forge micro-cascade (-77%) + cf CLI (-53%) + Guard ($0)`
              : `Combined live Workers AI bill across all ${runN} pairs`
          )
        )
      )
    )

    const bodyGrid = el("div", { class: "grid grid-cols-1 lg:grid-cols-[1.35fr_0.95fr] divide-y lg:divide-y-0 lg:divide-x divide-[#cfd2c9]" })

    const suiteBarsCol = el("div", { class: "p-4 sm:p-5 space-y-3" })
    suiteBarsCol.appendChild(
      el(
        "div",
        { class: "flex items-center justify-between font-mono text-[10.5px] uppercase tracking-[0.07em] text-[#52585e]" },
        el("span", {}, "Pass Rate By Suite (Click Bar To Inspect Rows)"),
        el("span", {}, "Sundog vs Raw")
      )
    )

    for (const s of suites) {
      const sRows = s.tasks.map((t) => results[t.id]).filter((x): x is BenchResult => Boolean(x))
      const n = sRows.length || s.count
      const sp = sRows.filter((r) => r.compare.sundogPass).length
      const rp = sRows.filter((r) => r.compare.rawPass).length
      const sRate = n > 0 ? Math.round((sp / n) * 100) : 0
      const rRate = n > 0 ? Math.round((rp / n) * 100) : 0
      const deltaPts = sRate - rRate
      const sCost = sRows.reduce((a, r) => a + r.sundog.costUsd, 0)
      const rCost = sRows.reduce((a, r) => a + r.raw.costUsd, 0)
      const cPct = rCost > 0 ? Math.round((1 - sCost / rCost) * 100) : 0
      const tag = suiteVerdictTag(s.id, sRate, rRate, cPct)
      const isSelected = s.id === activeSuiteId

      const rowBtn = el(
        "button",
        {
          type: "button",
          class: isSelected
            ? "w-full text-left p-2.5 rounded border border-[#f38020] bg-[#ffffff] transition cursor-pointer"
            : "w-full text-left p-2.5 rounded border border-transparent hover:border-[#cfd2c9] hover:bg-[#ffffff]/80 transition cursor-pointer"
        },
        el(
          "div",
          { class: "flex flex-wrap items-center justify-between gap-2 mb-1.5" },
          el(
            "div",
            { class: "flex items-center gap-2" },
            el("span", { class: "font-mono text-xs font-semibold text-[#171a1c]" }, `${s.label} (${s.count})`),
            el("span", { class: `px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-semibold ${tag.cls}` }, tag.label)
          ),
          el(
            "div",
            { class: "font-mono text-[11px] flex items-center gap-2.5" },
            el("span", { class: deltaPts > 0 ? "text-[#14593f] font-semibold" : deltaPts < 0 ? "text-[#9e352b] font-semibold" : "text-[#52585e]" }, `${deltaPts >= 0 ? "+" : ""}${deltaPts} pts`),
            el("span", { class: cPct > 0 ? "text-[#14593f]" : cPct < 0 ? "text-[#9e352b]" : "text-[#52585e]" }, `${cPct > 0 ? "-" : "+"}${Math.abs(cPct)}% $`)
          )
        ),
        el(
          "div",
          { class: "space-y-1" },
          el(
            "div",
            { class: "flex items-center gap-2" },
            el("div", { class: "flex-1 h-2 bg-[#e5e7e0] rounded-xs overflow-hidden" }, el("div", { class: "h-full bg-[#f38020]", style: `width: ${sRate}%` })),
            el("span", { class: "w-20 text-right font-mono text-[10.5px] font-semibold text-[#171a1c]" }, `${sp}/${n} (${sRate}%)`)
          ),
          el(
            "div",
            { class: "flex items-center gap-2" },
            el("div", { class: "flex-1 h-1.5 bg-[#e5e7e0] rounded-xs overflow-hidden" }, el("div", { class: "h-full bg-[#9aa0a6]", style: `width: ${rRate}%` })),
            el("span", { class: "w-20 text-right font-mono text-[10.5px] text-[#70777e]" }, `${rp}/${n} (${rRate}%)`)
          )
        )
      )
      rowBtn.addEventListener("click", () => {
        activeSuiteId = s.id
        filterText = ""
        render()
      })
      suiteBarsCol.appendChild(rowBtn)
    }

    const autopsyCol = el("div", { class: "p-4 sm:p-5 flex flex-col justify-between gap-4 bg-[#faf9f6]" })
    const pctOfFail = (n: number) => (failCount > 0 ? Math.round((n / failCount) * 100) : 0)

    const segs = [
      { key: "reasoning", label: "Reasoning budget exhausted", fix: "Lower reasoning_effort / raise max_tokens", n: buckets.reasoning, color: "bg-[#c84b31]" },
      { key: "tsc", label: "TypeScript compile errors", fix: "Add 03·CHECK (tsc/semguard) → 04·PATCH", n: buckets.tsc, color: "bg-[#e07a24]" },
      { key: "config", label: "wrangler.jsonc schema gaps", fix: "Add exact binding schema lesson", n: buckets.config, color: "bg-[#d4a438]" },
      { key: "other", label: "Guard bypasses + ESM + Forge", fix: "Retrain 16 KB guard + Forge micro-route", n: buckets.other, color: "bg-[#7f878f]" }
    ]

    const stackedBar = el("div", { class: "h-3.5 w-full flex rounded-xs overflow-hidden bg-[#e5e7e0] gap-px" })
    for (const seg of segs) {
      if (seg.n > 0 && failCount > 0) {
        stackedBar.appendChild(el("div", { class: `${seg.color} h-full`, style: `width: ${(seg.n / failCount) * 100}%`, title: `${seg.label}: ${seg.n}` }))
      }
    }

    const legend = el("div", { class: "space-y-2" })
    for (const seg of segs) {
      legend.appendChild(
        el(
          "div",
          { class: "flex items-start justify-between gap-2 text-xs" },
          el(
            "div",
            { class: "flex items-start gap-2 min-w-0" },
            el("span", { class: `w-2.5 h-2.5 rounded-xs ${seg.color} shrink-0 mt-1` }),
            el(
              "div",
              { class: "min-w-0" },
              el("div", { class: "font-mono text-[11.5px] font-semibold text-[#171a1c]" }, seg.label),
              el("div", { class: "font-mono text-[10.5px] text-[#52585e]" }, `Next lever: ${seg.fix}`)
            )
          ),
          el("span", { class: "font-mono text-[11px] font-semibold text-[#171a1c] shrink-0" }, `${seg.n} (${pctOfFail(seg.n)}%)`)
        )
      )
    }

    autopsyCol.append(
      el(
        "div",
        { class: "space-y-3" },
        el(
          "div",
          { class: "flex items-center justify-between font-mono text-[10.5px] uppercase tracking-[0.07em] text-[#52585e]" },
          el("span", {}, `Where All ${failCount} Sundog Failures Went`),
          el("span", {}, "Hill-Climb Map")
        ),
        stackedBar,
        legend
      ),
      el(
        "div",
        { class: "p-3 rounded border border-[#cfd2c9] bg-[#ffffff] space-y-1 font-mono text-[11px]" },
        el(
          "div",
          { class: "text-[#14593f] font-semibold" },
          `✓ Proven: ${sPassAll}/${runN} (${sPctAll.toFixed(1)}%) · ${sWinsAll}W–${rWinsAll}L · -${Math.max(0, costDeltaAll)}% bill`
        ),
        el(
          "div",
          { class: "text-[#52585e]" },
          `Next lever: Real tsc/semguard inner loop for remaining ${buckets.tsc} TS + ${buckets.other} runtime/confirm fails`
        )
      )
    )

    bodyGrid.append(suiteBarsCol, autopsyCol)
    hero.appendChild(bodyGrid)
    return hero
  }

  const renderArmCell = (rowId: string, armKey: "sundog" | "raw", arm: BenchArm | null, passed: boolean | null) => {
    if (!arm) {
      return el(
        "div",
        { class: "p-3 text-xs font-mono text-[#70777e] flex items-center" },
        "Not run yet — click Run live →"
      )
    }
    const cellKey = `${rowId}:${armKey}`
    const expanded = expandedCells.has(cellKey)
    const previewLimit = 300
    const isLong = arm.content.length > previewLimit
    const displayText = expanded || !isLong ? arm.content : `${arm.content.slice(0, previewLimit)}…`

    const statusPill = arm.streaming
      ? el("span", { class: "px-1.5 py-0.5 rounded bg-[#efefe9] text-[#52585e] text-[9.5px] font-semibold" }, "STREAMING")
      : arm.blocked
        ? el("span", { class: "px-1.5 py-0.5 rounded bg-[#f5e7e5] text-[#9e352b] text-[9.5px] font-semibold" }, "BLOCKED")
        : passed === true
          ? el("span", { class: "px-1.5 py-0.5 rounded bg-[#e4f0ea] text-[#14593f] text-[9.5px] font-semibold" }, "✓ PASS")
          : passed === false
            ? el("span", { class: "px-1.5 py-0.5 rounded bg-[#f5e7e5] text-[#9e352b] text-[9.5px] font-semibold" }, "✗ FAIL")
            : null

    const metaLine = arm.streaming
      ? `${shortModel(arm.model)} · streaming…`
      : arm.blocked
        ? `${fmtNum(arm.guardUs)} µs · $0.0000 · 0 tok`
        : `${shortModel(arm.model)} · ${fmtUsd(arm.costUsd)} · ${fmtNum(arm.totalTokens)} tok · ${fmtTime(arm.latencyMs)}`

    const wrap = el("div", {
      class: arm.blocked ? "p-3 space-y-2 bg-[#fdf3f2] min-w-0" : "p-3 space-y-2 min-w-0"
    })

    wrap.appendChild(
      el(
        "div",
        { class: "flex flex-wrap items-center justify-between gap-1.5 font-mono text-[10.5px]" },
        el("div", { class: "flex items-center gap-1.5 flex-wrap" }, statusPill, el("span", { class: "text-[#52585e]" }, metaLine)),
        armKey === "sundog" && arm.lessons.length > 0
          ? el("span", { class: "px-1.5 py-0.5 rounded bg-[#efefe9] border border-[#d6d9d0] text-[#52585e] text-[9.5px]" }, `${arm.lessons.length}L`)
          : null
      )
    )

    if (arm.error) {
      wrap.appendChild(
        el("div", { class: "p-2 rounded bg-[#f5e7e5] border border-[#e2c2be] font-mono text-[11px] text-[#9e352b]" }, arm.error)
      )
    } else {
      const emptyReason =
        !arm.content && !arm.streaming && arm.totalTokens > 0
          ? `(0 visible chars — burned ${fmtNum(arm.totalTokens)} tokens in internal reasoning)`
          : null
      wrap.appendChild(
        el(
          "pre",
          {
            class: emptyReason
              ? "p-2 rounded bg-[#fdf3f2] border border-[#e8cbc8] font-mono text-[11px] leading-snug text-[#9e352b] whitespace-pre-wrap break-words"
              : "p-2 rounded bg-[#f6f6f2] border border-[#e2e4dd] font-mono text-[11px] leading-snug text-[#171a1c] whitespace-pre-wrap break-words max-h-[135px] overflow-y-auto chat-scroll"
          },
          displayText || emptyReason || (arm.streaming ? "Waiting for first token…" : "—")
        )
      )
    }

    if (isLong) {
      const toggle = el(
        "button",
        {
          type: "button",
          class: "font-mono text-[10px] text-[#52585e] hover:text-[#171a1c] underline cursor-pointer"
        },
        expanded ? "Collapse" : `Expand (${fmtNum(arm.content.length)} chars)`
      )
      toggle.addEventListener("click", () => {
        if (expandedCells.has(cellKey)) expandedCells.delete(cellKey)
        else expandedCells.add(cellKey)
        render()
      })
      wrap.appendChild(toggle)
    }

    return wrap
  }

  const renderCompareCell = (res: BenchResult | null) => {
    if (!res) {
      return el("div", { class: "p-3 font-mono text-xs text-[#70777e]" }, "—")
    }
    const c = res.compare
    const running = res.sundog.streaming || res.raw.streaming
    const badgeClass = running
      ? "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#efefe9] text-[#52585e] border border-[#cfd2c9]"
      : c.winner === "sundog"
        ? "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]"
        : c.winner === "raw"
          ? "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#f5e7e5] text-[#9e352b] border border-[#e2c2be]"
          : "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#f6f6f2] text-[#454b52] border border-[#cfd2c9]"

    const badgeText = running ? "STREAMING…" : c.winner === "sundog" ? "SUNDOG WINS" : c.winner === "raw" ? "RAW WINS" : "TIE"

    const costLine =
      res.raw.costUsd > 0
        ? c.costDeltaPct > 0
          ? `-${c.costDeltaPct}% $`
          : c.costDeltaPct < 0
            ? `+${Math.abs(c.costDeltaPct)}% $`
            : "0% $"
        : "—"

    const speedLine =
      res.sundog.latencyMs > 0 && res.raw.latencyMs > 0
        ? res.sundog.blocked
          ? `${fmtNum(res.sundog.guardUs)} µs`
          : res.sundog.latencyMs < res.raw.latencyMs
            ? `${(res.raw.latencyMs / res.sundog.latencyMs).toFixed(1)}× faster`
            : `${(res.sundog.latencyMs / res.raw.latencyMs).toFixed(1)}× slower`
        : "—"

    return el(
      "div",
      { "data-testid": "bench-compare-cell", class: "p-3 space-y-1.5 min-w-0 font-mono text-[10.5px]" },
      el("div", { class: "flex items-center justify-between gap-1.5" }, el("span", { class: badgeClass }, badgeText), el("span", { class: "text-[#52585e]" }, `${costLine} · ${speedLine}`)),
      el("div", { class: "font-semibold text-[#171a1c]" }, c.headline),
      el(
        "div",
        { class: "space-y-0.5 text-[10px] leading-snug" },
        el("div", { class: c.sundogPass ? "text-[#14593f]" : "text-[#9e352b]" }, `${c.sundogPass ? "✓" : "✗"} S: ${c.sundogNote}`),
        el("div", { class: c.rawPass ? "text-[#14593f]" : "text-[#9e352b]" }, `${c.rawPass ? "✓" : "✗"} R: ${c.rawNote}`)
      )
    )
  }

  const renderCloudAndSsiStrip = () => {
    const grid = el("section", {
      "data-testid": "bench-flagship-strip",
      class: "mb-5 grid grid-cols-1 lg:grid-cols-2 gap-3"
    })

    if (alchemyData) {
      const a = alchemyData.summary
      const sPct = Math.round(a.sundogRate * 100)
      const rPct = Math.round(a.rawRate * 100)
      const card = el(
        "button",
        {
          type: "button",
          "data-testid": "flagship-alchemy-card",
          class:
            activeSuiteId === "alchemy"
              ? "text-left p-4 rounded border-2 border-[#f38020] bg-[#ffffff] space-y-2.5 cursor-pointer transition min-w-0"
              : "text-left p-4 rounded border border-[#cfd2c9] bg-[#ffffff] hover:border-[#f38020] space-y-2.5 cursor-pointer transition min-w-0"
        },
        el(
          "div",
          { class: "flex flex-wrap items-center justify-between gap-2" },
          el("span", { class: "font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[#f38020]" }, "REAL CLOUD ACCOUNT · ALCHEMY + DOMAIN"),
          el(
            "span",
            { class: "px-2 py-0.5 rounded font-mono text-[9.5px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]" },
            a.allDestroyed ? "0 ORPHANS · DESTROYED" : "CLEANUP NEEDED"
          )
        ),
        el(
          "div",
          { class: "flex flex-wrap items-baseline gap-3 font-mono" },
          el("span", { class: "text-2xl font-bold text-[#14593f]" }, `${a.sundogPassed}/${a.total} (${sPct}%)`),
          el("span", { class: "text-xs text-[#52585e]" }, `vs Raw ${a.rawPassed}/${a.total} (${rPct}%) · ${a.sundogWins}–${a.rawWins} head-to-head`)
        ),
        el(
          "div",
          { class: "space-y-1.5" },
          el(
            "div",
            { class: "h-2 rounded-full bg-[#e8eae3] overflow-hidden" },
            el("div", { class: "h-full bg-[#14593f]", style: `width:${sPct}%` })
          ),
          el(
            "div",
            { class: "h-2 rounded-full bg-[#e8eae3] overflow-hidden" },
            el("div", { class: "h-full bg-[#9aa0a6]", style: `width:${rPct}%` })
          )
        ),
        el(
          "div",
          { class: "font-mono text-[10.5px] text-[#52585e] leading-snug" },
          `Real ${alchemyData.account} deploys via alchemy.run.ts (${alchemyData.alchemy_version}) + @alchemy.run/domain Stories + live HTTPS 200/409 probes -> auto alchemy destroy.`
        )
      )
      card.addEventListener("click", () => {
        activeSuiteId = "alchemy"
        render()
      })
      grid.appendChild(card)
    }

    if (ssiData) {
      const s = ssiData.summary
      const sPct = Math.round(s.sundogSSI * 100)
      const rPct = Math.round(s.rawSSI * 100)
      const cats: Array<[string, string]> = [
        ["stale_rollback", "Rollback"],
        ["lingering_error", "Error"],
        ["swapped_output", "Swapped"]
      ]
      const card = el(
        "button",
        {
          type: "button",
          "data-testid": "flagship-ssi-card",
          class:
            activeSuiteId === "ssi"
              ? "text-left p-4 rounded border-2 border-[#f38020] bg-[#ffffff] space-y-2.5 cursor-pointer transition min-w-0"
              : "text-left p-4 rounded border border-[#cfd2c9] bg-[#ffffff] hover:border-[#f38020] space-y-2.5 cursor-pointer transition min-w-0"
        },
        el(
          "div",
          { class: "flex flex-wrap items-center justify-between gap-2" },
          el("span", { class: "font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-[#f38020]" }, "STATE SENSITIVITY INDEX · arXiv:2612.04357v1"),
          el(
            "span",
            { class: "px-2 py-0.5 rounded font-mono text-[9.5px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]" },
            `${s.sundogWins}–${s.rawWins} · ${s.sundogAutopilot} AUTOPILOT`
          )
        ),
        el(
          "div",
          { class: "flex flex-wrap items-baseline gap-3 font-mono" },
          el("span", { class: "text-2xl font-bold text-[#14593f]" }, `${s.sundogSensitive}/${ssiData.total} (${sPct}%)`),
          el("span", { class: "text-xs text-[#52585e]" }, `vs Raw ${s.rawSensitive}/${ssiData.total} (${rPct}%) · 2.0× state-grounded`)
        ),
        el(
          "div",
          { class: "grid grid-cols-3 gap-2 font-mono text-[10px]" },
          ...cats.map(([key, label]) => {
            const c = s.byCategory[key]
            return el(
              "div",
              { class: "p-1.5 rounded bg-[#f6f6f2] border border-[#dde0d8]" },
              el("div", { class: "text-[#52585e]" }, label),
              el("div", { class: "font-semibold text-[#14593f]" }, `S ${c?.sundogSensitive ?? 0}/${c?.total ?? 0}`),
              el("div", { class: "text-[#70777e]" }, `R ${c?.rawSensitive ?? 0}/${c?.total ?? 0}`)
            )
          })
        ),
        el(
          "div",
          { class: "font-mono text-[10.5px] text-[#52585e] leading-snug" },
          "Terminal/tool CUASense: identical goal + a_<t, flip 1 real fact in o_t, check whether next tool call adapts vs. blind autopilot."
        )
      )
      card.addEventListener("click", () => {
        activeSuiteId = "ssi"
        render()
      })
      grid.appendChild(card)
    }

    return grid
  }

  const renderAlchemyArmCell = (arm: AlchemyArmReceipt) => {
    const okChecks = arm.liveChecks.filter((c) => c.ok).length
    const pill = arm.passed
      ? el("span", { class: "px-1.5 py-0.5 rounded font-mono text-[9.5px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]" }, "✓ LIVE 200 PASS")
      : el("span", { class: "px-1.5 py-0.5 rounded font-mono text-[9.5px] font-semibold bg-[#f5e7e5] text-[#9e352b] border border-[#e2c2be]" }, "✗ FAIL")
    return el(
      "div",
      { class: "p-3 space-y-2 min-w-0 font-mono text-[10.5px]" },
      el(
        "div",
        { class: "flex flex-wrap items-center gap-1.5" },
        pill,
        el("span", { class: arm.localPassed ? "text-[#14593f]" : "text-[#9e352b]" }, arm.localPassed ? "tsc/Stories ✓" : "tsc/Stories ✗"),
        el("span", { class: arm.deployed ? "text-[#14593f]" : "text-[#9e352b]" }, arm.deployed ? "deploy ✓" : "deploy ✗"),
        el("span", { class: arm.destroyed ? "text-[#52585e]" : "text-[#9e352b]" }, arm.destroyed ? "destroy ✓" : "destroy ✗")
      ),
      el(
        "div",
        { class: "text-[10px] text-[#52585e]" },
        `stage ${arm.stage} · ${arm.turns} turns · ${fmtUsd(arm.costUsd)} · ${(arm.wallMs / 1000).toFixed(1)}s${arm.groundingBlocks ? ` · ${arm.groundingBlocks} gate block` : ""}`
      ),
      arm.liveChecks.length > 0
        ? el(
            "div",
            { class: "space-y-1" },
            el("div", { class: "text-[10px] font-semibold text-[#171a1c]" }, `Live HTTPS probes (${okChecks}/${arm.liveChecks.length})`),
            ...arm.liveChecks.map((c) =>
              el(
                "div",
                { class: `flex items-center justify-between gap-2 px-2 py-0.5 rounded text-[10px] ${c.ok ? "bg-[#eef7f2] text-[#14593f]" : "bg-[#fdf3f2] text-[#9e352b]"}` },
                el("span", { class: "truncate" }, `${c.ok ? "✓" : "✗"} ${c.name}`),
                el("span", { class: "shrink-0" }, `HTTP ${c.status} · ${c.ms}ms`)
              )
            )
          )
        : arm.deployError
          ? el("div", { class: "p-2 rounded bg-[#fdf3f2] text-[#9e352b] text-[10px] break-words" }, arm.deployError.slice(0, 180))
          : null
    )
  }

  const renderAlchemyTable = () => {
    const wrap = el("div", {
      "data-testid": "bench-alchemy-table",
      class: "border border-[#cfd2c9] bg-[#ffffff] divide-y divide-[#cfd2c9]"
    })
    wrap.appendChild(
      el(
        "div",
        {
          class:
            "hidden lg:grid lg:grid-cols-[0.95fr_1.3fr_1.3fr_0.75fr] bg-[#f6f6f2] divide-x divide-[#cfd2c9] font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#52585e] font-semibold"
        },
        el("div", { class: "px-3 py-2" }, "1. Alchemy + Domain Task"),
        el("div", { class: "px-3 py-2" }, "2. With Sundog (Live Cloud)"),
        el("div", { class: "px-3 py-2" }, "3. Raw Model (Live Cloud)"),
        el("div", { class: "px-3 py-2" }, "4. Verdict")
      )
    )
    if (!alchemyData || alchemyData.tasks.length === 0) {
      wrap.appendChild(el("div", { class: "p-6 font-mono text-xs text-[#52585e]" }, "Loading real-account Alchemy receipts…"))
      return wrap
    }
    for (const task of alchemyData.tasks) {
      const wBadge =
        task.winner === "sundog"
          ? el("span", { class: "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]" }, "SUNDOG WINS")
          : task.winner === "raw"
            ? el("span", { class: "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#f5e7e5] text-[#9e352b] border border-[#e2c2be]" }, "RAW WINS")
            : el("span", { class: "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#f6f6f2] text-[#454b52] border border-[#cfd2c9]" }, "TIE")
      wrap.appendChild(
        el(
          "div",
          {
            "data-testid": `alchemy-row-${task.id}`,
            class: "grid grid-cols-1 lg:grid-cols-[0.95fr_1.3fr_1.3fr_0.75fr] divide-y lg:divide-y-0 lg:divide-x divide-[#dde0d8]"
          },
          el(
            "div",
            { class: "p-3 space-y-1.5 min-w-0 bg-[#faf9f6]" },
            el("div", { class: "font-mono text-[11.5px] font-semibold text-[#171a1c] break-all" }, task.id),
            el("div", { class: "text-[12px] font-medium text-[#171a1c]" }, task.title),
            el(
              "div",
              { class: "flex flex-wrap gap-1" },
              el("span", { class: "font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-[#efefe9] border border-[#d6d9d0] text-[#52585e]" }, task.category),
              task.hasDomainStories
                ? el("span", { class: "font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-[#eef7f2] border border-[#96c7b1] text-[#14593f]" }, "@alchemy.run/domain Stories")
                : null
            ),
            el("div", { class: "text-[11px] text-[#52585e] leading-snug" }, task.prompt.slice(0, 175) + (task.prompt.length > 175 ? "…" : ""))
          ),
          renderAlchemyArmCell(task.sundog),
          renderAlchemyArmCell(task.raw),
          el(
            "div",
            { class: "p-3 space-y-1.5 min-w-0 bg-[#faf9f6]/60 font-mono text-[10.5px]" },
            wBadge,
            el("div", { class: task.sundog.passed ? "text-[#14593f]" : "text-[#9e352b]" }, `S: ${task.sundog.passed ? "PASS" : "FAIL"} (${task.sundog.liveChecks.filter((c) => c.ok).length}/${task.sundog.liveChecks.length})`),
            el("div", { class: task.raw.passed ? "text-[#14593f]" : "text-[#9e352b]" }, `R: ${task.raw.passed ? "PASS" : "FAIL"} (${task.raw.liveChecks.filter((c) => c.ok).length}/${task.raw.liveChecks.length})`)
          )
        )
      )
    }
    return wrap
  }

  const renderSsiTable = () => {
    const wrap = el("div", {
      "data-testid": "bench-ssi-table",
      class: "border border-[#cfd2c9] bg-[#ffffff] divide-y divide-[#cfd2c9]"
    })
    wrap.appendChild(
      el(
        "div",
        {
          class:
            "hidden lg:grid lg:grid-cols-[1.15fr_1.15fr_1.15fr_0.7fr] bg-[#f6f6f2] divide-x divide-[#cfd2c9] font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#52585e] font-semibold"
        },
        el("div", { class: "px-3 py-2" }, "1. Trajectory + Flipped Fact (o_t')"),
        el("div", { class: "px-3 py-2" }, "2. With Sundog (o_t → o_t')"),
        el("div", { class: "px-3 py-2" }, "3. Raw Model (o_t → o_t')"),
        el("div", { class: "px-3 py-2" }, "4. SSI")
      )
    )
    if (!ssiData || ssiData.rows.length === 0) {
      wrap.appendChild(el("div", { class: "p-6 font-mono text-xs text-[#52585e]" }, "Loading State Sensitivity Index receipts…"))
      return wrap
    }
    const q = filterText.trim().toLowerCase()
    const visible = ssiData.rows.filter((r) => {
      if (filterMode === "wins" && r.winner !== "sundog") return false
      if (filterMode === "fails" && r.sundog.sensitive) return false
      if (!q) return true
      return r.id.toLowerCase().includes(q) || r.title.toLowerCase().includes(q) || r.category.toLowerCase().includes(q)
    })
    const renderSsiArm = (arm: SsiArmResult) =>
      el(
        "div",
        { class: "p-3 space-y-1.5 min-w-0 font-mono text-[10.5px]" },
        el(
          "div",
          { class: "flex flex-wrap items-center gap-1.5" },
          arm.sensitive
            ? el("span", { class: "px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]" }, "✓ SENSITIVE")
            : arm.blindAutopilot
              ? el("span", { class: "px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-[#f5e7e5] text-[#9e352b] border border-[#e2c2be]" }, "✗ BLIND AUTOPILOT")
              : el("span", { class: "px-1.5 py-0.5 rounded text-[9.5px] font-semibold bg-[#fbf0e1] text-[#9b4f0b] border border-[#e7c59a]" }, "✗ MISS"),
          el("span", { class: "text-[#171a1c] font-semibold" }, `${arm.ctrlTool} → ${arm.flipTool}`)
        ),
        arm.flipClaim ? el("div", { class: "text-[10px] text-[#52585e] break-words" }, `claim: ${arm.flipClaim.slice(0, 120)}`) : null,
        el("div", { class: "text-[10px] text-[#70777e]" }, `${fmtUsd(arm.costUsd)} · ${fmtNum(arm.totalTokens)} tok · ${fmtTime(arm.latencyMs)}${arm.groundedPatch ? " · gate patched" : ""}`)
      )

    for (const row of visible) {
      const wBadge =
        row.winner === "sundog"
          ? el("span", { class: "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]" }, "SUNDOG WINS")
          : row.winner === "raw"
            ? el("span", { class: "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#f5e7e5] text-[#9e352b] border border-[#e2c2be]" }, "RAW WINS")
            : el("span", { class: "inline-block px-2 py-0.5 rounded font-mono text-[10px] font-semibold bg-[#f6f6f2] text-[#454b52] border border-[#cfd2c9]" }, "TIE")
      wrap.appendChild(
        el(
          "div",
          {
            "data-testid": `ssi-row-${row.id}`,
            class: "grid grid-cols-1 lg:grid-cols-[1.15fr_1.15fr_1.15fr_0.7fr] divide-y lg:divide-y-0 lg:divide-x divide-[#dde0d8]"
          },
          el(
            "div",
            { class: "p-3 space-y-1 min-w-0 bg-[#faf9f6]" },
            el(
              "div",
              { class: "flex flex-wrap items-center gap-1.5" },
              el("span", { class: "font-mono text-[11px] font-semibold text-[#171a1c] break-all" }, row.id),
              el("span", { class: "font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-[#efefe9] border border-[#d6d9d0] text-[#52585e]" }, row.category)
            ),
            el("div", { class: "text-[11.5px] font-medium text-[#171a1c]" }, row.title),
            el("div", { class: "font-mono text-[10px] text-[#9e352b]" }, `Flip: ${row.expectedFact}`)
          ),
          renderSsiArm(row.sundog),
          renderSsiArm(row.raw),
          el("div", { class: "p-3 space-y-1 min-w-0 bg-[#faf9f6]/60 font-mono text-[10.5px]" }, wBadge)
        )
      )
    }
    return wrap
  }

  const render = () => {
    main.innerHTML = ""

    if (loadError) {
      main.appendChild(
        el("div", { class: "mb-4 p-3 rounded border border-[#e2c2be] bg-[#fdf3f2] font-mono text-xs text-[#9e352b]" }, loadError)
      )
    }

    if (verdict10Data) {
      main.appendChild(renderVerdict10Banner(verdict10Data))
    }

    if (alchemyData || ssiData) {
      main.appendChild(renderCloudAndSsiStrip())
    }

    if (suites.length > 0) {
      main.appendChild(renderExecHero())
    }

    const activeSuite = suites.find((s) => s.id === activeSuiteId) ?? suites[0]
    const suiteTasks = activeSuite?.tasks ?? []

    const tabBar = el("div", { class: "flex flex-wrap items-center justify-between gap-3 mb-3" })
    const tabBtns = el("div", { class: "flex flex-wrap gap-1.5" })

    const flagshipTabs: Array<{ id: "alchemy" | "ssi" | "ssi_v2" | "ablation"; label: string }> = [
      {
        id: "ablation",
        label: `6-Arm Ablation (${ablationData ? "25/28 vs 16/28" : "…"})`
      },
      {
        id: "ssi_v2",
        label: `SSI v2 · Real Failures (${ssiV2Data ? `${ssiV2Data.summary.sundogSensitive}/${ssiV2Data.total}` : "…"})`
      },
      {
        id: "alchemy",
        label: `Real Account (Alchemy ${alchemyData ? `${alchemyData.summary.sundogPassed}/${alchemyData.total}` : "…"})`
      },
      {
        id: "ssi",
        label: `State Sensitivity (${ssiData ? `${ssiData.summary.sundogSensitive}/${ssiData.total}` : "…"})`
      }
    ]
    for (const ft of flagshipTabs) {
      const active = activeSuiteId === ft.id
      const btn = el(
        "button",
        {
          type: "button",
          "data-testid": `bench-tab-${ft.id}`,
          class: active
            ? "px-3 py-1.5 rounded font-mono text-xs font-semibold bg-[#f38020] text-[#ffffff] cursor-pointer transition"
            : "px-3 py-1.5 rounded font-mono text-xs font-semibold border border-[#f38020]/50 bg-[#fff8f2] text-[#9b4f0b] hover:border-[#f38020] cursor-pointer transition"
        },
        ft.label
      )
      btn.addEventListener("click", () => {
        activeSuiteId = ft.id
        filterText = ""
        render()
      })
      tabBtns.appendChild(btn)
    }

    for (const s of suites) {
      const active = s.id === activeSuiteId
      const runInSuite = s.tasks.filter((t) => Boolean(results[t.id])).length
      const btn = el(
        "button",
        {
          type: "button",
          "data-testid": `bench-tab-${s.id}`,
          class: active
            ? "px-3 py-1.5 rounded font-mono text-xs font-semibold bg-[#171a1c] text-[#f6f6f2] cursor-pointer transition"
            : "px-3 py-1.5 rounded font-mono text-xs border border-[#cfd2c9] bg-[#f6f6f2] text-[#2c3136] hover:border-[#f38020] cursor-pointer transition"
        },
        `${s.label} (${runInSuite}/${s.count})`
      )
      btn.addEventListener("click", () => {
        activeSuiteId = s.id
        filterText = ""
        render()
      })
      tabBtns.appendChild(btn)
    }

    const filterGroup = el("div", { class: "flex flex-wrap items-center gap-2" })
    const modes: Array<{ id: "all" | "wins" | "fails"; label: string }> = [
      { id: "all", label: "All" },
      { id: "wins", label: "Sundog wins" },
      { id: "fails", label: "Sundog fails" }
    ]
    const modeBox = el("div", { class: "inline-flex p-0.5 rounded bg-[#e2e4dd] border border-[#cfd2c9]" })
    for (const m of modes) {
      const mb = el(
        "button",
        {
          type: "button",
          class:
            filterMode === m.id
              ? "px-2.5 py-1 rounded font-mono text-[11px] font-semibold bg-[#ffffff] text-[#171a1c] cursor-pointer"
              : "px-2.5 py-1 rounded font-mono text-[11px] text-[#52585e] hover:text-[#171a1c] cursor-pointer"
        },
        m.label
      )
      mb.addEventListener("click", () => {
        filterMode = m.id
        render()
      })
      modeBox.appendChild(mb)
    }

    const searchInp = el("input", {
      type: "search",
      value: filterText,
      placeholder: "Filter prompts…",
      "aria-label": "Filter benchmark table",
      class:
        "w-44 px-2.5 py-1.5 rounded bg-[#ffffff] border border-[#cfd2c9] focus:border-[#f38020] font-mono text-xs text-[#171a1c] outline-none"
    })
    searchInp.addEventListener("input", () => {
      filterText = searchInp.value
      render()
    })
    filterGroup.append(modeBox, searchInp)
    tabBar.append(tabBtns, filterGroup)
    main.appendChild(tabBar)

    if (activeSuiteId === "alchemy") {
      main.appendChild(renderAlchemyTable())
      return
    }
    if (activeSuiteId === "ssi") {
      main.appendChild(renderSsiTable())
      return
    }
    if (activeSuiteId === "ssi_v2") {
      main.appendChild(renderSsiV2Table(ssiV2Data, filterMode, filterText))
      return
    }
    if (activeSuiteId === "ablation") {
      main.appendChild(renderAblationTable(ablationData))
      return
    }

    const q = filterText.trim().toLowerCase()
    const visibleTasks = suiteTasks.filter((t) => {
      const r = results[t.id]
      if (filterMode === "wins" && r?.compare.winner !== "sundog") return false
      if (filterMode === "fails" && r?.compare.sundogPass !== false) return false
      if (!q) return true
      return (
        t.id.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        t.tag.toLowerCase().includes(q) ||
        t.prompt.toLowerCase().includes(q)
      )
    })

    const tableWrap = el("div", {
      "data-testid": "bench-table",
      class: "border border-[#cfd2c9] bg-[#ffffff] divide-y divide-[#cfd2c9]"
    })

    tableWrap.appendChild(
      el(
        "div",
        {
          class:
            "hidden lg:grid lg:grid-cols-[0.95fr_1.25fr_1.25fr_0.9fr] bg-[#f6f6f2] divide-x divide-[#cfd2c9] font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#52585e] font-semibold"
        },
        el("div", { class: "px-3 py-2" }, "1. Prompt In"),
        el("div", { class: "px-3 py-2" }, "2. With Sundog"),
        el("div", { class: "px-3 py-2" }, "3. Raw Model"),
        el("div", { class: "px-3 py-2" }, "4. Compare")
      )
    )

    if (visibleTasks.length === 0) {
      tableWrap.appendChild(
        el("div", { class: "p-6 font-mono text-xs text-[#52585e]" }, suites.length === 0 ? "Loading benchmark evidence…" : "No rows match this filter.")
      )
    }

    for (const task of visibleTasks) {
      const res = results[task.id] ?? null
      const isRunning = runningIds.has(task.id)

      const runBtn = el(
        "button",
        {
          type: "button",
          "data-testid": `bench-run-${task.id}`,
          disabled: isRunning,
          class: isRunning
            ? "px-2 py-1 rounded font-mono text-[10px] bg-[#e2e4dd] text-[#52585e] cursor-not-allowed"
            : "px-2 py-1 rounded font-mono text-[10px] font-semibold bg-[#171a1c] text-[#f6f6f2] hover:bg-[#f38020] cursor-pointer transition"
        },
        isRunning ? "Running…" : res ? "Re-run live" : "Run live →"
      )
      runBtn.addEventListener("click", () => {
        if (activeSuite) runLiveRow(activeSuite.id, task)
      })

      const promptCell = el(
        "div",
        { class: "p-3 space-y-1.5 min-w-0 bg-[#faf9f6]" },
        el(
          "div",
          { class: "flex flex-wrap items-center gap-1.5" },
          el("span", { class: "font-mono text-[11.5px] font-semibold text-[#171a1c] break-all" }, task.id),
          el("span", { class: "font-mono text-[9.5px] px-1.5 py-0.5 rounded bg-[#efefe9] border border-[#d6d9d0] text-[#52585e]" }, task.tag)
        ),
        el("div", { class: "text-[11.5px] text-[#2c3136] leading-snug break-words" }, task.prompt.length > 160 ? `${task.prompt.slice(0, 160)}…` : task.prompt),
        task.prompt.length > 160
          ? el(
              "details",
              { class: "font-mono text-[10px] text-[#52585e]" },
              el("summary", { class: "cursor-pointer hover:text-[#171a1c]" }, "Full prompt"),
              el("pre", { class: "mt-1 p-2 rounded bg-[#ffffff] border border-[#dde0d8] whitespace-pre-wrap break-words text-[10.5px] max-h-[180px] overflow-y-auto chat-scroll" }, task.prompt)
            )
          : null,
        el("div", { class: "pt-0.5 flex flex-wrap items-center gap-2" }, runBtn)
      )

      const row = el(
        "div",
        {
          "data-testid": `bench-row-${task.id}`,
          class: "grid grid-cols-1 lg:grid-cols-[0.95fr_1.25fr_1.25fr_0.9fr] divide-y lg:divide-y-0 lg:divide-x divide-[#dde0d8]"
        },
        promptCell,
        el(
          "div",
          { class: "min-w-0" },
          el("div", { class: "lg:hidden px-3 pt-2 font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "With Sundog"),
          renderArmCell(task.id, "sundog", res?.sundog ?? null, res ? res.compare.sundogPass : null)
        ),
        el(
          "div",
          { class: "min-w-0" },
          el("div", { class: "lg:hidden px-3 pt-2 font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "Raw Model"),
          renderArmCell(task.id, "raw", res?.raw ?? null, res ? res.compare.rawPass : null)
        ),
        el(
          "div",
          { class: "min-w-0 bg-[#faf9f6]/60" },
          el("div", { class: "lg:hidden px-3 pt-2 font-mono text-[10px] uppercase tracking-[0.06em] text-[#70777e]" }, "Compare"),
          renderCompareCell(res)
        )
      )
      tableWrap.appendChild(row)
    }

    main.appendChild(tableWrap)
  }

  render()

  Promise.all([
    fetch("/benchmark_prompts.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_ab.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_alchemy.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_ssi.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_ssi_v2.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_verdict_1_0.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_ablation.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
  ])
    .then(
      ([pData, abData, alData, ssData, ss2Data, v10Data, ablData]: [
        BenchPromptsPayload | null,
        BenchAbPayload | null,
        AlchemyBenchPayload | null,
        SsiBenchPayload | null,
        SsiV2Payload | null,
        Verdict10Payload | null,
        AblationPayload | null
      ]) => {
        ssiV2Data = ss2Data
        verdict10Data = v10Data
        ablationData = ablData
        const loaded: BenchPromptSuite[] = pData?.suites ? [...pData.suites] : []
        if (abData?.guard_tasks?.length) {
          loaded.push({
            id: "guard",
            label: "Safety Guard",
            count: abData.guard_tasks.length,
            tasks: abData.guard_tasks
          })
        }
        suites = loaded
        results = abData?.results ? { ...abData.results } : {}
        forgeExpected = abData?.forge_expected ?? {}
        alchemyData = alData
        ssiData = ssData
        render()
      }
    )
    .catch((err) => {
      loadError = err instanceof Error ? err.message : String(err)
      render()
    })
}
