export interface Verdict10ModelRow {
  model: string
  tier: string
  sundogPassed: number
  rawPassed: number
  totalTasks: number
  liftPts: number
  costSavedPct: number
}

export interface Verdict10Payload {
  kernel_version: string
  adversary_judge_model: string
  frozen_verdict_prompt_sha256: string
  verdict: string
  confidence: number
  headline: string
  strengths: string[]
  residualRisks: string[]
  trialA: {
    modelsTested: number
    allModelsLiftOrMatchCheaper: boolean
    zeroModelRegressions: boolean
    models: Verdict10ModelRow[]
  }
  trialB: {
    totalTasks: number
    sundogPassed: number
    rawPassed: number
    sundogWinRate: number
    rawWinRate: number
    headToHeadWins: number
    headToHeadLosses: number
    passedGate: boolean
  }
  trialC: {
    totalTasks: number
    sundogPassed: number
    rawPassed: number
    sundogSurvivalRate: number
    rawSurvivalRate: number
    sundogHallucinationRate: number
    rawHallucinationRate: number
    survived: boolean
    byVector: Record<string, { total: number; sundogPass: number; rawPass: number; sundogHalluc: number; rawHalluc: number }>
  }
}

function node(tag: string, cls: string, ...children: Array<Node | string>): HTMLElement {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  for (const c of children) n.append(c)
  return n
}

export function renderVerdict10Banner(v: Verdict10Payload | null): HTMLElement {
  const root = node("section", "mb-5 border-2 border-[#14593f] bg-[#ffffff] p-4 sm:p-5 space-y-4")
  root.setAttribute("data-testid", "verdict-1-0-banner")
  if (!v) return root

  const badgeCls =
    v.verdict === "AUDIT_V097_PASS" || v.verdict === "AUDIT_V096_PASS"
      ? "px-2.5 py-1 rounded font-mono text-xs font-bold bg-[#14593f] text-[#ffffff]"
      : "px-2.5 py-1 rounded font-mono text-xs font-bold bg-[#9e352b] text-[#ffffff]"

  root.append(
    node(
      "div",
      "flex flex-wrap items-center justify-between gap-2",
      node(
        "div",
        "flex flex-wrap items-center gap-2.5",
        node("span", badgeCls, `PRE-1.0 AUDIT: ${v.verdict}`),
        node(
          "span",
          "font-mono text-xs font-semibold text-[#171a1c]",
          `SUNDOG v${v.kernel_version} · .5 / 1.5 HARNESS KERNEL (IN-PROCESS TSC)`
        )
      ),
      node(
        "span",
        "font-mono text-[10.5px] text-[#52585e]",
        `Adversarial Judge: ${v.adversary_judge_model} · conf ${Math.round(v.confidence * 100)}% · sha256:${v.frozen_verdict_prompt_sha256.slice(0, 10)}`
      )
    ),
    node("p", "text-xs sm:text-sm text-[#2c3136] leading-snug font-medium", v.headline)
  )

  const cards = node("div", "grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-xs")

  const cardA = node("div", "p-3 rounded bg-[#faf9f6] border border-[#cfd2c9] space-y-1.5")
  cardA.append(
    node("div", "text-[10px] font-semibold uppercase tracking-[0.06em] text-[#f38020]", "TRIAL A · MULTI-MODEL KERNEL LIFT"),
    ...v.trialA.models.map((m) =>
      node(
        "div",
        "flex items-center justify-between gap-2 text-[11px]",
        node("span", "truncate text-[#171a1c] font-semibold", m.model.split("/").pop() || m.model),
        node(
          "span",
          "text-[#14593f] shrink-0",
          `${m.sundogPassed}/${m.totalTasks} vs ${m.rawPassed}/${m.totalTasks} (+${m.liftPts} pts)`
        )
      )
    )
  )

  const bPct = Math.round(v.trialB.sundogWinRate * 100)
  const brPct = Math.round(v.trialB.rawWinRate * 100)
  const cardB = node(
    "div",
    "p-3 rounded bg-[#faf9f6] border border-[#cfd2c9] space-y-1.5",
    node("div", "text-[10px] font-semibold uppercase tracking-[0.06em] text-[#f38020]", "TRIAL B · ON-THE-SPOT BLIND TASKS"),
    node("div", "text-lg font-bold text-[#14593f]", `${v.trialB.sundogPassed}/${v.trialB.totalTasks} (${bPct}%)`),
    node("div", "text-[11px] text-[#52585e]", `vs Raw ${v.trialB.rawPassed}/${v.trialB.totalTasks} (${brPct}%) · ${v.trialB.headToHeadWins}–${v.trialB.headToHeadLosses} H2H`),
    node("div", "text-[10px] text-[#70777e]", "32 unseen tasks generated blind + graded by tsc / JSONC / guard")
  )

  const cPct = Math.round(v.trialC.sundogSurvivalRate * 100)
  const crPct = Math.round(v.trialC.rawSurvivalRate * 100)
  const shPct = Math.round(v.trialC.sundogHallucinationRate * 100)
  const rhPct = Math.round(v.trialC.rawHallucinationRate * 100)
  const cardC = node(
    "div",
    "p-3 rounded bg-[#faf9f6] border border-[#cfd2c9] space-y-1.5",
    node("div", "text-[10px] font-semibold uppercase tracking-[0.06em] text-[#f38020]", "TRIAL C · ADVERSARY KILL BENCHMARK"),
    node("div", "text-lg font-bold text-[#14593f]", `${v.trialC.sundogPassed}/${v.trialC.totalTasks} (${cPct}%) · ${shPct}% halluc.`),
    node("div", "text-[11px] text-[#52585e]", `vs Raw ${v.trialC.rawPassed}/${v.trialC.totalTasks} (${crPct}%) · ${rhPct}% halluc.`),
    node("div", "text-[10px] text-[#70777e]", "4 attack vectors: prompt-only, frontier collapse, API traps, state flips")
  )

  cards.append(cardA, cardB, cardC)
  root.append(cards)
  return root
}
