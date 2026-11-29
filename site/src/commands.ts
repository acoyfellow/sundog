import { Command, UiSchema } from "@effect/ui"
import { Effect, Schema } from "effect"
import {
  BenchmarksData,
  DropinTab,
  MatrixTab,
  SnippetsData,
  SuiteTab
} from "./domain"

export const ShowcaseMessage = UiSchema.TaggedEnum({
  LoadedData: { benchmarks: BenchmarksData, snippets: SnippetsData },
  FailedLoad: { error: Schema.String },
  SelectedSuite: { suite: SuiteTab },
  SelectedMatrix: { matrix: MatrixTab },
  SelectedDropin: { dropin: DropinTab },
  RequestedCopy: { text: Schema.String },
  CopiedSnippet: {},
  ResetCopyBadge: {},
  RequestedSeek: { seconds: Schema.Number },
  SeekCompleted: {}
})
export type ShowcaseMessage = typeof ShowcaseMessage.Type

const decodeBenchmarks = Schema.decodeUnknownSync(BenchmarksData)
const decodeSnippets = Schema.decodeUnknownSync(SnippetsData)

export class LoadSiteData extends Command.Service<LoadSiteData>()(
  "cf-local/LoadSiteData",
  {
    success: ShowcaseMessage,
    mode: "switch"
  }
) {
  static readonly layer = this.toLayer(() =>
    Effect.tryPromise({
      try: async () => {
        const [bRes, sRes] = await Promise.all([
          fetch("./benchmarks.json", { cache: "no-store" }),
          fetch("./snippets.json", { cache: "no-store" })
        ])
        if (!bRes.ok) throw new Error(`benchmarks.json HTTP ${bRes.status}`)
        if (!sRes.ok) throw new Error(`snippets.json HTTP ${sRes.status}`)
        const [bJson, sJson] = await Promise.all([bRes.json(), sRes.json()])
        return ShowcaseMessage.LoadedData({
          benchmarks: decodeBenchmarks(bJson),
          snippets: decodeSnippets(sJson)
        })
      },
      catch: (e) => (e instanceof Error ? e.message : String(e))
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(ShowcaseMessage.FailedLoad({ error }))
      )
    )
  )
}

export class CopySnippet extends Command.Service<CopySnippet>()(
  "cf-local/CopySnippet",
  {
    args: { text: Schema.String },
    success: ShowcaseMessage,
    mode: "switch"
  }
) {
  static readonly layer = this.toLayer(({ text }) =>
    Effect.tryPromise({
      try: async () => {
        await navigator.clipboard.writeText(text)
        return ShowcaseMessage.CopiedSnippet()
      },
      catch: () => ShowcaseMessage.CopiedSnippet()
    }).pipe(
      Effect.catch(() => Effect.succeed(ShowcaseMessage.CopiedSnippet()))
    )
  )
}

export class SeekVideo extends Command.Service<SeekVideo>()(
  "cf-local/SeekVideo",
  {
    args: { seconds: Schema.Number },
    success: ShowcaseMessage,
    mode: "switch"
  }
) {
  static readonly layer = this.toLayer(({ seconds }) =>
    Effect.sync(() => {
      const el = document.getElementById("demo-video")
      if (el instanceof HTMLVideoElement) {
        el.currentTime = seconds
        void el.play().catch(() => {})
      }
      return ShowcaseMessage.SeekCompleted()
    })
  )
}
