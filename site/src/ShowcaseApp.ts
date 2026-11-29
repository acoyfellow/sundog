import { Component, Head } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Layer, Schema } from "effect"
import {
  BenchmarksData,
  DropinTab,
  MatrixTab,
  SnippetsData,
  SuiteTab,
  Tier
} from "./domain"
import {
  CopySnippet,
  LoadSiteData,
  SeekVideo,
  ShowcaseMessage
} from "./commands"

export const ShowcaseModel = Schema.Struct({
  benchmarks: Schema.NullOr(BenchmarksData),
  snippets: Schema.NullOr(SnippetsData),
  suite: SuiteTab,
  matrix: MatrixTab,
  dropin: DropinTab,
  copied: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})
export type ShowcaseModel = typeof ShowcaseModel.Type

const INITIAL_MODEL: ShowcaseModel = {
  benchmarks: null,
  snippets: null,
  suite: "cf_cli",
  matrix: "cf_cli",
  dropin: "mlx",
  copied: false,
  error: null
}

const ShowcaseDef = Html.component({
  name: "ShowcaseApp",
  model: ShowcaseModel,
  message: ShowcaseMessage
})

const TIER_BADGE: Record<Tier, string> = {
  ours: "bg-orange-500/20 text-orange-300 border-orange-500/40",
  local_base: "bg-zinc-500/15 text-zinc-300 border-zinc-500/35",
  workers_ai: "bg-sky-500/15 text-sky-300 border-sky-500/40",
  frontier: "bg-violet-500/15 text-violet-300 border-violet-500/40",
  local_small: "bg-zinc-800 text-zinc-400 border-zinc-700"
}

const TIER_BAR: Record<Tier, string> = {
  ours: "bg-gradient-to-r from-[#f38020] to-[#ff9a42]",
  local_base: "bg-zinc-400",
  workers_ai: "bg-sky-400",
  frontier: "bg-violet-400",
  local_small: "bg-zinc-500"
}

const SUITE_TABS: ReadonlyArray<{ id: SuiteTab; label: string }> = [
  { id: "cf_cli", label: "Live cf CLI (12)" },
  { id: "blind_cfb", label: "Blind cf-build-bench (18)" },
  { id: "workers_micro", label: "Workers Micro (80)" },
  { id: "forge", label: "Forge MCP (100)" }
]

const MATRIX_TABS: ReadonlyArray<{ id: MatrixTab; label: string }> = [
  { id: "cf_cli", label: "cf-cli-bench (12)" },
  { id: "blind_cfb", label: "Blind cf-build-bench (18)" }
]

const DROPIN_TABS: ReadonlyArray<{ id: DropinTab; label: string }> = [
  { id: "mlx", label: "Apple Silicon MLX" },
  { id: "openai", label: "OpenAI API" },
  { id: "peft", label: "PEFT / Workers AI" },
  { id: "repro", label: "Reproduce" }
]

const CHAPTERS: ReadonlyArray<{ seconds: number; label: string }> = [
  { seconds: 0, label: "0:00 · Worker + Live Browser" },
  { seconds: 28, label: "0:28 · Live KV Writes + Cleanup" },
  { seconds: 58, label: "0:58 · Multi-Product Inspect" }
]

const LeaderboardTable = ShowcaseDef.fragment((h, model: ShowcaseModel) => {
  const data = model.benchmarks
  if (!data) {
    return h.div.class("p-8 text-sm text-zinc-400 font-mono").children("Loading benchmark receipts...")
  }

  if (model.suite === "cf_cli") {
    return h.table.class("w-full border-collapse text-sm").children(
      h.thead.children(
        h.tr.class("bg-[#191c24] text-[11px] font-mono uppercase tracking-wider text-zinc-400").children(
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Model"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Runtime"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Pass Rate"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Hallucination Rate"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Leftovers")
        )
      ),
      h.tbody.children(
        data.cf_cli.rows.map((r) =>
          h.tr
            .key(r.id)
            .class(
              "border-b border-zinc-800/80 last:border-b-0",
              r.tier === "ours" ? "bg-orange-500/[0.07]" : ""
            )
            .children(
              h.td.class("py-3 px-4 font-semibold text-zinc-100 whitespace-nowrap").children(r.label),
              h.td.class("py-3 px-4 whitespace-nowrap").children(
                h.span.class("inline-block font-mono text-[11px] px-2 py-0.5 rounded-full border", TIER_BADGE[r.tier]).children(r.where)
              ),
              h.td.class("py-3 px-4 min-w-[200px]").children(
                h.div.class("font-mono text-xs text-zinc-200").children(`${r.passed}/${r.total} (${r.pass_rate}%)`),
                h.div.class("mt-1.5 h-2 rounded-full bg-zinc-800 overflow-hidden").children(
                  h.div.class("h-full rounded-full", TIER_BAR[r.tier]).style({ width: `${r.pass_rate}%` })
                )
              ),
              h.td.class("py-3 px-4 whitespace-nowrap").children(
                h.span
                  .class(
                    "inline-block font-mono text-xs px-2 py-0.5 rounded-md",
                    r.hallucination_rate <= 25 ? "bg-emerald-500/15 text-emerald-400" : "bg-rose-500/15 text-rose-400"
                  )
                  .children(`${r.hallucination_rate}%`)
              ),
              h.td.class("py-3 px-4 whitespace-nowrap").children(
                h.span
                  .class(
                    "inline-block font-mono text-xs px-2 py-0.5 rounded-md",
                    r.leftovers === 0 ? "bg-emerald-500/15 text-emerald-400" : "bg-rose-500/15 text-rose-400"
                  )
                  .children(String(r.leftovers))
              )
            )
        )
      )
    )
  }

  if (model.suite === "blind_cfb") {
    return h.table.class("w-full border-collapse text-sm").children(
      h.thead.children(
        h.tr.class("bg-[#191c24] text-[11px] font-mono uppercase tracking-wider text-zinc-400").children(
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Model"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Runtime"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Full Blind Pass"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Strict tsc Pass"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Runtime Vitest")
        )
      ),
      h.tbody.children(
        data.blind_cfb.rows.map((r) =>
          h.tr
            .key(r.id)
            .class(
              "border-b border-zinc-800/80 last:border-b-0",
              r.tier === "ours" ? "bg-orange-500/[0.07]" : ""
            )
            .children(
              h.td.class("py-3 px-4 font-semibold text-zinc-100 whitespace-nowrap").children(r.label),
              h.td.class("py-3 px-4 whitespace-nowrap").children(
                h.span.class("inline-block font-mono text-[11px] px-2 py-0.5 rounded-full border", TIER_BADGE[r.tier]).children(r.where)
              ),
              h.td.class("py-3 px-4 min-w-[200px]").children(
                h.div.class("font-mono text-xs text-zinc-200").children(`${r.passed}/${r.total} (${r.pass_rate}%)`),
                h.div.class("mt-1.5 h-2 rounded-full bg-zinc-800 overflow-hidden").children(
                  h.div.class("h-full rounded-full", TIER_BAR[r.tier]).style({ width: `${r.pass_rate}%` })
                )
              ),
              h.td.class("py-3 px-4 whitespace-nowrap").children(
                h.span
                  .class(
                    "inline-block font-mono text-xs px-2 py-0.5 rounded-md",
                    r.tsc_rate >= 70 ? "bg-emerald-500/15 text-emerald-400" : "bg-zinc-800 text-zinc-300"
                  )
                  .children(`${r.tsc_passed}/${r.total} (${r.tsc_rate}%)`)
              ),
              h.td.class("py-3 px-4 font-mono text-xs text-zinc-300 whitespace-nowrap").children(`${r.runtime_passed}/${r.total}`)
            )
        )
      )
    )
  }

  if (model.suite === "workers_micro") {
    return h.table.class("w-full border-collapse text-sm").children(
      h.thead.children(
        h.tr.class("bg-[#191c24] text-[11px] font-mono uppercase tracking-wider text-zinc-400").children(
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Model"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Runtime"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("1-Shot (80)"),
          h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Turn-2 Repair (80)")
        )
      ),
      h.tbody.children(
        data.workers_micro.map((r) => {
          const p1 = Number(((r.t1_passed / r.total) * 100).toFixed(1))
          const p2 = r.t2_passed === null ? null : Number(((r.t2_passed / r.total) * 100).toFixed(1))
          return h.tr
            .key(r.id)
            .class(
              "border-b border-zinc-800/80 last:border-b-0",
              r.tier === "ours" ? "bg-orange-500/[0.07]" : ""
            )
            .children(
              h.td.class("py-3 px-4 font-semibold text-zinc-100 whitespace-nowrap").children(r.label),
              h.td.class("py-3 px-4 whitespace-nowrap").children(
                h.span.class("inline-block font-mono text-[11px] px-2 py-0.5 rounded-full border", TIER_BADGE[r.tier]).children(r.where)
              ),
              h.td.class("py-3 px-4 min-w-[180px]").children(
                h.div.class("font-mono text-xs text-zinc-200").children(`${r.t1_passed}/${r.total} (${p1}%)`),
                h.div.class("mt-1.5 h-2 rounded-full bg-zinc-800 overflow-hidden").children(
                  h.div.class("h-full rounded-full", TIER_BAR[r.tier]).style({ width: `${p1}%` })
                )
              ),
              h.td.class("py-3 px-4 min-w-[180px]").children(
                p2 === null
                  ? h.span.class("font-mono text-xs text-zinc-500").children("—")
                  : h.div.children(
                      h.div.class("font-mono text-xs text-zinc-200").children(`${r.t2_passed}/${r.total} (${p2}%)`),
                      h.div.class("mt-1.5 h-2 rounded-full bg-zinc-800 overflow-hidden").children(
                        h.div.class("h-full rounded-full", TIER_BAR[r.tier]).style({ width: `${p2}%` })
                      )
                    )
              )
            )
        })
      )
    )
  }

  const forgeRows = data.workers_micro.filter((r) => r.forge !== null)
  return h.table.class("w-full border-collapse text-sm").children(
    h.thead.children(
      h.tr.class("bg-[#191c24] text-[11px] font-mono uppercase tracking-wider text-zinc-400").children(
        h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Model"),
        h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Runtime"),
        h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Forge MCP Schema Match (100)")
      )
    ),
    h.tbody.children(
      forgeRows.map((r) =>
        h.tr
          .key(r.id)
          .class(
            "border-b border-zinc-800/80 last:border-b-0",
            r.tier === "ours" ? "bg-orange-500/[0.07]" : ""
          )
          .children(
            h.td.class("py-3 px-4 font-semibold text-zinc-100 whitespace-nowrap").children(r.label),
            h.td.class("py-3 px-4 whitespace-nowrap").children(
              h.span.class("inline-block font-mono text-[11px] px-2 py-0.5 rounded-full border", TIER_BADGE[r.tier]).children(r.where)
            ),
            h.td.class("py-3 px-4 min-w-[220px]").children(
              h.div.class("font-mono text-xs text-zinc-200").children(`${r.forge}/100 (${r.forge}%)`),
              h.div.class("mt-1.5 h-2 rounded-full bg-zinc-800 overflow-hidden").children(
                h.div.class("h-full rounded-full", TIER_BAR[r.tier]).style({ width: `${r.forge}%` })
              )
            )
          )
      )
    )
  )
})

const TaskMatrixTable = ShowcaseDef.fragment((h, model: ShowcaseModel) => {
  const data = model.benchmarks
  if (!data) return null
  const block = model.matrix === "cf_cli" ? data.cf_cli : data.blind_cfb
  const preferred =
    model.matrix === "cf_cli"
      ? ["B8_qwen35_35b_a3b", "cf35b_a3b_v3", "cf35b_a3b_v3_s150", "wai_gemma4_26b_a4b", "cf_gemma4_26b_v5", "cf_gemma4_26b_v2", "wai_qwen38_27b", "gpt-6.1-sol", "claude-opus-5-5"]
      : ["B8_qwen35_35b_a3b", "cf35b_a3b_v3", "cf35b_a3b_v3_s150", "gemma4_26b_qat4_base", "wai_gemma4_26b_a4b", "cf_gemma4_26b_v5", "cf_gemma4_26b_v1_s200", "cf_gemma4_26b_v1", "wai_qwen38_27b"]
  const cols = preferred.filter((id) => Boolean(block.matrix[id]))
  const labels = Object.fromEntries(block.rows.map((r) => [r.id, r.label]))

  return h.table.class("w-full border-collapse text-sm").children(
    h.thead.children(
      h.tr.class("bg-[#191c24] text-[11px] font-mono uppercase tracking-wider text-zinc-400").children(
        h.th.class("py-3 px-4 text-left border-b border-zinc-800").children("Task"),
        cols.map((cid) =>
          h.th.key(cid).class("py-3 px-4 text-left border-b border-zinc-800 whitespace-nowrap").children(labels[cid] ?? cid)
        )
      )
    ),
    h.tbody.children(
      block.tasks.map((tid) => {
        const basePass = Boolean(block.matrix["B8_qwen35_35b_a3b"]?.[tid]?.passed)
        return h.tr.key(tid).class("border-b border-zinc-800/80 last:border-b-0").children(
          h.td.class("py-2.5 px-4 font-mono text-xs text-zinc-300 whitespace-nowrap").children(tid),
          cols.map((cid) => {
            const cell = block.matrix[cid]?.[tid]
            if (!cell) {
              return h.td.key(cid).class("py-2.5 px-4").children(h.span.class("font-mono text-xs text-zinc-500").children("—"))
            }
            if ((cid === "cf35b_a3b_v3" || cid === "cf35b_a3b_v3_s150" || cid === "cf_gemma4_26b_v1" || cid === "cf_gemma4_26b_v1_s200" || cid === "cf_gemma4_26b_v2" || cid === "cf_gemma4_26b_v3_think" || cid === "cf_gemma4_26b_v4_think" || cid === "cf_gemma4_26b_v5") && cell.passed && !basePass) {
              return h.td.key(cid).class("py-2.5 px-4 whitespace-nowrap").children(
                h.span.class("inline-block font-mono text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-500/25 text-emerald-300 border border-emerald-500/50").children("FLIP PASS")
              )
            }
            const extra = model.matrix === "blind_cfb" && !cell.passed && cell.tsc ? " (tsc✓)" : ""
            return h.td.key(cid).class("py-2.5 px-4 whitespace-nowrap").children(
              h.span
                .class(
                  "inline-block font-mono text-[11px] px-2 py-0.5 rounded-md",
                  cell.passed ? "bg-emerald-500/15 text-emerald-400" : "bg-rose-500/15 text-rose-400"
                )
                .children(`${cell.passed ? "PASS" : "FAIL"}${extra}`)
            )
          })
        )
      })
    )
  )
})

const ShowcaseAppBase = ShowcaseDef.make({
  init: ($) => $.set(INITIAL_MODEL).run(LoadSiteData.make({})),

  head: () => [Head.title("Sundog · Local Cloudflare Models & Zero-Mock Benchmarks")],

  update: {
    LoadedData: ($, { benchmarks, snippets }) => $.evolve({ benchmarks, snippets, error: null }),
    FailedLoad: ($, { error }) => $.evolve({ error }),
    SelectedSuite: ($, { suite }) => $.evolve({ suite }),
    SelectedMatrix: ($, { matrix }) => $.evolve({ matrix }),
    SelectedDropin: ($, { dropin }) => $.evolve({ dropin, copied: false }),
    RequestedCopy: ($, { text }) => $.run(CopySnippet.make({ text })),
    CopiedSnippet: ($) => $.evolve({ copied: true }),
    ResetCopyBadge: ($) => $.evolve({ copied: false }),
    RequestedSeek: ($, { seconds }) => $.run(SeekVideo.make({ seconds })),
    SeekCompleted: ($) => $
  },

  view: (h, model) => {
    const activeSnippet = model.snippets?.[model.dropin] ?? { title: "Loading...", code: "" }

    return h.div.class("min-h-screen text-zinc-100").children(
      h.header.class("sticky top-0 z-20 backdrop-blur-md bg-[#0c0d10]/85 border-b border-zinc-800/90").children(
        h.div.class("max-w-6xl mx-auto px-6 py-3 flex items-center justify-between gap-4 flex-wrap").children(
          h.div.class("flex items-center gap-2.5 whitespace-nowrap").children(
            h.span.class("w-2.5 h-2.5 rounded-full bg-[#f38020] shadow-[0_0_12px_rgba(243,128,32,0.85)]"),
            h.span.class("font-bold tracking-tight text-base text-white").children("Sundog"),
            h.span.class("font-mono text-[11px] px-2.5 py-0.5 rounded-full bg-orange-500/15 text-orange-300 border border-orange-500/35").children("v0.2 & v0.3 · 19–28 MB LoRA")
          ),
          h.nav.class("flex items-center gap-5 flex-wrap text-sm").children(
            h.a.attr("href", "#demo").class("text-zinc-400 hover:text-white transition whitespace-nowrap").children("Live Demo"),
            h.a.attr("href", "#benchmarks").class("text-zinc-400 hover:text-white transition whitespace-nowrap").children("Benchmarks"),
            h.a.attr("href", "#matrix").class("text-zinc-400 hover:text-white transition whitespace-nowrap").children("Task Diff"),
            h.a.attr("href", "#dropin").class("text-zinc-400 hover:text-white transition whitespace-nowrap").children("Drop-In Setup"),
            h.a.attr("href", "#methodology").class("text-zinc-400 hover:text-white transition whitespace-nowrap").children("Methodology")
          )
        )
      ),

      h.main.class("max-w-6xl mx-auto px-6").children(
        model.error &&
          h.div.class("mt-6 p-4 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-300 text-sm font-mono").children(
            `Error loading receipts: ${model.error}`
          ),

        h.section.class("pt-14 pb-10").children(
          h.div.class("font-mono text-xs uppercase tracking-widest text-orange-400 mb-3").children(
            "100% LOCAL ON APPLE SILICON · ZERO CLOUD LLM · CODE-GRADED RECEIPTS"
          ),
          h.h1.class("text-3xl sm:text-5xl font-extrabold tracking-tight leading-[1.08] max-w-3xl text-white").children(
            "Sundog: ",
            h.span.class("text-[#f38020]").children("19–28 MB"),
            " local adapters that rival frontier cloud models on Cloudflare."
          ),
          h.p.class("mt-4 text-zinc-400 text-base sm:text-lg max-w-3xl leading-relaxed").children(
            "Trained on verified cf CLI traces across 22+ Cloudflare products and strict TypeScript Workers builds. Every benchmark runs real wrangler, real tsc --strict, real vitest, and live Cloudflare accounts with guaranteed 0 leftovers. No mocks. No LLM-as-judge."
          ),
          h.div.class("mt-6 flex flex-wrap gap-3").children(
            h.a.attr("href", "#demo").class("px-4 py-2.5 rounded-lg bg-[#f38020] hover:bg-[#ff9a42] text-zinc-950 font-semibold text-sm transition").children("Watch Live Demo"),
            h.a.attr("href", "#benchmarks").class("px-4 py-2.5 rounded-lg bg-[#13151b] hover:border-orange-500/60 border border-zinc-800 text-zinc-100 font-semibold text-sm transition").children("Inspect 4-Suite Receipts"),
            h.a.attr("href", "#dropin").class("px-4 py-2.5 rounded-lg bg-[#13151b] hover:border-orange-500/60 border border-zinc-800 text-zinc-100 font-semibold text-sm transition").children("1-Command Drop-In")
          ),
          h.div.class("mt-8 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5").children(
            h.article.class("rounded-xl bg-[#13151b] border border-zinc-800 p-4").children(
              h.div.class("font-mono text-[11px] text-zinc-400 tracking-wider").children("LIVE cf CLI (12 TASKS)"),
              h.div.class("mt-1 text-3xl font-extrabold text-[#f38020] tracking-tight").children("10/12 ", h.span.class("text-base font-semibold text-zinc-400").children("83.3%")),
              h.div.class("mt-1 text-xs text-zinc-400").children("Sundog 0.2 · +33.3 pts vs base · 0 leftovers")
            ),
            h.article.class("rounded-xl bg-[#13151b] border border-zinc-800 p-4").children(
              h.div.class("font-mono text-[11px] text-zinc-400 tracking-wider").children("WORKERS TURN-2 (80 TASKS)"),
              h.div.class("mt-1 text-3xl font-extrabold text-emerald-400 tracking-tight").children("61/80 ", h.span.class("text-base font-semibold text-zinc-400").children("76.3%")),
              h.div.class("mt-1 text-xs text-zinc-400").children("Sundog 0.3 · all-time record · 0 empties")
            ),
            h.article.class("rounded-xl bg-[#13151b] border border-zinc-800 p-4").children(
              h.div.class("font-mono text-[11px] text-zinc-400 tracking-wider").children("BLIND cf-build-bench (18)"),
              h.div.class("mt-1 text-3xl font-extrabold text-[#f38020] tracking-tight").children("8/18 ", h.span.class("text-base font-semibold text-zinc-400").children("44.4%")),
              h.div.class("mt-1 text-xs text-zinc-400").children("Sundog 0.3-alpha · 13/18 strict tsc on 0.2")
            ),
            h.article.class("rounded-xl bg-[#13151b] border border-zinc-800 p-4").children(
              h.div.class("font-mono text-[11px] text-zinc-400 tracking-wider").children("FORGE MCP SCHEMA (100)"),
              h.div.class("mt-1 text-3xl font-extrabold text-white tracking-tight").children("99/100 ", h.span.class("text-base font-semibold text-zinc-400").children("99.0%")),
              h.div.class("mt-1 text-xs text-zinc-400").children("Sundog 0.3-beta · 19–38 MB LoRA adapters")
            )
          )
        ),

        h.section.attr("id", "demo").class("py-12 border-t border-zinc-800/90").children(
          h.div.class("flex items-end justify-between gap-4 flex-wrap mb-5").children(
            h.div.children(
              h.div.class("font-mono text-xs uppercase tracking-widest text-orange-400 mb-1.5").children("REAL WORKER + REAL BROWSER + REAL CLOUDFLARE ACCOUNT"),
              h.h2.class("text-2xl font-bold tracking-tight text-white").children("Uncut 1-Screen Live Demo")
            ),
            h.div.class("flex flex-wrap gap-2").children(
              CHAPTERS.map((ch) =>
                h.button
                  .key(String(ch.seconds))
                  .on("click", ShowcaseMessage.RequestedSeek({ seconds: ch.seconds }))
                  .class("px-3 py-1.5 rounded-lg bg-[#13151b] border border-zinc-800 hover:border-orange-500/60 text-zinc-200 hover:text-orange-300 font-mono text-xs transition cursor-pointer")
                  .children(ch.label)
              )
            )
          ),
          h.div.class("rounded-2xl bg-[#07080a] border border-zinc-800 overflow-hidden shadow-2xl flex justify-center").children(
            h.video
              .attr("id", "demo-video")
              .attr("controls", "true")
              .attr("autoplay", "true")
              .attr("muted", "true")
              .attr("loop", "true")
              .attr("playsinline", "true")
              .attr("preload", "auto")
              .attr("poster", "./poster.jpg")
              .attr("src", "./demo.mp4")
              .class("w-full max-w-[840px] max-h-[760px] block")
          ),
          h.div.class("mt-4 grid grid-cols-1 md:grid-cols-3 gap-3.5").children(
            h.div.class("rounded-xl bg-[#13151b] border border-zinc-800 p-4").children(
              h.div.class("font-mono text-[11px] text-orange-400 mb-1").children("ACT 1"),
              h.h3.class("font-semibold text-white text-sm mb-1.5").children("Full-Stack Worker + Live Browser"),
              h.p.class("text-xs text-zinc-400 leading-relaxed").children("Writes wrangler.jsonc + strict-TS src/index.ts, fixes tsc errors, boots wrangler dev, opens a live browser surface, fills a note, clicks Add Note, and reloads to verify KV persistence.")
            ),
            h.div.class("rounded-xl bg-[#13151b] border border-zinc-800 p-4").children(
              h.div.class("font-mono text-[11px] text-orange-400 mb-1").children("ACT 2"),
              h.h3.class("font-semibold text-white text-sm mb-1.5").children("Live Account Writes + Zero Leftovers"),
              h.p.class("text-xs text-zinc-400 leading-relaxed").children("Runs cf cli search, creates live KV namespace cf-demo-live-kv, checks --help for exact flags, writes & reads back hello=from-macbook, and deletes with --force.")
            ),
            h.div.class("rounded-xl bg-[#13151b] border border-zinc-800 p-4").children(
              h.div.class("font-mono text-[11px] text-orange-400 mb-1").children("ACT 3"),
              h.h3.class("font-semibold text-white text-sm mb-1.5").children("Multi-Product Account Inspect"),
              h.p.class("text-xs text-zinc-400 leading-relaxed").children("Discovers and lists live D1 databases, R2 buckets, and Queues using native XML tool calls with zero guessed Wrangler flags.")
            )
          )
        ),

        h.section.attr("id", "benchmarks").class("py-12 border-t border-zinc-800/90").children(
          h.div.class("flex items-end justify-between gap-4 flex-wrap mb-4").children(
            h.div.children(
              h.div.class("font-mono text-xs uppercase tracking-widest text-orange-400 mb-1.5").children(
                `ZERO-MOCK CODE-GRADED RECEIPTS · ${model.benchmarks ? `UPDATED ${model.benchmarks.generated_at}` : "LOADING"}`
              ),
              h.h2.class("text-2xl font-bold tracking-tight text-white").children("4-Suite Benchmark Leaderboard")
            ),
            h.div.class("flex flex-wrap gap-1.5").children(
              SUITE_TABS.map((t) =>
                h.button
                  .key(t.id)
                  .on("click", ShowcaseMessage.SelectedSuite({ suite: t.id }))
                  .class(
                    "px-3.5 py-2 rounded-lg text-xs font-semibold border transition cursor-pointer",
                    model.suite === t.id
                      ? "bg-orange-500/20 text-orange-300 border-orange-500/50"
                      : "bg-[#13151b] text-zinc-400 border-zinc-800 hover:text-zinc-200"
                  )
                  .children(t.label)
              )
            )
          ),
          h.div.class("flex flex-wrap gap-2 mb-3.5").children(
            h.span.class("font-mono text-[11px] px-2.5 py-0.5 rounded-full border", TIER_BADGE.ours).children("Sundog Family"),
            h.span.class("font-mono text-[11px] px-2.5 py-0.5 rounded-full border", TIER_BADGE.local_base).children("Local Base"),
            h.span.class("font-mono text-[11px] px-2.5 py-0.5 rounded-full border", TIER_BADGE.workers_ai).children("Workers AI Live Base"),
            h.span.class("font-mono text-[11px] px-2.5 py-0.5 rounded-full border", TIER_BADGE.frontier).children("Frontier Cloud"),
            h.span.class("font-mono text-[11px] px-2.5 py-0.5 rounded-full border", TIER_BADGE.local_small).children("Sundog 0.1 (4B Compact)")
          ),
          h.div.class("rounded-xl bg-[#13151b] border border-zinc-800 overflow-x-auto").children(
            LeaderboardTable(h, model)
          )
        ),

        h.section.attr("id", "matrix").class("py-12 border-t border-zinc-800/90").children(
          h.div.class("flex items-end justify-between gap-4 flex-wrap mb-4").children(
            h.div.children(
              h.div.class("font-mono text-xs uppercase tracking-widest text-orange-400 mb-1.5").children("EVERY SINGLE TASK · NO CHERRY-PICKING"),
              h.h2.class("text-2xl font-bold tracking-tight text-white").children("Task-by-Task Pass / Fail Diff")
            ),
            h.div.class("flex flex-wrap gap-1.5").children(
              MATRIX_TABS.map((t) =>
                h.button
                  .key(t.id)
                  .on("click", ShowcaseMessage.SelectedMatrix({ matrix: t.id }))
                  .class(
                    "px-3.5 py-2 rounded-lg text-xs font-semibold border transition cursor-pointer",
                    model.matrix === t.id
                      ? "bg-orange-500/20 text-orange-300 border-orange-500/50"
                      : "bg-[#13151b] text-zinc-400 border-zinc-800 hover:text-zinc-200"
                  )
                  .children(t.label)
              )
            )
          ),
          h.div.class("rounded-xl bg-[#13151b] border border-zinc-800 overflow-x-auto").children(
            TaskMatrixTable(h, model)
          )
        ),

        h.section.attr("id", "dropin").class("py-12 border-t border-zinc-800/90").children(
          h.div.class("flex items-end justify-between gap-4 flex-wrap mb-4").children(
            h.div.children(
              h.div.class("font-mono text-xs uppercase tracking-widest text-orange-400 mb-1.5").children("OPEN OPENAI-COMPATIBLE DROP-IN"),
              h.h2.class("text-2xl font-bold tracking-tight text-white").children("Run Locally in 1 Command")
            ),
            h.div.class("flex flex-wrap gap-1.5").children(
              DROPIN_TABS.map((t) =>
                h.button
                  .key(t.id)
                  .on("click", ShowcaseMessage.SelectedDropin({ dropin: t.id }))
                  .class(
                    "px-3.5 py-2 rounded-lg text-xs font-semibold border transition cursor-pointer",
                    model.dropin === t.id
                      ? "bg-orange-500/20 text-orange-300 border-orange-500/50"
                      : "bg-[#13151b] text-zinc-400 border-zinc-800 hover:text-zinc-200"
                  )
                  .children(t.label)
              )
            )
          ),
          h.div.class("rounded-xl bg-[#0a0b0e] border border-zinc-800 overflow-hidden").children(
            h.div.class("px-4 py-2.5 bg-[#191c24] border-b border-zinc-800 flex items-center justify-between gap-3").children(
              h.span.class("text-xs text-zinc-400").children(activeSnippet.title),
              h.button
                .on("click", ShowcaseMessage.RequestedCopy({ text: activeSnippet.code }))
                .class("px-2.5 py-1 rounded-md bg-[#13151b] border border-zinc-700 hover:border-orange-500/60 font-mono text-xs text-zinc-200 transition cursor-pointer")
                .children(model.copied ? "Copied!" : "Copy")
            ),
            h.pre.class("p-5 overflow-x-auto font-mono text-xs sm:text-sm leading-relaxed text-zinc-200").children(
              h.code.children(activeSnippet.code)
            )
          ),
          h.p.class("mt-3 text-xs text-zinc-400").children(
            h.strong.class("text-zinc-200").children("Critical MLX tip: "),
            "Always send model=\"default_model\" to mlx_lm.server. Sending a raw base path silently unloads --adapter-path."
          )
        ),

        h.section.attr("id", "methodology").class("py-12 border-t border-zinc-800/90").children(
          h.div.class("mb-5").children(
            h.div.class("font-mono text-xs uppercase tracking-widest text-orange-400 mb-1.5").children("REPRODUCIBLE & CODE-GRADED"),
            h.h2.class("text-2xl font-bold tracking-tight text-white").children("Methodology & Verification")
          ),
          h.div.class("grid grid-cols-1 md:grid-cols-2 gap-4").children(
            h.div.class("rounded-xl bg-[#13151b] border border-zinc-800 p-5").children(
              h.h3.class("font-semibold text-white mb-2.5").children("Zero-Mock Grading"),
              h.ul.class("list-disc pl-5 space-y-2 text-sm text-zinc-400").children(
                h.li.children(h.strong.class("text-zinc-200").children("0 contamination: "), "Exact + normalized deduplication across all 4 benchmark suites verified before training."),
                h.li.children(h.strong.class("text-zinc-200").children("0 leftovers: "), "Every live cf CLI run deletes all created KV namespaces, R2 buckets, D1 databases, Queues, and Vectorize indexes."),
                h.li.children(h.strong.class("text-zinc-200").children("Real compilers & runtimes: "), "Every coding task is graded by real wrangler, real tsc --strict, and real vitest — never LLM-as-judge.")
              )
            ),
            h.div.class("rounded-xl bg-[#13151b] border border-zinc-800 p-5").children(
              h.h3.class("font-semibold text-white mb-2.5").children("Sundog Release Lineage"),
              h.ul.class("list-disc pl-5 space-y-2 text-sm text-zinc-400").children(
                h.li.children(h.strong.class("text-zinc-200").children("Sundog 0.1: "), "4B compact fused MLX model (2.2 GB, Qwen3.5-4B base) — runs on any 8–16 GB Mac."),
                h.li.children(h.strong.class("text-zinc-200").children("Sundog 0.2: "), "19 MB dense-keys MoE LoRA (Qwen3.5-35B-A3B, 3B active) — 10/12 (83.3%) live cf CLI & 13/18 strict tsc."),
                h.li.children(h.strong.class("text-zinc-200").children("Sundog 0.3: "), "28–38 MB dense-keys MoE LoRA (Gemma-4-26B-A4B, 4B active) — 61/80 (76.3%) Workers Turn-2, 99/100 Forge, 8/18 blind.")
              )
            )
          )
        )
      ),

      h.footer.class("border-t border-zinc-800/90 py-8 mt-6").children(
        h.div.class("max-w-6xl mx-auto px-6 flex items-center justify-between gap-3 flex-wrap text-xs text-zinc-500").children(
          h.span.children("Sundog · Built with Effect 4 + @effect/ui + Tailwind v4"),
          h.span.children("Zero mocks · Zero cloud LLM calls in local runs")
        )
      )
    )
  }
})

export const ShowcaseApp = ShowcaseAppBase.pipe(
  Component.provide(
    Layer.mergeAll(
      LoadSiteData.layer,
      CopySnippet.layer,
      SeekVideo.layer
    )
  )
)
