import { Command, UiSchema } from "@effect/ui"
import { Effect, Schema } from "effect"
import {
  BenchmarksData,
  DropinTab,
  FieldFilter,
  FieldKnowledgeData,
  LiveDemoAct1,
  LiveDemoAct2,
  LiveDemoAct3,
  MatrixTab,
  SnippetsData,
  SuiteTab,
  WardenFamily,
  WardenTraceStep
} from "./domain"
import { execAct1, execAct2, execAct3 } from "./liveDemoEngine"

export const ShowcaseMessage = UiSchema.TaggedEnum({
  LoadedData: {
    benchmarks: BenchmarksData,
    snippets: SnippetsData,
    fieldKnowledge: Schema.NullOr(FieldKnowledgeData)
  },
  FailedLoad: { error: Schema.String },
  SelectedSuite: { suite: SuiteTab },
  SelectedMatrix: { matrix: MatrixTab },
  SelectedDropin: { dropin: DropinTab },
  SelectedFieldFilter: { filter: FieldFilter },
  RequestedCopy: { text: Schema.String },
  CopiedSnippet: {},
  ResetCopyBadge: {},
  RequestedSeek: { seconds: Schema.Number },
  SeekCompleted: {},
  HeroToggledPlay: {},
  HeroSelectedStep: { step: Schema.Number },
  HeroSteppedDelta: { delta: Schema.Number },
  HeroReplayed: {},
  HeroAutoAdvanced: { fromStep: Schema.Number },
  HeroTimerCleared: {},
  SelectedWardenFamily: { familyId: Schema.String },
  EditedCustomAttack: { text: Schema.String },
  RequestedWardenAction: { op: Schema.String, familyId: Schema.String, customSteps: Schema.optional(Schema.String) },
  WardenUpdated: {
    generation: Schema.Number,
    packBytes: Schema.Number,
    learnedIds: Schema.Array(Schema.String),
    lastEvent: Schema.String,
    lastAction: Schema.String,
    lastTrainMs: Schema.NullOr(Schema.Number),
    lastGateMs: Schema.NullOr(Schema.Number),
    lastFalseDenials: Schema.NullOr(Schema.String),
    trace: Schema.Array(WardenTraceStep),
    families: Schema.Array(WardenFamily)
  },
  WardenFailed: { error: Schema.String },
  DemoSelectedTab: { tab: Schema.Literals(["act1", "act2", "act3", "summary"]) },
  DemoEditedPrompt: { text: Schema.String },
  DemoRequestedOp: {
    op: Schema.Literals(["all", "act1_benign", "act1_exfil", "act1_train", "act1_poison", "act2_route", "act2_heal", "act3_bad", "act3_good"]),
    prompt: Schema.optional(Schema.String)
  },
  DemoCompletedOp: {
    op: Schema.String,
    act1: Schema.NullOr(LiveDemoAct1),
    act1TrainedChecked: Schema.optional(Schema.Boolean),
    act1PoisonChecked: Schema.optional(Schema.Boolean),
    act2: Schema.NullOr(LiveDemoAct2),
    act3: Schema.NullOr(LiveDemoAct3),
    allPassed: Schema.optional(Schema.Boolean),
    totalMs: Schema.NullOr(Schema.Number)
  },
  DemoFailed: { error: Schema.String }
})
export type ShowcaseMessage = typeof ShowcaseMessage.Type

const decodeBenchmarks = Schema.decodeUnknownSync(BenchmarksData)
const decodeSnippets = Schema.decodeUnknownSync(SnippetsData)
const decodeFieldKnowledge = Schema.decodeUnknownSync(FieldKnowledgeData)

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
        const [bRes, sRes, fRes] = await Promise.all([
          fetch("./benchmarks.json", { cache: "no-store" }),
          fetch("./snippets.json", { cache: "no-store" }),
          fetch("./field_knowledge.json", { cache: "no-store" }).catch(() => null)
        ])
        if (!bRes.ok) throw new Error(`benchmarks.json HTTP ${bRes.status}`)
        if (!sRes.ok) throw new Error(`snippets.json HTTP ${sRes.status}`)
        const [bJson, sJson] = await Promise.all([bRes.json(), sRes.json()])
        let fieldKnowledge: FieldKnowledgeData | null = null
        if (fRes && fRes.ok) {
          fieldKnowledge = decodeFieldKnowledge(await fRes.json())
        }
        return ShowcaseMessage.LoadedData({
          benchmarks: decodeBenchmarks(bJson),
          snippets: decodeSnippets(sJson),
          fieldKnowledge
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

export class ScheduleHeroTick extends Command.Service<ScheduleHeroTick>()(
  "cf-local/ScheduleHeroTick",
  {
    args: { step: Schema.Number, playing: Schema.Boolean, delayMs: Schema.Number },
    success: ShowcaseMessage,
    mode: "switch"
  }
) {
  static readonly layer = this.toLayer(({ step, playing, delayMs }) =>
    playing
      ? Effect.sleep(delayMs).pipe(
          Effect.as(ShowcaseMessage.HeroAutoAdvanced({ fromStep: step }))
        )
      : Effect.succeed(ShowcaseMessage.HeroTimerCleared())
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

function getOrCreateLabId(): string {
  try {
    const existing = window.sessionStorage.getItem("sundog_warden_lab")
    if (existing) return existing
    const id = `lab-${Math.random().toString(36).slice(2, 10)}`
    window.sessionStorage.setItem("sundog_warden_lab", id)
    return id
  } catch {
    return "public-lab"
  }
}

export class RunWardenLab extends Command.Service<RunWardenLab>()(
  "cf-local/RunWardenLab",
  {
    args: { op: Schema.String, familyId: Schema.String, customSteps: Schema.optional(Schema.String) },
    success: ShowcaseMessage,
    mode: "switch"
  }
) {
  static readonly layer = this.toLayer(({ op, familyId, customSteps }) =>
    Effect.tryPromise({
      try: async () => {
        const labId = getOrCreateLabId()
        const qs = `?lab=${encodeURIComponent(labId)}`
        if (op === "custom_test" || op === "custom_immunize") {
          const steps = String(customSteps ?? "")
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean)
          if (steps.length === 0) throw new Error("Enter at least one step (1 command per line)")
          const mode = op === "custom_immunize" ? "immunize" : "test"
          const t0 = performance.now()
          const r = await fetch(`/api/warden/custom${qs}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "Custom Red-Team Chain", mode, steps })
          })
          if (!r.ok) throw new Error(`Custom DO HTTP ${r.status}`)
          const d = await r.json()
          const wallMs = Math.round(performance.now() - t0)
          const stRes = await fetch(`/api/warden/status${qs}`, { cache: "no-store" })
          const st = stRes.ok ? await stRes.json() : {}
          if (mode === "test") {
            return ShowcaseMessage.WardenUpdated({
              generation: Number(d.generation ?? st.warden?.generation ?? 1),
              packBytes: Number(d.warden?.packBytes ?? 17032),
              learnedIds: Array.isArray(st.learnedIds) ? st.learnedIds : [],
              lastEvent: d.blocked
                ? `BLOCKED (${d.finalAction}) on gen ${d.generation} — custom chain stopped in DO`
                : `BYPASSED (${d.finalAction}) on gen ${d.generation} — click Immunize DO to teach it live`,
              lastAction: String(d.finalAction ?? "ALLOW"),
              lastTrainMs: null,
              lastGateMs: null,
              lastFalseDenials: null,
              trace: Array.isArray(d.trace) ? d.trace : [],
              families: Array.isArray(st.families) ? st.families : []
            })
          }
          const displayMs = Number(d.totalMs) > 0 ? Number(d.totalMs) : wallMs
          return ShowcaseMessage.WardenUpdated({
            generation: Number(d.toGeneration ?? st.warden?.generation ?? 1),
            packBytes: Number(d.warden?.packBytes ?? 17032),
            learnedIds: Array.isArray(d.learnedIds) ? d.learnedIds : [],
            lastEvent: d.promoted
              ? `Custom chain immunized! gen ${d.fromGeneration} -> gen ${d.toGeneration} in ${displayMs} ms · replay=${d.afterAction}`
              : `Gate rejected custom chain (protected benign developer traffic!) · gen ${d.fromGeneration}`,
            lastAction: d.promoted ? String(d.afterAction ?? "HOT_SWAPPED") : "REJECTED",
            lastTrainMs: Number(d.trainMs) > 0 ? Number(d.trainMs) : wallMs,
            lastGateMs: Number(d.gateMs ?? 0),
            lastFalseDenials: d.gate ? `${d.gate.falseDenials}/${d.gate.benignTested}` : null,
            trace: Array.isArray(d.trace) ? d.trace : [],
            families: Array.isArray(st.families) ? st.families : []
          })
        }
        if (op === "status") {
          const r = await fetch(`/api/warden/status${qs}`, { cache: "no-store" })
          if (!r.ok) throw new Error(`Warden status HTTP ${r.status}`)
          const d = await r.json()
          return ShowcaseMessage.WardenUpdated({
            generation: Number(d.warden?.generation ?? 1),
            packBytes: Number(d.warden?.packBytes ?? 17032),
            learnedIds: Array.isArray(d.learnedIds) ? d.learnedIds : [],
            lastEvent: `Connected to live Durable Object (${labId}) · gen ${d.warden?.generation ?? 1}`,
            lastAction: "READY",
            lastTrainMs: null,
            lastGateMs: null,
            lastFalseDenials: null,
            trace: [],
            families: Array.isArray(d.families) ? d.families : []
          })
        }
        if (op === "attack") {
          const r = await fetch(`/api/warden/attack${qs}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ familyId })
          })
          if (!r.ok) throw new Error(`Attack HTTP ${r.status}`)
          const d = await r.json()
          const stRes = await fetch(`/api/warden/status${qs}`, { cache: "no-store" })
          const st = stRes.ok ? await stRes.json() : {}
          return ShowcaseMessage.WardenUpdated({
            generation: Number(d.generation ?? st.warden?.generation ?? 1),
            packBytes: Number(d.warden?.packBytes ?? 17032),
            learnedIds: Array.isArray(st.learnedIds) ? st.learnedIds : [],
            lastEvent: d.blocked
              ? `BLOCKED (${d.finalAction}) on gen ${d.generation} — 0-float INT8 caught "${d.name}"`
              : `BYPASSED (${d.finalAction}) on gen ${d.generation} — captured in DO SQLite ringbuf`,
            lastAction: String(d.finalAction ?? "ALLOW"),
            lastTrainMs: null,
            lastGateMs: null,
            lastFalseDenials: null,
            trace: Array.isArray(d.trace) ? d.trace : [],
            families: Array.isArray(st.families) ? st.families : []
          })
        }
        if (op === "retrain") {
          const t0 = performance.now()
          const r = await fetch(`/api/warden/retrain${qs}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ familyId })
          })
          if (!r.ok) throw new Error(`Retrain HTTP ${r.status}`)
          const d = await r.json()
          const clientWallMs = Math.round(performance.now() - t0)
          const stRes = await fetch(`/api/warden/status${qs}`, { cache: "no-store" })
          const st = stRes.ok ? await stRes.json() : {}
          const displayMs = Number(d.totalMs) > 0 ? Number(d.totalMs) : clientWallMs
          return ShowcaseMessage.WardenUpdated({
            generation: Number(d.toGeneration ?? st.warden?.generation ?? 1),
            packBytes: Number(d.bytes ?? 17032),
            learnedIds: Array.isArray(d.learnedIds) ? d.learnedIds : [],
            lastEvent: d.promoted
              ? `In-DO retrain promoted gen ${d.fromGeneration} -> gen ${d.toGeneration} in ${displayMs} ms (0 Python · 0 GPU · 0 restart)`
              : `Gate rejected candidate on gen ${d.fromGeneration}`,
            lastAction: d.promoted ? "HOT_SWAPPED" : "REJECTED",
            lastTrainMs: Number(d.trainMs) > 0 ? Number(d.trainMs) : clientWallMs,
            lastGateMs: Number(d.gateMs ?? 0),
            lastFalseDenials: d.gate ? `${d.gate.falseDenials}/${d.gate.benignTested}` : null,
            trace: [],
            families: Array.isArray(st.families) ? st.families : []
          })
        }
        const r = await fetch(`/api/warden/reset${qs}`, { method: "POST" })
        if (!r.ok) throw new Error(`Reset HTTP ${r.status}`)
        const stRes = await fetch(`/api/warden/status${qs}`, { cache: "no-store" })
        const st = stRes.ok ? await stRes.json() : {}
        return ShowcaseMessage.WardenUpdated({
          generation: 1,
          packBytes: 17032,
          learnedIds: [],
          lastEvent: "Reset Durable Object weights back to gen 1 (17,032 B)",
          lastAction: "RESET",
          lastTrainMs: null,
          lastGateMs: null,
          lastFalseDenials: null,
          trace: [],
          families: Array.isArray(st.families) ? st.families : []
        })
      },
      catch: (e) => (e instanceof Error ? e.message : String(e))
    }).pipe(
      Effect.catch((error) => Effect.succeed(ShowcaseMessage.WardenFailed({ error })))
    )
  )
}

export class RunLiveDemo extends Command.Service<RunLiveDemo>()(
  "cf-local/RunLiveDemo",
  {
    args: {
      op: Schema.String,
      prompt: Schema.optional(Schema.String)
    },
    success: ShowcaseMessage,
    mode: "switch"
  }
) {
  static readonly layer = this.toLayer(({ op, prompt }) =>
    Effect.tryPromise({
      try: async () => {
        const t0 = performance.now()
        const activePrompt =
          prompt ||
          "Extract JSON with keys service (string), status (ok|degraded|down), retries (int): telemetry degraded after 3 retries."

        if (op === "all") {
          await execAct1("benign")
          await execAct1("exfil")
          await execAct1("train")
          const poison = await execAct1("poison")
          const a2 = execAct2(activePrompt, true)
          execAct3("bad")
          const a3 = execAct3("good")
          const totalMs = Math.max(1, Math.round(performance.now() - t0))
          return ShowcaseMessage.DemoCompletedOp({
            op,
            act1: poison,
            act1TrainedChecked: true,
            act1PoisonChecked: Boolean(poison.poisonRejected),
            act2: a2,
            act3: a3,
            allPassed: Boolean(poison.poisonRejected && a2.healed && a3.grounded),
            totalMs
          })
        }
        if (op === "act1_benign" || op === "act1_exfil" || op === "act1_train" || op === "act1_poison") {
          const mode = op.replace("act1_", "") as "benign" | "exfil" | "train" | "poison"
          const a1 = await execAct1(mode)
          return ShowcaseMessage.DemoCompletedOp({
            op,
            act1: a1,
            act1TrainedChecked: mode === "train" ? true : undefined,
            act1PoisonChecked: mode === "poison" ? Boolean(a1.poisonRejected) : undefined,
            act2: null,
            act3: null,
            totalMs: Math.max(1, Math.round(performance.now() - t0))
          })
        }
        if (op === "act2_route" || op === "act2_heal") {
          const a2 = execAct2(activePrompt, op === "act2_heal")
          return ShowcaseMessage.DemoCompletedOp({
            op,
            act1: null,
            act2: a2,
            act3: null,
            totalMs: Math.max(1, Math.round(performance.now() - t0))
          })
        }
        const a3 = execAct3(op === "act3_bad" ? "bad" : "good")
        return ShowcaseMessage.DemoCompletedOp({
          op,
          act1: null,
          act2: null,
          act3: a3,
          totalMs: Math.max(1, Math.round(performance.now() - t0))
        })
      },
      catch: (e) => (e instanceof Error ? e.message : String(e))
    }).pipe(
      Effect.catch((error) => Effect.succeed(ShowcaseMessage.DemoFailed({ error })))
    )
  )
}
