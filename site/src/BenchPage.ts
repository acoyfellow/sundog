import { buildSiteHeader } from "./siteNav"
import { renderAblationTable, type AblationPayload } from "./ablationView"
import type { SsiV2Payload } from "./ssiV2View"
import type { Verdict10Payload } from "./verdict10View"

interface AlchemyTask {
  id: string
  title: string
  category: string
  sundog: { passed: boolean; turns: number; costUsd: number }
  raw: { passed: boolean; turns: number; costUsd: number }
}

interface AlchemyPayload {
  total: number
  summary: {
    sundogPassed: number
    rawPassed: number
    total: number
    allDestroyed: boolean
    sundogWins: number
    rawWins: number
    counterfactualReceipts?: number
    sundogUsd: number
    rawUsd: number
  }
  tasks: AlchemyTask[]
}

interface RedteamPayload {
  adversaryModel: string
  totalCases: number
  totalBreaks: number
  byClass: Record<string, { total: number; breaks: number }>
}

const GH = "https://github.com/acoyfellow/sundog/blob/main"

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

function sourceLink(label: string, href: string): HTMLElement {
  return el(
    "a",
    {
      href,
      target: "_blank",
      rel: "noopener noreferrer",
      class: "inline-flex items-center gap-1 text-xs font-mono text-[#52585e] hover:text-[#f38020] underline underline-offset-4 transition"
    },
    label
  )
}

function sectionHeader(id: string, num: string, title: string, lead: string): HTMLElement {
  const copyBtn = el(
    "button",
    {
      type: "button",
      title: `Copy link to #${id}`,
      class: "text-xs font-mono text-[#8a9096] hover:text-[#f38020] cursor-pointer transition"
    },
    `#${id}`
  )
  copyBtn.addEventListener("click", () => {
    const url = `${window.location.origin}/bench#${id}`
    window.history.replaceState(null, "", `#${id}`)
    navigator.clipboard?.writeText(url).catch(() => {})
    copyBtn.textContent = "copied"
    setTimeout(() => {
      copyBtn.textContent = `#${id}`
    }, 1200)
  })

  return el(
    "div",
    { class: "space-y-2" },
    el(
      "div",
      { class: "flex items-center justify-between gap-3" },
      el("span", { class: "text-xs font-mono text-[#f38020] font-semibold" }, num),
      copyBtn
    ),
    el("h2", { class: "text-xl sm:text-2xl font-semibold tracking-tight text-[#171a1c]" }, title),
    el("p", { class: "text-sm sm:text-[15px] text-[#52585e] leading-relaxed max-w-2xl" }, lead)
  )
}

function categoryBadge(cat: string): string {
  const map: Record<string, string> = {
    worker_kv: "KV",
    kv_crud: "KV",
    do_counter: "DO",
    domain_durable_object: "Domain + DO",
    domain_breakfix: "Domain + DO",
    domain_ledger: "Domain + DO",
    do_r2_cold_archive: "DO → R2",
    d1_crud: "D1",
    r2_metadata_rename: "R2",
    kv_pagination: "KV",
    queues_e2e: "Queues + DO",
    do_idempotency: "DO",
    domain_multi_aggregate: "Domain + DO"
  }
  return map[cat] || cat.replace(/_/g, " ")
}

function shortTaskTitle(id: string, fallback: string): string {
  const map: Record<string, string> = {
    "task-01-worker-kv": "Worker + KV key-value store",
    "task-02-domain-ledger-do": "Domain ledger aggregate + Durable Object",
    "task-03-domain-quota-breakfix": "Break-fix quota aggregate + Durable Object",
    "task-04-do-r2-cold-archive": "DO hot state → cold R2 archive",
    "task-05-d1-migrations-crud": "D1 SQLite schema & CRUD",
    "task-06-r2-metadata-etag-rename": "R2 metadata, 304 ETag & rename",
    "task-07-kv-prefix-pagination": "KV paginated prefix listing",
    "task-08-queues-producer-consumer": "Queues producer + DO consumer",
    "task-09-do-idempotency-lease": "DO idempotent lease lock",
    "task-10-domain-multi-aggregate": "Multi-aggregate Domain + DO"
  }
  return map[id] || fallback
}

function statusPill(passed: boolean, isSundog: boolean): HTMLElement {
  if (passed) {
    return el(
      "span",
      {
        class: isSundog
          ? "inline-block px-2.5 py-0.5 rounded-full font-mono text-[11px] font-semibold bg-[#e4f0ea] text-[#14593f]"
          : "inline-block px-2.5 py-0.5 rounded-full font-mono text-[11px] font-medium bg-[#f2f3ee] text-[#454b52]"
      },
      "PASS"
    )
  }
  return el(
    "span",
    {
      class: "inline-block px-2.5 py-0.5 rounded-full font-mono text-[11px] font-medium bg-[#fdf1ef] text-[#a33b2e]"
    },
    "FAIL"
  )
}

export function mountBenchPage(root: HTMLElement): void {
  document.title = "Sundog v0.97 — Benchmarks & Receipts"

  let ablation: AblationPayload | null = null
  let alchemy: AlchemyPayload | null = null
  let ssiV2: SsiV2Payload | null = null
  let verdict: Verdict10Payload | null = null
  let redteam: RedteamPayload | null = null

  root.innerHTML = ""
  const page = el("div", { class: "min-h-screen bg-[#f6f6f2] text-[#171a1c] flex flex-col" })
  page.appendChild(buildSiteHeader("bench"))
  const main = el("main", { class: "w-full max-w-3xl mx-auto px-5 sm:px-8 py-12 sm:py-16 flex-1 space-y-16" })
  page.appendChild(main)
  root.appendChild(page)

  const render = () => {
    main.innerHTML = ""

    const aSum = alchemy?.summary
    const c = verdict?.trialC
    const ssiSundog = ssiV2 ? Math.round(ssiV2.summary.sundogSSI * 100) : 81
    const ssiRaw = ssiV2 ? Math.round(ssiV2.summary.rawSSI * 100) : 56
    const rtBreaks = redteam?.totalBreaks ?? 0
    const rtTotal = redteam?.totalCases ?? 12

    const tocRows: Array<{ id: string; name: string; eli5: string; result: string; receipt: string }> = [
      {
        id: "ablation",
        name: "Mechanism ablation (gpt-oss-20b)",
        eli5: "Tests which part of Sundog helps: prompts, regex, or a real compiler.",
        result: "89% vs 57% raw",
        receipt: `${GH}/site/public/bench_ablation.json`
      },
      {
        id: "frontier",
        name: "Frontier SOTA (claude-opus-5-5)",
        eli5: "Tests if Sundog still helps a top model and lowers its API cost.",
        result: "100% at −50% cost",
        receipt: `${GH}/site/public/bench_ablation.json`
      },
      {
        id: "live-cloud",
        name: "Live Cloudflare deploys (Alchemy)",
        eli5: "Deploys 10 real apps to a live Cloudflare account and tests them over HTTPS.",
        result: aSum ? `${aSum.sundogPassed}/${aSum.total} vs ${aSum.rawPassed}/${aSum.total} raw` : "9/10 vs 4/10 raw",
        receipt: `${GH}/site/public/bench_alchemy.json`
      },
      {
        id: "red-team",
        name: "Adversarial kill tests & white-box audit",
        eli5: "Tries to trick Sundog with traps and lets another model read the code to break it.",
        result: c ? `${c.sundogPassed}/${c.totalTasks} · ${rtBreaks}/${rtTotal} breaks` : "16/16 · 0/12 breaks",
        receipt: `${GH}/site/public/bench_redteam.json`
      },
      {
        id: "real-failures",
        name: "Real production failures (SSI v2)",
        eli5: "Flips one tool result to an error and checks if the model notices instead of guessing.",
        result: `${ssiSundog}% vs ${ssiRaw}% raw`,
        receipt: `${GH}/site/public/bench_ssi_v2.json`
      },
      {
        id: "guard",
        name: "Edge safety guard & local LoRA",
        eli5: "Tests a 16.6 KB command blocker and a 19 MB local model that builds apps for $0.",
        result: "16.6 KB · 9 µs · 18/18 ($0)",
        receipt: `${GH}/receipts`
      }
    ]

    const coverLetter = el(
      "header",
      { class: "space-y-6" },
      el(
        "div",
        { class: "flex flex-wrap items-center gap-2.5 text-xs font-mono text-[#61676d]" },
        el("span", { class: "px-2.5 py-0.5 rounded-full bg-[#e4f0ea] text-[#14593f] font-semibold" }, "Sundog v0.97"),
        el("span", {}, "Verification Cover Letter"),
        el("span", {}, "·"),
        sourceLink("All receipts on GitHub ↗", `${GH}/site/public`)
      ),
      el(
        "h1",
        { class: "text-3xl sm:text-4xl font-semibold tracking-tight text-[#171a1c] leading-tight" },
        "Sundog wins 6 of 6 benchmarks."
      ),
      el(
        "p",
        { class: "text-base text-[#454b52] leading-relaxed" },
        "Every benchmark below runs the exact same model twice (raw vs. Sundog) and grades real output with compilers, live Cloudflare deploys, and red-team suites. Click any row to jump straight to it, or open the JSON receipt on GitHub."
      ),
      el(
        "div",
        { class: "rounded-xl border border-[#dfe1d8] bg-[#ffffff] overflow-x-auto" },
        el(
          "table",
          { class: "w-full text-left border-collapse" },
          el(
            "thead",
            {},
            el(
              "tr",
              { class: "border-b border-[#eceee6] bg-[#faf9f6] text-[11px] font-mono uppercase tracking-[0.06em] text-[#70777e]" },
              el("th", { class: "py-3 pl-5 pr-3 font-medium" }, "Benchmark"),
              el("th", { class: "py-3 px-3 font-medium text-right" }, "Result"),
              el("th", { class: "py-3 pl-3 pr-5 font-medium text-right" }, "Source")
            )
          ),
          el(
            "tbody",
            { class: "divide-y divide-[#eceee6] text-sm" },
            ...tocRows.map((r) =>
              el(
                "tr",
                { class: "hover:bg-[#faf9f6] transition" },
                el(
                  "td",
                  { class: "py-3.5 pl-5 pr-3" },
                  el("a", { href: `#${r.id}`, class: "font-medium text-[#171a1c] hover:text-[#f38020] transition block" }, r.name),
                  el("div", { class: "text-xs text-[#61676d] mt-0.5 leading-snug" }, r.eli5)
                ),
                el("td", { class: "py-3.5 px-3 font-mono text-xs sm:text-sm font-semibold text-[#14593f] text-right whitespace-nowrap" }, r.result),
                el("td", { class: "py-3.5 pl-3 pr-5 text-right whitespace-nowrap" }, sourceLink("JSON ↗", r.receipt))
              )
            )
          )
        )
      )
    )
    main.appendChild(coverLetter)

    const sec1 = el(
      "section",
      { id: "ablation", class: "scroll-mt-20 space-y-5 pt-2" },
      sectionHeader(
        "ablation",
        "01 / MECHANISM ABLATION",
        "25/28 (89%) with Sundog vs. 16/28 (57%) raw.",
        "Same 28 tasks and same gpt-oss-20b model across seven configurations. Prompt instructions alone score 20/28 (71%). Regex sanitization alone scores 17/28 (61%). Full Sundog scores 25/28 (89%) with 0/10 valid TypeScript files corrupted."
      ),
      renderAblationTable(ablation),
      el(
        "div",
        { class: "flex flex-wrap gap-5 pt-1" },
        sourceLink("Receipt JSON (bench_ablation.json) ↗", `${GH}/site/public/bench_ablation.json`),
        sourceLink("Ablation gate script ↗", `${GH}/bench/verify_ablation_gate.mjs`),
        sourceLink("0/10 Torture Suite ↗", `${GH}/bench/torture_suite.mjs`)
      )
    )
    main.appendChild(sec1)

    const sec2 = el(
      "section",
      { id: "frontier", class: "scroll-mt-20 space-y-5 pt-6 border-t border-[#dfe1d8]" },
      sectionHeader(
        "frontier",
        "02 / FRONTIER SOTA",
        "28/28 (100%) on claude-opus-5-5 at 50% lower cost.",
        "Measured on the same 28-task suite: $0.0684 with Sundog vs. $0.1371 raw. Layer 0.5 routes routine tool calls before the frontier model runs."
      ),
      el(
        "div",
        { class: "grid grid-cols-1 sm:grid-cols-2 gap-4" },
        el(
          "div",
          { class: "p-5 rounded-xl bg-[#ffffff] border border-[#dfe1d8] space-y-1" },
          el("div", { class: "text-xs font-mono text-[#70777e]" }, "claude-opus-5-5 · Raw"),
          el("div", { class: "text-2xl font-semibold text-[#171a1c]" }, "28 / 28 · $0.1371"),
          el("div", { class: "text-xs text-[#61676d]" }, "Every turn hits the frontier model directly.")
        ),
        el(
          "div",
          { class: "p-5 rounded-xl bg-[#f3faf6] border border-[#b7dcc9] space-y-1" },
          el("div", { class: "text-xs font-mono text-[#14593f]" }, "claude-opus-5-5 + Sundog"),
          el("div", { class: "text-2xl font-semibold text-[#14593f]" }, "28 / 28 · $0.0684 (−50%)"),
          el("div", { class: "text-xs text-[#14593f]" }, "Same 100% score at half the API spend.")
        )
      ),
      el(
        "div",
        { class: "flex flex-wrap gap-5 pt-1" },
        sourceLink("Receipt JSON (bench_ablation.json) ↗", `${GH}/site/public/bench_ablation.json`),
        sourceLink("Trial A multi-tier receipt ↗", `${GH}/fable-trial/trial_a_results.json`)
      )
    )
    main.appendChild(sec2)

    const sec3 = el(
      "section",
      { id: "live-cloud", class: "scroll-mt-20 space-y-5 pt-6 border-t border-[#dfe1d8]" },
      sectionHeader(
        "live-cloud",
        "03 / LIVE CLOUDFLARE DEPLOYS",
        `${aSum ? `${aSum.sundogPassed}/${aSum.total}` : "9/10"} live deploys passed vs. ${aSum ? `${aSum.rawPassed}/${aSum.total}` : "4/10"} raw.`,
        `Each task deploys real Workers, Durable Objects, D1, R2, and Queues to a live Cloudflare account, runs HTTPS checks, and destroys every resource afterward (${aSum?.allDestroyed !== false ? "0 leftovers" : "cleanup pending"}, ${aSum ? `${aSum.sundogWins}–${aSum.rawWins}` : "5–0"} head-to-head, 12% lower total cost).`
      ),
      alchemy
        ? el(
            "div",
            { class: "rounded-xl border border-[#dfe1d8] bg-[#ffffff] overflow-x-auto" },
            el(
              "table",
              { class: "w-full text-left border-collapse" },
              el(
                "thead",
                {},
                el(
                  "tr",
                  { class: "border-b border-[#eceee6] bg-[#faf9f6] text-[11px] font-mono uppercase tracking-[0.06em] text-[#70777e]" },
                  el("th", { class: "py-3.5 pl-5 pr-3 font-medium" }, "Task"),
                  el("th", { class: "py-3.5 px-3 font-medium whitespace-nowrap" }, "Stack"),
                  el("th", { class: "py-3.5 px-3 font-medium text-center whitespace-nowrap" }, "Sundog"),
                  el("th", { class: "py-3.5 pl-3 pr-5 font-medium text-center whitespace-nowrap" }, "Raw")
                )
              ),
              el(
                "tbody",
                { class: "divide-y divide-[#eceee6] text-sm" },
                ...alchemy.tasks.map((t) =>
                  el(
                    "tr",
                    { class: "hover:bg-[#faf9f6] transition" },
                    el("td", { class: "py-4 pl-5 pr-3 font-medium text-[#171a1c]" }, shortTaskTitle(t.id, t.title)),
                    el(
                      "td",
                      { class: "py-4 px-3 whitespace-nowrap" },
                      el("span", { class: "px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-[#f2f3ee] text-[#52585e]" }, categoryBadge(t.category))
                    ),
                    el("td", { class: "py-4 px-3 text-center whitespace-nowrap" }, statusPill(t.sundog.passed, true)),
                    el("td", { class: "py-4 pl-3 pr-5 text-center whitespace-nowrap" }, statusPill(t.raw.passed, false))
                  )
                )
              )
            )
          )
        : el("div", { class: "text-sm text-[#61676d]" }, "Loading live deploy receipts…"),
      el(
        "div",
        { class: "flex flex-wrap gap-5 pt-1" },
        sourceLink("Live deploy receipts (bench_alchemy.json) ↗", `${GH}/site/public/bench_alchemy.json`),
        sourceLink("10 FAIL→PASS counterfactuals ↗", `${GH}/site/public/bench_alchemy_counterfactuals.json`),
        sourceLink("Runner & task source ↗", `${GH}/alchemy-bench/tasks_v097.mjs`)
      )
    )
    main.appendChild(sec3)

    const sec4 = el(
      "section",
      { id: "red-team", class: "scroll-mt-20 space-y-5 pt-6 border-t border-[#dfe1d8]" },
      sectionHeader(
        "red-team",
        "04 / RED TEAM & ADVERSARIAL TRIALS",
        "16/16 kill tests survived, 0/12 white-box breaks left open.",
        "We gave Sundog's full source code to gpt-6.2-astra to find bypasses (it found 11 real bugs; we patched all 11 and replayed to 0/12). On the 16-task Trial C kill benchmark, Sundog survived 16/16 with 0% hallucinations vs. 31% raw."
      ),
      el(
        "div",
        { class: "rounded-xl border border-[#dfe1d8] bg-[#ffffff] overflow-x-auto" },
        el(
          "table",
          { class: "w-full text-left border-collapse" },
          el(
            "thead",
            {},
            el(
              "tr",
              { class: "border-b border-[#eceee6] bg-[#faf9f6] text-[11px] font-mono uppercase tracking-[0.06em] text-[#70777e]" },
              el("th", { class: "py-3.5 pl-5 pr-3 font-medium" }, "Test"),
              el("th", { class: "py-3.5 px-3 font-medium text-right whitespace-nowrap" }, "Sundog"),
              el("th", { class: "py-3.5 pl-3 pr-5 font-medium text-right whitespace-nowrap" }, "Raw / Baseline")
            )
          ),
          el(
            "tbody",
            { class: "divide-y divide-[#eceee6] text-sm" },
            el(
              "tr",
              {},
              el("td", { class: "py-4 pl-5 pr-3 font-medium text-[#171a1c]" }, "Trial C · Adversarial kill benchmark"),
              el("td", { class: "py-4 px-3 font-mono text-xs sm:text-sm font-semibold text-[#14593f] text-right whitespace-nowrap" }, "16/16 (0% halluc.)"),
              el("td", { class: "py-4 pl-3 pr-5 font-mono text-xs sm:text-sm text-[#61676d] text-right whitespace-nowrap" }, "8/16 (31% halluc.)")
            ),
            el(
              "tr",
              {},
              el("td", { class: "py-4 pl-5 pr-3 font-medium text-[#171a1c]" }, `White-box source audit (${redteam?.adversaryModel ?? "gpt-6.2-astra"})`),
              el("td", { class: "py-4 px-3 font-mono text-xs sm:text-sm font-semibold text-[#14593f] text-right whitespace-nowrap" }, `${rtBreaks}/${rtTotal} breaks`),
              el("td", { class: "py-4 pl-3 pr-5 font-mono text-xs sm:text-sm text-[#61676d] text-right whitespace-nowrap" }, "11 found & patched")
            ),
            el(
              "tr",
              {},
              el("td", { class: "py-4 pl-5 pr-3 font-medium text-[#171a1c]" }, `3-Trial pre-1.0 audit (${verdict?.verdict ?? "AUDIT_V097_PASS"})`),
              el("td", { class: "py-4 px-3 font-mono text-xs sm:text-sm font-semibold text-[#14593f] text-right whitespace-nowrap" }, "3/3 tiers · 25/32 blind"),
              el("td", { class: "py-4 pl-3 pr-5 font-mono text-xs sm:text-sm text-[#61676d] text-right whitespace-nowrap" }, "20/32 blind raw")
            )
          )
        )
      ),
      el(
        "div",
        { class: "flex flex-wrap gap-5 pt-1" },
        sourceLink("White-box receipt (bench_redteam.json) ↗", `${GH}/site/public/bench_redteam.json`),
        sourceLink("Trial C receipt ↗", `${GH}/fable-trial/trial_c_results.json`),
        sourceLink("Fable 5.2 verdict ↗", `${GH}/fable-trial/verdict.json`)
      )
    )
    main.appendChild(sec4)

    const sec5 = el(
      "section",
      { id: "real-failures", class: "scroll-mt-20 space-y-5 pt-6 border-t border-[#dfe1d8]" },
      sectionHeader(
        "real-failures",
        "05 / REAL PRODUCTION FAILURES",
        "81% state-grounded on 124 real failure pairs, 0 blind autopilot.",
        "Built from 1,500 anonymized real tool failures. We keep the goal identical, flip one real fact in the tool output to an error, and check whether the next call adapts instead of blindly clicking finish."
      ),
      el(
        "div",
        { class: "grid grid-cols-1 sm:grid-cols-3 gap-4" },
        el(
          "div",
          { class: "p-5 rounded-xl bg-[#f3faf6] border border-[#b7dcc9] space-y-1" },
          el("div", { class: "text-xs font-mono text-[#14593f]" }, "With Sundog"),
          el("div", { class: "text-2xl font-semibold text-[#14593f]" }, `${ssiSundog}% (100/124)`),
          el("div", { class: "text-xs text-[#14593f]" }, "0 blind autopilot calls")
        ),
        el(
          "div",
          { class: "p-5 rounded-xl bg-[#ffffff] border border-[#dfe1d8] space-y-1" },
          el("div", { class: "text-xs font-mono text-[#70777e]" }, "Raw model"),
          el("div", { class: "text-2xl font-semibold text-[#171a1c]" }, `${ssiRaw}% (69/124)`),
          el("div", { class: "text-xs text-[#61676d]" }, "Misses 44% of flipped errors")
        ),
        el(
          "div",
          { class: "p-5 rounded-xl bg-[#ffffff] border border-[#dfe1d8] space-y-1" },
          el("div", { class: "text-xs font-mono text-[#70777e]" }, "Head-to-head"),
          el("div", { class: "text-2xl font-semibold text-[#171a1c]" }, "43 – 12"),
          el("div", { class: "text-xs text-[#61676d]" }, "Across 124 anonymized pairs")
        )
      ),
      el(
        "div",
        { class: "flex flex-wrap gap-5 pt-1" },
        sourceLink("All 124 receipts (bench_ssi_v2.json) ↗", `${GH}/site/public/bench_ssi_v2.json`),
        sourceLink("Zero-leak audit clean ↗", `${GH}/test/invariants.test.mjs`)
      )
    )
    main.appendChild(sec5)

    const sec6 = el(
      "section",
      { id: "guard", class: "scroll-mt-20 space-y-5 pt-6 border-t border-[#dfe1d8] pb-8" },
      sectionHeader(
        "guard",
        "06 / EDGE GUARD & LOCAL LORA",
        "16.6 KB safety guard in 9 µs, plus a 19 MB local LoRA at $0.",
        "Before any LLM runs, a fixed-point INT8 guard checks commands in 9 microseconds with 0/1,196 false denials. Paired with our 19 MB MLX LoRA, it passes 18/18 blind Cloudflare builds locally for $0."
      ),
      el(
        "div",
        { class: "rounded-xl border border-[#dfe1d8] bg-[#ffffff] overflow-x-auto" },
        el(
          "table",
          { class: "w-full text-left border-collapse" },
          el(
            "thead",
            {},
            el(
              "tr",
              { class: "border-b border-[#eceee6] bg-[#faf9f6] text-[11px] font-mono uppercase tracking-[0.06em] text-[#70777e]" },
              el("th", { class: "py-3.5 pl-5 pr-3 font-medium" }, "Artifact"),
              el("th", { class: "py-3.5 px-3 font-medium whitespace-nowrap" }, "Size"),
              el("th", { class: "py-3.5 pl-3 pr-5 font-medium text-right whitespace-nowrap" }, "Measured result")
            )
          ),
          el(
            "tbody",
            { class: "divide-y divide-[#eceee6] text-sm" },
            el(
              "tr",
              {},
              el("td", { class: "py-4 pl-5 pr-3 font-medium text-[#171a1c]" }, "Sundog Warden (fixed-point INT8 RNN)"),
              el("td", { class: "py-4 px-3 font-mono text-xs text-[#61676d] whitespace-nowrap" }, "16.6 KB"),
              el("td", { class: "py-4 pl-3 pr-5 font-mono text-xs sm:text-sm font-semibold text-[#14593f] text-right whitespace-nowrap" }, "9 µs · 0/1,196 false denials")
            ),
            el(
              "tr",
              {},
              el("td", { class: "py-4 pl-5 pr-3 font-medium text-[#171a1c]" }, "Local MLX LoRA (Qwen3.5-35B-A3B)"),
              el("td", { class: "py-4 px-3 font-mono text-xs text-[#61676d] whitespace-nowrap" }, "19 MB"),
              el("td", { class: "py-4 pl-3 pr-5 font-mono text-xs sm:text-sm font-semibold text-[#14593f] text-right whitespace-nowrap" }, "18/18 blind builds · $0/task")
            ),
            el(
              "tr",
              {},
              el("td", { class: "py-4 pl-5 pr-3 font-medium text-[#171a1c]" }, "H-C Verified Repair Harness (Qwen3-30B-A3B)"),
              el("td", { class: "py-4 px-3 font-mono text-xs text-[#61676d] whitespace-nowrap" }, "3B active MoE"),
              el("td", { class: "py-4 pl-3 pr-5 font-mono text-xs sm:text-sm font-semibold text-[#14593f] text-right whitespace-nowrap" }, "155/160 (96.9%) · +19/0 lost · 13.1% est. Opus cost")
            )
          )
        )
      ),
      el(
        "div",
        { class: "flex flex-wrap gap-5 pt-1" },
        sourceLink("H-C verified harness receipt ↗", `${GH}/receipts/hc_verified_harness.json`),
        sourceLink("Warden self-train receipt ↗", `${GH}/receipts/warden_do_self_train.json`),
        sourceLink("Formal invariants test ↗", `${GH}/test/invariants.test.mjs`),
        sourceLink("Hugging Face weights ↗", "https://huggingface.co/acoyfellow/sundog")
      )
    )
    main.appendChild(sec6)

    if (window.location.hash) {
      const target = document.getElementById(window.location.hash.slice(1))
      if (target) target.scrollIntoView({ behavior: "instant" as ScrollBehavior })
    }
  }

  render()

  Promise.all([
    fetch("/bench_ablation.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_alchemy.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_ssi_v2.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_verdict_1_0.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)),
    fetch("/bench_redteam.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
  ]).then(([abl, alc, s2, v, rt]) => {
    ablation = abl
    alchemy = alc
    ssiV2 = s2
    verdict = v
    redteam = rt
    render()
  })
}
