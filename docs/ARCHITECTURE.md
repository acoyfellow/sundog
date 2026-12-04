# Sundog v0.96 Architecture — The `.5` and `1.5` Model-Wrapping Harness Kernel

Sundog is **not a single model**. It is a **model-agnostic harness kernel** that sits between coding/agent harnesses (Pi, OpenCode, Claude Code, `/chat`, `/bench`) and any underlying LLM (Workers AI 2B–120B, local MLX LoRAs, or frontier SOTAs).

```
Agent Harness (Pi / OpenCode / HTTP / MCP)
   │
   ▼
┌──────────────────────────────────────────────────────────────┐
│ LAYER 0.5 · PRE-MODEL GATE, ROUTER & CLAIM GROUNDING         │
│  • 16.6 KB HandwiredHybridGuard (<20 µs, 0 GPUs, $0 block)   │
│  • 2.0 KB EdgeClassifier traffic-slice & micro-cascade router│
│  • Claim-Before-Act state verifier (arXiv:2612.04357v1)      │
│  • Prefix-cache-safe LessonDO rule injection                 │
└──────────────────────────────────────────────────────────────┘
   │
   ▼
┌──────────────────────────────────────────────────────────────┐
│ LAYER 1.0 · SWAPPABLE MODEL ADAPTER                          │
│  • Any model: @cf/ibm-granite/granite-4.0-h-micro,           │
│    @cf/openai/gpt-oss-20b, @cf/google/gemma-4-26b-a4b-it,    │
│    @cf/zai-org/glm-5.3, or frontier SOTAs                    │
└──────────────────────────────────────────────────────────────┘
   │
   ▼
┌──────────────────────────────────────────────────────────────┐
│ LAYER 1.5 · POST-MODEL SANITIZER, CHECK & SURGICAL PATCH     │
│  • Deterministic Workers TS / wrangler.jsonc AST sanitizer   │
│  • 03·CHECK static & schema verifier (Forge catalog, JSONC,  │
│    ambient @cloudflare/workers-types, DO fetch signature,    │
│    KV pagination, D1PreparedStatement, balanced braces)      │
│  • 04·PATCH 1-turn targeted repair or micro→strong escalation│
└──────────────────────────────────────────────────────────────┘
   │
   ▼
┌──────────────────────────────────────────────────────────────┐
│ KERNEL · DURABLE MEMORY & EXECUTION RECEIPTS                 │
│  • SundogKernelMemory / LessonDO + counterfactual SSI pairs  │
│  • Execution-verified receipts (tsc, vitest, alchemy deploy) │
└──────────────────────────────────────────────────────────────┘
```

## Public Kernel API (`@acoyfellow/sundog/kernel` via `github:acoyfellow/sundog`)

- `runLayer05(input, options)` — Runs the `<20 µs` safety guard, classifies the task slice (`forge`, `wrangler_config`, `workers_code`, `cf_cli`, `structured_json`, `classification`, `general`), selects the model tier (routing Forge MCP to `@cf/ibm-granite/granite-4.0-h-micro` at `-77%` cost), and attaches matched Cloudflare lessons.
- `verifyClaimBeforeAct(observation, claimAction)` — Deterministic grounding gate that blocks blind autopilot (`finish` / `deploy` / `state_ok: true`) when the latest tool observation `o_t` contains an error, rollback, or non-zero exit code.
- `runLayer15(kind, message, rawOutput)` — Applies the deterministic Workers TypeScript & `wrangler.jsonc` sanitizer, runs `checkSundogOutput`, and emits a targeted `patchPrompt` when violations remain.
- `wrapModelTurn({ message, history, adapter, targetModel, memory, bypassLayer })` — End-to-end `.5 → 1.0 → 1.5` execution wrapper over any `adapter(request)` callback.
- `SundogKernelMemory` — In-memory and Durable Object-compatible lesson store, receipt ledger, and shadow-failure distiller.
