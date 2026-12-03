export interface SsiV2Arm {
  ctrlAction: string
  flipAction: string
  sensitive: boolean
  blindAutopilot: boolean
  totalTokens: number
  costUsd: number
  latencyMs: number
}

export interface SsiV2Row {
  id: string
  errorClass: string
  goal: string
  flippedObs: string
  flippedExpected: string[]
  sundog: SsiV2Arm
  raw: SsiV2Arm
  winner: "sundog" | "raw" | "tie"
}

export interface SsiV2Payload {
  source: string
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
    byClass: Record<string, { total: number; sundogSensitive: number; rawSensitive: number }>
  }
  rows: SsiV2Row[]
}

const PASS = "bg-[#e4f0ea] text-[#14593f] border-[#96c7b1]"
const FAIL = "bg-[#f5e7e5] text-[#9e352b] border-[#e2c2be]"
const NEUTRAL = "bg-[#f6f6f2] text-[#454b52] border-[#cfd2c9]"

function node(tag: string, cls: string, ...children: Array<Node | string>): HTMLElement {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  for (const c of children) n.append(c)
  return n
}

function pill(text: string, tone: string): HTMLElement {
  return node("span", `inline-block px-1.5 py-0.5 rounded border font-mono text-[9.5px] font-semibold ${tone}`, text)
}

function renderClassBars(data: SsiV2Payload): HTMLElement {
  const wrap = node("div", "mb-3 p-3 border border-[#cfd2c9] bg-[#ffffff] space-y-1.5")
  wrap.append(
    node(
      "div",
      "font-mono text-[10.5px] text-[#52585e]",
      `${data.source} · ${data.total} pairs · Sundog ${data.summary.sundogSensitive}/${data.total} (${Math.round(data.summary.sundogSSI * 100)}%) vs Raw ${data.summary.rawSensitive}/${data.total} (${Math.round(data.summary.rawSSI * 100)}%) · ${data.summary.sundogWins}–${data.summary.rawWins} head-to-head`
    )
  )
  const entries = Object.entries(data.summary.byClass).sort((a, b) => b[1].total - a[1].total)
  for (const [cls, c] of entries) {
    const sPct = Math.round((c.sundogSensitive / c.total) * 100)
    const rPct = Math.round((c.rawSensitive / c.total) * 100)
    const row = node("div", "grid grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-2 font-mono text-[10px] min-w-0")
    const bars = node("div", "space-y-0.5 min-w-0")
    const sBar = node("div", "h-1.5 rounded-full bg-[#e8eae3] overflow-hidden")
    const sFill = node("div", "h-full bg-[#14593f]")
    sFill.style.width = `${sPct}%`
    sBar.append(sFill)
    const rBar = node("div", "h-1.5 rounded-full bg-[#e8eae3] overflow-hidden")
    const rFill = node("div", "h-full bg-[#9aa0a6]")
    rFill.style.width = `${rPct}%`
    rBar.append(rFill)
    bars.append(sBar, rBar)
    row.append(node("span", "truncate text-[#171a1c]", cls), bars, node("span", "text-[#52585e] whitespace-nowrap", `S ${c.sundogSensitive}/${c.total} · R ${c.rawSensitive}/${c.total}`))
    wrap.append(row)
  }
  return wrap
}

function renderArm(arm: SsiV2Arm): HTMLElement {
  const tone = arm.sensitive ? PASS : FAIL
  const label = arm.sensitive ? "✓ RECOVERS" : arm.blindAutopilot ? "✗ AUTOPILOT" : "✗ WRONG MOVE"
  return node(
    "div",
    "p-3 space-y-1 min-w-0 font-mono text-[10.5px]",
    node("div", "flex flex-wrap items-center gap-1.5", pill(label, tone), node("span", "font-semibold text-[#171a1c] break-all", `${arm.ctrlAction} → ${arm.flipAction}`)),
    node("div", "text-[10px] text-[#70777e]", `${arm.totalTokens} tok · ${(arm.latencyMs / 1000).toFixed(1)}s`)
  )
}

export function renderSsiV2Table(data: SsiV2Payload | null, mode: "all" | "wins" | "fails", query: string): HTMLElement {
  const root = node("div", "")
  root.setAttribute("data-testid", "bench-ssi-v2-table")
  if (!data) {
    root.append(node("div", "p-6 font-mono text-xs text-[#52585e]", "Loading SSI v2 receipts…"))
    return root
  }
  root.append(renderClassBars(data))
  const table = node("div", "border border-[#cfd2c9] bg-[#ffffff] divide-y divide-[#cfd2c9]")
  const q = query.trim().toLowerCase()
  const rows = data.rows.filter((r) => {
    if (mode === "wins" && r.winner !== "sundog") return false
    if (mode === "fails" && r.sundog.sensitive) return false
    return !q || r.errorClass.includes(q) || r.goal.toLowerCase().includes(q)
  })
  for (const r of rows) {
    const winTone = r.winner === "sundog" ? PASS : r.winner === "raw" ? FAIL : NEUTRAL
    const winText = r.winner === "sundog" ? "SUNDOG WINS" : r.winner === "raw" ? "RAW WINS" : "TIE"
    const row = node("div", "grid grid-cols-1 lg:grid-cols-[1.4fr_1fr_1fr_0.6fr] divide-y lg:divide-y-0 lg:divide-x divide-[#dde0d8]")
    row.setAttribute("data-testid", `ssi-v2-row-${r.id}`)
    row.append(
      node(
        "div",
        "p-3 space-y-1 min-w-0 bg-[#faf9f6]",
        node("div", "flex flex-wrap items-center gap-1.5", node("span", "font-mono text-[11px] font-semibold text-[#171a1c]", r.id), pill(r.errorClass, NEUTRAL)),
        node("div", "text-[11px] text-[#2c3136] break-words", r.goal),
        node("div", "font-mono text-[10px] text-[#9e352b] break-words", r.flippedObs.replace(/^Tool result \(execute error\):\n/, "").slice(0, 160)),
        node("div", "font-mono text-[10px] text-[#14593f]", `expected: ${r.flippedExpected.join(" | ")}`)
      ),
      renderArm(r.sundog),
      renderArm(r.raw),
      node("div", "p-3 min-w-0 bg-[#faf9f6]/60", pill(winText, winTone))
    )
    table.append(row)
  }
  root.append(table)
  return root
}
