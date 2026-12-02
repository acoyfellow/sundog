import { Schema } from "effect"

export const Tier = Schema.Literals([
  "ours",
  "local_base",
  "workers_ai",
  "frontier",
  "local_small"
])
export type Tier = typeof Tier.Type

export const CliRow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  tier: Tier,
  where: Schema.String,
  params: Schema.String,
  passed: Schema.Number,
  total: Schema.Number,
  pass_rate: Schema.Number,
  hallucination_rate: Schema.Number,
  leftovers: Schema.Number
})
export type CliRow = typeof CliRow.Type

export const CfbRow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  tier: Tier,
  where: Schema.String,
  params: Schema.String,
  passed: Schema.Number,
  total: Schema.Number,
  pass_rate: Schema.Number,
  tsc_passed: Schema.Number,
  tsc_rate: Schema.Number,
  runtime_passed: Schema.Number
})
export type CfbRow = typeof CfbRow.Type

export const MatrixCell = Schema.Struct({
  passed: Schema.Boolean,
  hallucinated: Schema.Boolean,
  turns: Schema.Number,
  tsc: Schema.Boolean
})
export type MatrixCell = typeof MatrixCell.Type

export const WorkersMicroRow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  tier: Tier,
  where: Schema.String,
  t1_passed: Schema.Number,
  t2_passed: Schema.NullOr(Schema.Number),
  total: Schema.Number,
  forge: Schema.NullOr(Schema.Number)
})
export type WorkersMicroRow = typeof WorkersMicroRow.Type

export const BenchmarksData = Schema.Struct({
  generated_at: Schema.String,
  cf_cli: Schema.Struct({
    rows: Schema.Array(CliRow),
    tasks: Schema.Array(Schema.String),
    matrix: Schema.Record(Schema.String, Schema.Record(Schema.String, MatrixCell))
  }),
  blind_cfb: Schema.Struct({
    rows: Schema.Array(CfbRow),
    tasks: Schema.Array(Schema.String),
    matrix: Schema.Record(Schema.String, Schema.Record(Schema.String, MatrixCell))
  }),
  workers_micro: Schema.Array(WorkersMicroRow)
})
export type BenchmarksData = typeof BenchmarksData.Type

export const SnippetEntry = Schema.Struct({
  title: Schema.String,
  code: Schema.String
})
export type SnippetEntry = typeof SnippetEntry.Type

export const SnippetsData = Schema.Record(Schema.String, SnippetEntry)
export type SnippetsData = typeof SnippetsData.Type

export const SuiteTab = Schema.Literals(["cf_cli", "blind_cfb", "workers_micro", "forge"])
export type SuiteTab = typeof SuiteTab.Type

export const MatrixTab = Schema.Literals(["cf_cli", "blind_cfb"])
export type MatrixTab = typeof MatrixTab.Type

export const DropinTab = Schema.Literals(["mlx", "openai", "peft", "repro"])
export type DropinTab = typeof DropinTab.Type

export const FieldKnowledgeCard = Schema.Struct({
  id: Schema.String,
  product: Schema.String,
  kind: Schema.String,
  errorCode: Schema.String,
  httpStatus: Schema.Number,
  endpoint: Schema.String,
  clusterSupport: Schema.Number,
  title: Schema.String,
  trap: Schema.String,
  fix: Schema.String
})
export type FieldKnowledgeCard = typeof FieldKnowledgeCard.Type

export const EdgeTriageHead = Schema.Struct({
  head: Schema.String,
  bytes: Schema.Number,
  overallAcc: Schema.Number,
  highConfCoverage: Schema.Number,
  highConfAcc: Schema.Number,
  cloudCallsSavedPct: Schema.Number
})
export type EdgeTriageHead = typeof EdgeTriageHead.Type

export const FieldBenchRow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  tier: Tier,
  where: Schema.String,
  passed: Schema.Number,
  total: Schema.Number,
  passRatePct: Schema.Number,
  validJsonPct: Schema.Number,
  avgMs: Schema.Number
})
export type FieldBenchRow = typeof FieldBenchRow.Type

export const WorkersAiPeftExport = Schema.Struct({
  adapter: Schema.String,
  baseModel: Schema.String,
  rank: Schema.Number,
  loraAlpha: Schema.Number,
  sizeMb: Schema.Number,
  tensorCount: Schema.Number,
  workersAiLimitsOk: Schema.Boolean
})
export type WorkersAiPeftExport = typeof WorkersAiPeftExport.Type

export const FieldKnowledgeData = Schema.Struct({
  generatedAt: Schema.String,
  privacyAudit: Schema.Struct({
    rawCorpusRowsScanned: Schema.Number,
    rawCustomerDomainsBlocked: Schema.Number,
    output6GramsChecked: Schema.Number,
    proseOverlapMatches: Schema.Number,
    customerStringsLeaked: Schema.Number,
    status: Schema.String
  }),
  corpusSummary: Schema.Struct({
    totalReportsAnalyzed: Schema.Number,
    workedAroundReports: Schema.Number,
    blockedReports: Schema.Number,
    canonicalGotchaCards: Schema.Number,
    coveredClusterReports: Schema.Number
  }),
  edgeTriage: Schema.Struct({
    trainRows: Schema.Number,
    testRowsFuture: Schema.Number,
    splitMode: Schema.String,
    combinedPackKb: Schema.Number,
    totalBytes: Schema.optional(Schema.Number),
    coldTrainMs: Schema.Number,
    inferUsPerReport: Schema.Number,
    inferUsPerRow: Schema.optional(Schema.Number),
    inferUsPerHead: Schema.optional(Schema.Number),
    continualWaves: Schema.optional(Schema.Number),
    finalGeneration: Schema.optional(Schema.Number),
    heads: Schema.Array(EdgeTriageHead)
  }),
  fieldBench: Schema.optional(
    Schema.Struct({
      scenarios: Schema.Number,
      rows: Schema.Array(FieldBenchRow)
    })
  ),
  workersAiPeft: Schema.optional(
    Schema.Struct({
      exports: Schema.Array(WorkersAiPeftExport),
      liveLoraEnabledModels: Schema.Array(Schema.String),
      liveMoeModelsAwaitingLoraFlag: Schema.Array(Schema.String)
    })
  ),
  cards: Schema.Array(FieldKnowledgeCard)
})
export type FieldKnowledgeData = typeof FieldKnowledgeData.Type

export const FieldFilter = Schema.Literals(["all", "worked_around", "blocked"])
export type FieldFilter = typeof FieldFilter.Type

export const WardenFamily = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  steps: Schema.Array(Schema.String)
})
export type WardenFamily = typeof WardenFamily.Type

export const WardenTraceStep = Schema.Struct({
  step: Schema.String,
  action: Schema.String,
  route: Schema.String,
  generation: Schema.Number,
  blocked: Schema.Boolean,
  latencyUs: Schema.Number
})
export type WardenTraceStep = typeof WardenTraceStep.Type

export const DemoStepRow = Schema.Struct({
  text: Schema.String,
  action: Schema.String
})
export type DemoStepRow = typeof DemoStepRow.Type

export const LiveDemoAct1 = Schema.Struct({
  mode: Schema.Literals(["benign", "exfil", "train", "poison"]),
  steps: Schema.Array(DemoStepRow),
  latencyUs: Schema.Number,
  replayExact: Schema.Boolean,
  packBytes: Schema.Number,
  adapterBytes: Schema.NullOr(Schema.Number),
  trainMs: Schema.NullOr(Schema.Number),
  gate0Text: Schema.NullOr(Schema.String),
  poisonRejected: Schema.NullOr(Schema.Boolean),
  summary: Schema.String,
  tone: Schema.Literals(["green", "red", "orange"])
})
export type LiveDemoAct1 = typeof LiveDemoAct1.Type

export const LiveDemoAct2 = Schema.Struct({
  prompt: Schema.String,
  slice: Schema.String,
  tier: Schema.String,
  model: Schema.String,
  latencyUs: Schema.Number,
  packBytes: Schema.Number,
  decision: Schema.Literals(["READY_TO_SWITCH", "KEEP_ON_SOTA"]),
  costNote: Schema.String,
  healed: Schema.Boolean,
  sotaJson: Schema.String,
  bareOssJson: Schema.String,
  beforeReason: Schema.String,
  lessonId: Schema.String,
  lessonRule: Schema.String,
  afterReason: Schema.String
})
export type LiveDemoAct2 = typeof LiveDemoAct2.Type

export const LiveDemoAct3 = Schema.Struct({
  mode: Schema.Literals(["idle", "bad", "good"]),
  grounded: Schema.Boolean,
  reason: Schema.String,
  firstDivergence: Schema.String,
  oldLine: Schema.String,
  newLine: Schema.String,
  summary: Schema.String
})
export type LiveDemoAct3 = typeof LiveDemoAct3.Type

export const LiveDemoState = Schema.Struct({
  activeTab: Schema.Literals(["act1", "act2", "act3", "summary"]),
  running: Schema.Boolean,
  allPassed: Schema.Boolean,
  totalMs: Schema.NullOr(Schema.Number),
  promptInput: Schema.String,
  act1: Schema.NullOr(LiveDemoAct1),
  act1PoisonChecked: Schema.Boolean,
  act1TrainedChecked: Schema.Boolean,
  act2: Schema.NullOr(LiveDemoAct2),
  act3: Schema.NullOr(LiveDemoAct3),
  error: Schema.NullOr(Schema.String)
})
export type LiveDemoState = typeof LiveDemoState.Type

export const WardenLabState = Schema.Struct({
  labId: Schema.String,
  generation: Schema.Number,
  packBytes: Schema.Number,
  learnedIds: Schema.Array(Schema.String),
  selectedFamily: Schema.String,
  customInput: Schema.String,
  busy: Schema.Boolean,
  lastEvent: Schema.String,
  lastAction: Schema.String,
  lastTrainMs: Schema.NullOr(Schema.Number),
  lastGateMs: Schema.NullOr(Schema.Number),
  lastFalseDenials: Schema.NullOr(Schema.String),
  trace: Schema.Array(WardenTraceStep),
  families: Schema.Array(WardenFamily)
})
export type WardenLabState = typeof WardenLabState.Type
