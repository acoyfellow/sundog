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
