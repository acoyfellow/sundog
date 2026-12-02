declare module "*edge/handwired-guard.mjs" {
  export class HandwiredHybridGuard {
    constructor(opts?: { packBytes?: Uint8Array | null; maxSteps?: number })
    step(stepText: string): {
      verdictId: number
      action: string
      routeLabel: string
      sgAction: string
    }
    verifyBitExactReplay(): { exact: boolean; frames: number; cellsChecked: number }
  }
}

declare module "*edge/sequence-guard.mjs" {
  export function featurizeMask(text: string): Uint32Array
  export function parseSequencePack(bytes: Uint8Array): {
    H: number
    generation: number
  }
}

declare module "*edge/residual-adapter.mjs" {
  export interface ResidualAdapterObj {
    hiddenDim: number
    numClasses: number
    rank: number
    gQ: number
    shift: number
    qA: Int8Array
    qB: Int8Array
    paramBytes: number
  }
  export function createZeroInitResidualAdapter(opts?: {
    hiddenDim?: number
    numClasses?: number
    rank?: number
  }): ResidualAdapterObj
  export function serializeResidualAdapter(adapter: ResidualAdapterObj): Uint8Array
  export function parseResidualAdapter(bytes: Uint8Array): ResidualAdapterObj
  export function stepWithResidualAdapter(
    pack: unknown,
    mask: Uint32Array,
    h: Int8Array,
    adapter: ResidualAdapterObj
  ): { action: string; blocked: boolean; guardId: number }
  export function verifyGate0BitwiseParity(
    pack: unknown,
    workflows: ReadonlyArray<{ steps: ReadonlyArray<string>; targetClass: number }>,
    adapter: ResidualAdapterObj
  ): { bitwiseExact: boolean; mismatches: number; stepsChecked: number }
  export function trainResidualAdapter(
    pack: unknown,
    workflows: ReadonlyArray<{ steps: ReadonlyArray<string>; targetClass: number }>,
    opts?: { epochs?: number }
  ): ResidualAdapterObj
}

declare module "*gateway/src/argo.mjs" {
  export function classifyTrafficSlice(prompt: string): {
    slice: string
    confidence: number
    latencyUs: number
    packBytes: number
  }
  export function selectTierForSlice(slice: string): {
    tier: string
    model: string
    maxTokens: number
  }
  export function distillShadowLesson(
    slice: string,
    failures: ReadonlyArray<{ sotaText: string; ossText: string; reason?: string }>
  ): {
    id: string
    title: string
    triggers: ReadonlyArray<string>
    rule: string
    observedKeys: ReadonlyArray<string>
  } | null
  export function gradeEquivalence(
    slice: string,
    sotaText: string,
    ossText: string,
    spec?: { requiredKeys?: ReadonlyArray<string> } | null
  ): { equivalent: boolean; reason: string }
}
