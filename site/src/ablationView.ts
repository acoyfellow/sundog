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

function cleanArmName(label: string): string {
  return label.replace(new RegExp("^\\d+[a-z]?\\s*·\\s*", "i"), "").trim()
}

export function renderAblationTable(data: AblationPayload | null): HTMLElement {
  const root = node("div", "rounded-xl border border-[#dfe1d8] bg-[#ffffff] divide-y divide-[#eceee6] overflow-hidden")
  root.setAttribute("data-testid", "bench-ablation-table")
  if (!data) {
    root.append(node("div", "p-6 text-sm text-[#61676d]", "Loading ablation receipt…"))
    return root
  }

  for (const arm of data.arms) {
    const pct = Math.round(arm.passRate * 100)
    const isSundog = arm.id === "arm4_full_sundog" || arm.id === "arm6_frontier_sundog"
    const row = node(
      "div",
      `px-5 py-3.5 sm:px-6 flex flex-col gap-2 ${isSundog ? "bg-[#f3faf6]" : "bg-[#ffffff]"}`
    )
    row.setAttribute("data-testid", `ablation-row-${arm.id}`)

    const top = node(
      "div",
      "flex flex-wrap items-baseline justify-between gap-2",
      node(
        "span",
        `text-sm ${isSundog ? "font-semibold text-[#14593f]" : "font-medium text-[#171a1c]"}`,
        cleanArmName(arm.label)
      ),
      node(
        "span",
        "font-mono text-xs sm:text-sm shrink-0",
        node("span", isSundog ? "font-semibold text-[#14593f]" : "text-[#171a1c]", `${pct}% (${arm.totalPassed}/${arm.totalTasks})`),
        node("span", "text-[#7a8086] ml-3", `$${arm.totalCostUsd.toFixed(4)}`)
      )
    )

    const track = node("div", "h-2 rounded-full bg-[#eceee6] overflow-hidden")
    const fill = node("div", `h-full rounded-full ${isSundog ? "bg-[#14593f]" : "bg-[#9ca39b]"}`)
    fill.style.width = `${pct}%`
    track.append(fill)

    row.append(top, track)
    root.append(row)
  }

  return root
}
