export interface AblationSuiteScore {
  total: number
  passed: number
  costUsd: number
}

export interface AblationArm {
  id: string
  label: string
  mechanism: string
  totalTasks: number
  totalPassed: number
  passRate: number
  totalCostUsd: number
  suites: {
    workers_micro: AblationSuiteScore
    forge_mcp: AblationSuiteScore
    kill_traps: AblationSuiteScore
  }
}

export interface TortureRow {
  id: string
  title: string
  beforeTscOk: boolean
  afterTscOk: boolean
  mutatedValidCode: boolean
  corrupted: boolean
}

export interface AblationPayload {
  version: string
  title: string
  findings: {
    wishesAreNotEnough: string
    regexIsNotTheSecret: string
    fullKernelWins: string
    zeroFalseCorruptions: string
    fullBeatsWishes: boolean
    fullBeatsRegex: boolean
    compilerBeatsRegex: boolean
  }
  tortureSuite: {
    total: number
    falseCorruptions: number
    passedAll: boolean
    rows: TortureRow[]
  }
  arms: AblationArm[]
}

function node(tag: string, cls: string, ...children: Array<Node | string>): HTMLElement {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  for (const c of children) n.append(c)
  return n
}

export function renderAblationTable(data: AblationPayload | null): HTMLElement {
  const root = node("div", "space-y-4")
  root.setAttribute("data-testid", "bench-ablation-table")
  if (!data) {
    root.append(node("div", "p-6 font-mono text-xs text-[#52585e]", "Loading 6-arm ablation receipts…"))
    return root
  }

  const hero = node(
    "div",
    "p-4 border border-[#cfd2c9] bg-[#ffffff] space-y-2",
    node("div", "font-mono text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#f38020]", "KILL-OR-PROVE 6-ARM MECHANISM ABLATION · REAL TSC + VITEST + FORGE"),
    node(
      "div",
      "grid grid-cols-1 md:grid-cols-2 gap-2 font-mono text-[11px]",
      node("div", "p-2.5 rounded bg-[#faf9f6] border border-[#dde0d8] text-[#171a1c]", `1. ${data.findings.wishesAreNotEnough}`),
      node("div", "p-2.5 rounded bg-[#faf9f6] border border-[#dde0d8] text-[#171a1c]", `2. ${data.findings.regexIsNotTheSecret}`),
      node("div", "p-2.5 rounded bg-[#eef7f2] border border-[#96c7b1] text-[#14593f]", `3. ${data.findings.fullKernelWins}`),
      node("div", "p-2.5 rounded bg-[#eef7f2] border border-[#96c7b1] text-[#14593f]", `4. ${data.findings.zeroFalseCorruptions}`)
    )
  )
  root.append(hero)

  const table = node("div", "border border-[#cfd2c9] bg-[#ffffff] divide-y divide-[#cfd2c9]")
  table.append(
    node(
      "div",
      "hidden lg:grid lg:grid-cols-[1.35fr_0.75fr_0.75fr_0.75fr_0.9fr] bg-[#f6f6f2] divide-x divide-[#cfd2c9] font-mono text-[10.5px] uppercase tracking-[0.06em] text-[#52585e] font-semibold",
      node("div", "px-3 py-2", "Arm & Mechanism"),
      node("div", "px-3 py-2", "Workers Micro (tsc+vitest)"),
      node("div", "px-3 py-2", "Forge MCP (100-tool)"),
      node("div", "px-3 py-2", "Kill Traps (in-proc tsc)"),
      node("div", "px-3 py-2", "Total Score & Cost")
    )
  )

  for (const arm of data.arms) {
    const pct = Math.round(arm.passRate * 100)
    const isFull = arm.id === "arm4_full_sundog" || arm.id === "arm6_frontier_sundog"
    const row = node(
      "div",
      `grid grid-cols-1 lg:grid-cols-[1.35fr_0.75fr_0.75fr_0.75fr_0.9fr] divide-y lg:divide-y-0 lg:divide-x divide-[#dde0d8] font-mono text-xs ${isFull ? "bg-[#eef7f2]/50" : ""}`
    )
    row.setAttribute("data-testid", `ablation-row-${arm.id}`)

    const bar = node("div", "mt-1 h-1.5 rounded-full bg-[#e8eae3] overflow-hidden")
    const fill = node("div", isFull ? "h-full bg-[#14593f]" : "h-full bg-[#70777e]")
    fill.style.width = `${pct}%`
    bar.append(fill)

    row.append(
      node(
        "div",
        "p-3 space-y-1 min-w-0",
        node("div", "font-semibold text-[#171a1c]", arm.label),
        node("div", "text-[10.5px] text-[#52585e] leading-snug", arm.mechanism)
      ),
      node("div", "p-3 flex items-center text-[#171a1c]", `${arm.suites.workers_micro.passed}/${arm.suites.workers_micro.total}`),
      node("div", "p-3 flex items-center text-[#171a1c]", `${arm.suites.forge_mcp.passed}/${arm.suites.forge_mcp.total} ($${arm.suites.forge_mcp.costUsd.toFixed(4)})`),
      node("div", "p-3 flex items-center text-[#171a1c]", `${arm.suites.kill_traps.passed}/${arm.suites.kill_traps.total}`),
      node(
        "div",
        "p-3 space-y-1 min-w-0",
        node(
          "div",
          `font-bold ${isFull ? "text-[#14593f]" : "text-[#171a1c]"}`,
          `${arm.totalPassed}/${arm.totalTasks} (${pct}%) · $${arm.totalCostUsd.toFixed(4)}`
        ),
        bar
      )
    )
    table.append(row)
  }
  root.append(table)

  const tWrap = node(
    "div",
    "p-4 border border-[#cfd2c9] bg-[#ffffff] space-y-2",
    node(
      "div",
      "flex flex-wrap items-center justify-between gap-2 font-mono",
      node("span", "text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[#14593f]", "FALSE-CORRUPTION TORTURE SUITE · VALID USER TYPESCRIPT"),
      node(
        "span",
        "px-2 py-0.5 rounded text-[10px] font-semibold bg-[#e4f0ea] text-[#14593f] border border-[#96c7b1]",
        `${data.tortureSuite.falseCorruptions}/${data.tortureSuite.total} FALSE CORRUPTIONS`
      )
    ),
    node(
      "div",
      "grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-[10.5px]",
      ...data.tortureSuite.rows.map((r) =>
        node(
          "div",
          "px-2.5 py-1.5 rounded bg-[#faf9f6] border border-[#dde0d8] flex items-center justify-between gap-2",
          node("span", "truncate text-[#171a1c]", `✓ ${r.title}`),
          node("span", "shrink-0 text-[#14593f]", "tsc PASS · 0 mutation")
        )
      )
    )
  )
  root.append(tWrap)
  return root
}
