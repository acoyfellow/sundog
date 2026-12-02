# Sundog

Core-agnostic outer-ring primitives, microsecond self-training `INT8` edge models (`6–60 KB`), and small owned LoRAs (`19–28 MB`) that lift any local or hosted model on Cloudflare APIs, Workers, brownfield codebases, and edge routing — with zero GPUs on the edge and zero customer data leaks.

[Overview](https://sundog.customer0.dev) · [Live lab & 54 receipts](https://sundog.customer0.dev/lab) · [Live Gateway](https://sundog-gw.customer0.dev/health) · [Weights on Hugging Face](https://huggingface.co/acoyfellow/sundog) · [Guide](docs/GUIDE.md) · [Quick start](#quick-start)

## What's New in Sundog 0.94 (Third-Party `open_reasoning` Ablation · One-Command Live E2E Demo · `54/54` Receipts)

- **Why `open_reasoning` Stays `KEEP_ON_SOTA` — Proved by Zero-Self-Preference Third-Party Frontier Judges (`bench/open_reasoning_ablation.mjs` → `receipts/gateway/open_reasoning_ablation.json`):** Tested 4 live arms on the 4 hardest `open_reasoning` tasks against Google `gemini-4-neon`, judged blind and position-balanced by **Anthropic `claude-opus-5-5`** AND **OpenAI `gpt-6.1-sol`**:
  - **`@cf/zai-org/glm-5.3` (`reasoning_effort: "high"`):** **`4/4` untruncated (`6,157` avg tokens), `3/4` Claude Opus 5.5 wins, `2/4` unanimous Claude+GPT consensus** — real lift over throttled `low` (`1/4`), now wired into `gateway/src/argo.mjs` (`sundog-gw v0.94.0`).
  - **2-Pass Weak-Critic Loop (`glm-5.3` → `@cf/openai/gpt-oss-120b` critic → `glm-5.3`):** **`0/4` Claude, `0/4` GPT** at `2.7×` more neurons (`4,103` vs `1,521`) — proves an ungrounded weaker critic actively hurts reasoning quality.
  - **Architectural law:** Verifier-backed slices (`3/4`, `75%` traffic) reach `100%` parity (`-99.8%` bill) because real verifiers reject hallucinations before promotion; unverified `open_reasoning` stays honestly `KEEP_ON_SOTA` under the `≥ 90%` cutover bar.
- **New One-Command 4-Act E2E Local Demo (`npx github:acoyfellow/sundog demo [--live]` / `npm run demo`, `demo/e2e.mjs`):** Runs the full `0.94` stack end-to-end in ~200 ms with zero mocks — Act 1 (`HandwiredHybridGuard` + `146 B` `ResidualAdapter` + fail-closed poisoned-adapter rejection in `EdgeModelDO`), Act 2 (`2.0 KB` Argo router + live `distillShadowLesson` + `--live` `sundog-gw` health), Act 3 (`First-Divergence` + `replayGroundCandidate` rollback & surgical `PATCH` pass), Act 4 (live `54/54` receipt scorecard).

## Sundog 0.93 Highlights (Full 4-Suite Frontier SOTA Parity · 146 B Zero-Init INT8 ResidualAdapter)

- **Apples-to-Apples Frontier SOTA Baselines Across All 4 `/lab` Suites:** Ran the exact same 4 frontier clouds (**Claude Opus 5.5**, **Gemini 4 Argon**, **Gemini 4 Neon**, **GPT 6.1 Sol**) live across **every** benchmark on `/lab`:
  - **Blind `cf-build-bench` (18 official Docker tasks):** All 4 frontier clouds hit **`18/18 (100%)`** — **tied by Sundog 0.7's single `19 MB` local LoRA (`18/18`, `$0/task`, `0` cloud LLMs)**, vs Workers AI FP8 base (`10/18`).
  - **Live `cf` CLI (12):** Claude Opus 5.5 `12/12`, Gemini 4 Argon `11/12`, Gemini 4 Neon `11/12`, **Sundog 0.7 Runtime `11/12` (`0%` hallucination)**, GPT 6.1 Sol `10/12`.
  - **Workers Micro (80):** Gemini 4 Argon `78/80 (97.5%)`, Claude Opus 5.5 `77/80 (96.3%)`, Gemini 4 Neon `77/80 (96.3%)`, GPT 6.1 Sol `74/80 (92.5%)` (1-shot) vs Sundog 0.5 Runtime `71/80 (88.8%)` Turn-2.
  - **Forge MCP (100):** All 4 frontier clouds `100/100` vs Sundog local LoRAs `99–100/100`.
- **`146`-Byte Zero-Init `INT8` `ResidualAdapter` + True Bitwise Gate-0 Parity (`edge/residual-adapter.mjs`, `edge/do.mjs`):** A controlled 3-arm ablation on frozen `warden_gen1.bin` (`receipts/edge/residual_adapter_ablation.json`) proved that a **depth-1 `146 B` (`0.86%` of base) zero-init `INT8` residual head** drives **`87.69% → 100.00%` TPR (`32 → 0` missed distractor-padded attacks) at `0.00%` FPR and `5.75 µs/step`** with **`0/384` bitwise state+logit mismatches at `gQ=0`** (whereas depth-2 `WorkspaceEntry` without a logit head gave `0.00%` lift at `13.82 µs/step`).
- **Straggler-First Batching (`bench/straggler_batch.mjs`):** Dispatches heaviest prompts first while preserving output indices; wired into `bench/argo_gateway_bench.mjs`.

## Sundog 0.92 Highlights (Live Gateway Shadow-Diff Self-Healing · 2-Judge Safety Panel)

Sundog `0.92` hardens **Argo for AI Gateway** (`gateway/src/argo.mjs`, `gateway/src/handler.mjs`, `gateway/src/index.mjs`, `gateway/test/argo_worker.test.mjs`) to eliminate every gap between benchmark and production Worker:

- **Zero-Leak Live `LessonDO` Self-Healing on Disjoint Held-Out Tasks (`10/12 → 12/12`):** `distillShadowLesson()` synthesizes purely structural JSON rules from real `(sotaObj, ossObj)` shadow diffs (zero benchmark words in `gateway/src/argo.mjs`). On live `https://sundog-gw.customer0.dev/v1/argo/shadow`, a single failure on a disjoint discovery prompt (`subsystem: telemetry`) triggered verify-before-promote replay (`FAIL → PASS`) into live SQLite `LessonDO` and lifted **12 unseen held-out `structured_json` tasks** from **`10/12 (83.3%)` bare → `12/12 (100.0%)` healed** (`12/12` lesson hits, `0` escalations).
- **Worker-Benchmark Parity & Fail-Closed `open_reasoning`:** Shared `buildWorkersAiPayload()` (`reasoning_effort: "low"` for `@cf/zai-org/glm-5.3`), shared `estimateWorkersAiCostUsd()` (real neuron billing), fail-closed `open_reasoning` grading when no blind judge is attached, and `gateway/test/argo_worker.test.mjs` (`4/4` tests).
- **Independent 2-Judge Blind Panel (Eliminating Self-Preference Bias):** Every `open_reasoning` pair (`glm-5.3` vs full-budget `6,144`-token `gemini-4-neon`) is judged position-balanced by **both** an independent non-Gemini model (`@cf/openai/gpt-oss-120b`: **`6/12 = 50.0%`** win/tie) and `gemini-4-neon` (**`2/12 = 16.7%`**). Even removing Google self-preference bias, `open_reasoning` stays far below `90%` (`1/12` consensus; naive keyword rubric passed `9/12`) → **`KEEP_ON_SOTA`** (`0` unsafe cutovers).

## Sundog 0.9 Highlights (Glass-Box Hybrid Guard · First-Divergence Grounding · Workers Micro 80)

- **`HandwiredHybridGuard` (`sundog/edge`, `edge/handwired-guard.mjs`)** — A branchless, inspectable `45`-cell / `34`-op safety circuit paired with `SequenceGuard` (`17,032 B` `INT8` RNN): bit-for-bit input-journal replay, live cell inspection, zero-shot hard-law catching, and a built-in **Mutant Court** (`enumerateMutantSites`, `findFirstDivergence`, `shrinkFailingJournal`, `runMutantCourt`).
- **First-Divergence Shrinking + Replay Grounding (`runtime/patch.mjs`)** — `extractFirstDivergence()`, `autoLocateFocusLine()`, `findUniqueTrimmedMatch()`, and `replayGroundCandidate()` (requiring fail-before → pass-after verification) so edits stay surgical and false-pass claims are rejected before promotion.
- **`ReflectiveEvolver` (`sundog/runtime/evolve`, `runtime/evolve.mjs`)** — GEPA-style Pareto frontier tracking over accuracy × cost × latency with verify-before-promote reflection.

| Sundog 0.9–0.94 Proof | Repro Command | Verified Result |
|---|---|---|
| **One-Command 4-Act E2E Demo (`demo/e2e.mjs`)** | `npm run demo` (or `npx github:acoyfellow/sundog demo --live`) | Real `HandwiredHybridGuard` + `146 B` `ResidualAdapter` (poison rejected fail-closed) + `2.0 KB` Argo router + `replayGroundCandidate` (`FAIL → PASS`) in ~200 ms |
| **`open_reasoning` 4-Arm 3rd-Party Audit (`bench/open_reasoning_ablation.mjs`)** | `node bench/open_reasoning_ablation.mjs` | Zero-self-preference blind judges (`claude-opus-5-5` + `gpt-6.1-sol` vs `gemini-4-neon`): `glm-5.3` `high` **`3/4` Claude · `2/4` consensus** (`4/4` untruncated) vs `low` `1/4`, `gpt-oss-120b` `0/4`, weak-critic 2-pass `0/4` → `KEEP_ON_SOTA` ([receipt](receipts/gateway/open_reasoning_ablation.json)) |
| **ResidualAdapter 3-Arm Ablation (`edge/residual-adapter.mjs`)** | `node bench/residual_adapter_ablation.mjs` | Frozen `17,032 B` `warden_gen1.bin` + **`146 B` (`0.86%`) depth-1 zero-init `INT8` residual head**: **`384/384` bitwise Gate-0 exact**, **`87.69% → 100.00%` TPR (`0%` FPR)** in `5.75 µs/step` vs depth-2 `WorkspaceEntry`-only `87.69%` (`13.82 µs/step`) ([receipt](receipts/edge/residual_adapter_ablation.json)) |
| **Argo for AI Gateway `0.92` (live `sundog-gw`)** | `node bench/argo_gateway_bench.mjs` | `2.0 KB` `EdgeClassifier` **`48/48 (100%)`**; live `sundog-gw` `LessonDO` self-healed held-out `structured_json` **`10/12 (83.3%) → 12/12 (100%)`** from a disjoint failure; **`3/4` slices (`75%` traffic) hit `36/36 (100%)` bit-for-bit parity** (`3.1×–3.4×` faster p50, **`-99.8%`** bill on switched: `$1,332.12 → $2.70`); 2-judge blind panel (`gpt-oss-120b` `6/12`, `gemini-4-neon` `2/12`, `1/12` consensus vs `9/12` naive rubric) held `open_reasoning` as `KEEP_ON_SOTA` ([receipt](receipts/gateway/argo_shadow_cutover.json)) |
| **Glass-Box Hybrid Safety Circuit** | `node bench/handwired_hybrid_bench.mjs` | `0/1,196` real dev false denials (`9.79 µs` p50), `100%` bit-exact replay across `1,200` workflows, `3/3` zero-shot novel exfil caught on gen 1, Mutant Court `32/35` killed (`91.43%`) ([receipt](receipts/edge/handwired_hybrid_guard.json)) |
| **First-Divergence + Replay Grounding** | `node bench/first_divergence_lift.mjs` | **`8/10 (80%)`** on real `git-time-machine` repos (beats `0.8`'s `7/10` and bare `3/10` at lower cost: `819.32n` vs `885.99n`, `100%` grounded precision, `14` false claims rejected) ([receipt](receipts/brownfield/first_divergence_lift.json)) |
| **Workers Micro (80) Live WAI Eval** | `node bench/workers_micro_80.mjs` | Live Workers AI `gpt-oss-20b` `20/80 (25.0%) → 41/80 (51.25%, +21 tasks)` via Turn-2 First-Divergence Repair — quantifying the `+30`-task (`+37.5 pt`) lead of Sundog's `19 MB` local LoRA (`71/80`, `$0.00`) ([receipt](receipts/micro/micro_t2_sundog_09_runtime.json)) |

## Sundog 0.8 (7 Drop-In Primitives · Core-Agnostic Outer Ring)

Sundog 0.8 generalizes the outer ring into **7 reusable, zero-dependency JavaScript primitives** exported directly from `sundog` (`edge/`, `runtime/`, `gateway/`):

- **`EdgeClassifier` (`sundog/edge`)** — Multi-head / single-head `INT8` classifier with confidence-margin abstention (`abstainLabel`), training in milliseconds with zero Python and zero GPUs.
- **`SequenceGuard` (`sundog/edge`)** — `16.63 KB` fixed-point `INT8` recurrent sequence model with a `32`-byte cross-step memory vector (`h[32]`).
- **`EdgeModelDO` (`sundog/edge`)** — Self-training Durable Object controller with automatic zero-regression promotion gating and instant hot-swap.
- **`LessonStore` (`sundog/runtime/lessons`)** — Append-only JSONL lesson memory with verify-before-promote gating and prefix-cache-safe tail attachment (`attachLessonsTail`).
- **`PatchLoop` (`sundog/runtime/patch`)** — Surgical `<<<SEARCH/===>>>REPLACE` and line-addressed `PATCH` repair helpers driven by real compiler and test failures.
- **`CascadeRouter` (`sundog/runtime/cascade`)** — Fast-core-first routing that escalates only low-confidence or failing outputs to a larger core.
- **`SundogGateway` (`gateway/`)** — Live OpenAI-compatible Cloudflare Worker + SQLite `LessonDO` wrapping Workers AI (`https://sundog-gw.customer0.dev`).

### 1. Live Workers AI 5-Core Bakeoff + `CascadeRouter` (`40` Production API Traps)

Reproducible via `node bench/wai_cascade_bakeoff.mjs` ([`receipts/cores/wai_cascade_bakeoff.json`](receipts/cores/wai_cascade_bakeoff.json)). Every model runs head-to-head Bare vs. Sundog Outer Ring (prefix-cache-safe tail lessons, zero retries):

| Live Workers AI Core | Bare | + Sundog Outer Ring | Lift | Bare Neurons | Sundog Neurons |
|---|---:|---:|---:|---:|---:|
| `@cf/ibm-granite/granite-4.0-h-micro` | 4/40 (10.0%) | **31/40 (77.5%)** | **+27 (+67.5 pts)** | 106.7 | **116.6** |
| `@cf/openai/gpt-oss-20b` | 6/40 (15.0%) | **29/40 (72.5%)** | **+23 (+57.5 pts)** | 1,157.3 | **1,055.9 (-8.8%)** |
| `@cf/deepseek-ai/deepseek-v4.1-flash` | 7/40 (17.5%) | **23/40 (57.5%)** | **+16 (+40.0 pts)** | 4,912.3 | **3,495.4 (-28.8%)** |
| `@cf/google/gemma-4-26b-a4b-it` | 4/40 (10.0%) | **18/40 (45.0%)** | **+14 (+35.0 pts)** | 1,337.6 | **1,254.7 (-6.2%)** |
| `@cf/zai-org/glm-4.7-flash` | 2/40 (5.0%) | **11/40 (27.5%)** | **+9 (+22.5 pts)** | 1,738.9 | **1,716.3 (-1.3%)** |
| **`CascadeRouter` (`granite → gpt-oss-20b`)** | — | **31/40 (77.5%)** | **Escalated 4/40 (10%)** | — | **260.3 (4.1× cheaper than gpt-oss-20b)** |

### 2. Cross-Model Autonomous Self-Learning Transfer

Reproducible via `node bench/cross_model_transfer.mjs` ([`receipts/reflex/cross_model_transfer.json`](receipts/reflex/cross_model_transfer.json)). Core A (`granite-4.0-h-micro`) starts with **0 lessons**, learns from live verifier diagnostics, and promotes only rules that flip `FAIL → PASS` on replay (`1/5 → 4/5`, `3` promoted, `1` honestly rejected). Swapping completely to Core B (`gpt-oss-20b`) on unseen held-out prompts lifts Turn-1 pass rate from **`0/5 (0%) → 3/5 (60%)` (`+60 pts`, `3/3` on every promoted family)**.

### 3. 10-Task Real `git-time-machine` Brownfield Bench

Reproducible via `node bench/git_time_machine.mjs` ([`receipts/brownfield/git_time_machine.json`](receipts/brownfield/git_time_machine.json)). Ten real historical commits replayed from `commit~1` in isolated `/tmp` worktrees across `sundog`, `spore`, `customer0`, and `feedback-board`, graded by real `node --test` suites and behavioral checks: **Bare `granite-4.0-h-micro` `3/10 (30.0%)` → Sundog Outer Ring (`PatchLoop` + `LessonStore` + `CascadeRouter`) `7/10 (70.0%)` (`+40.0 pts`)**.

### 4. Three-Domain `sundog/edge` Proof (`0` GPU · `0` Python)

Reproducible via `node bench/edge_three_domains.mjs` ([`receipts/edge/three_domains.json`](receipts/edge/three_domains.json)):

| Domain | Primitive | Pack Size | Key Result | Latency |
|---|---|---:|---|---:|
| Agent Security Guardrail | `SequenceGuard + EdgeModelDO` | 16.63 KB | `0/1,200` false denials · `100%` exfil recall · `69.35 ms` self-train | `7.21 µs` p50 |
| Multi-Head Feedback Triage | `EdgeClassifier + EdgeModelDO` | 60.53 KB | `92.2%` high-conf acc · `-89.98%` cloud LLM calls | `2.60 µs/head` |
| Intent / Voice Opener Router | `EdgeClassifier (abstain='other')` | 6.21 KB | `4.97 ms` train · `92.22%` balanced acc · `0.0%` confidently wrong | `3.25 µs` p50 |

## Benchmarks (Zero Mocks · Official Docker · Real Account · 0 Leftovers)

Every number below is code-graded by the unmodified official `cf-build-bench` Docker container (`cf-build-bench-toolchain:621b1c9eba5aeda4`), real `wrangler`, `tsc --noEmit --strict`, `vitest`, live `cf` CLI, live Workers AI, live frontier clouds (`claude-opus-5-5`, `gemini-4-argon`, `gemini-4-neon`, `gpt-6.1-sol`), and live `workerd` Durable Objects — no LLM-as-judge, `0` customer strings leaked (`PASS_ZERO_LEAK`), and verified by [`bench/verify_receipts.py`](bench/verify_receipts.py) (`54/54` receipts):

| Model | Artifact | Base / Runtime | Live `cf` CLI (12) | Halluc. | Blind `cf-build-bench` (18) | `cf-field-bench` (40) | Workers Turn-2 (80) | Forge MCP (100) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| **Sundog 0.7 Runtime** | Single `19 MB` LoRA + static/Gotcha shield | Local MacBook (`0` cloud LLMs, official Docker) | **11/12 (91.7%)** | **0.0%** | **18/18 (100.0%)** (`18/18` tsc) | **36/40 (90.0%)** | **71/80 (88.8%)** | **99/100** |
| **Sundog 0.7-Field** | `19 MB` LoRA (raw weights, no shield) | Qwen3.5-35B-A3B (MLX 4-bit) | — | — | — | **24/40 (60.0%)** | — | — |
| Sundog 0.6 Runtime | 3-layer shield (`cf` + `tsc` + `wrangler --dry-run`) | Local MacBook (`0` cloud LLMs) | **11/12 (91.7%)** | **0.0%** | 16/18 (88.9%) (`17/18` tsc) | — | **71/80 (88.8%)** | **99/100** |
| Sundog 0.5 Runtime | Multi-adapter runtime + Warden + `tsc`/`cf` preflight | Local MacBook (`0` cloud LLMs) | **11/12 (91.7%)** | **0.0%** | 14/18 (77.8%) | — | **71/80 (88.8%)** | **99/100** |
| **Sundog 0.4-Build** | `19 MB` LoRA (raw) | Qwen3.5-35B-A3B (MLX 4-bit) | 8/12 (66.7%) | — | 10/18 (55.6%) | — | 50/80 (`16/16` repair) | — |
| **Sundog 0.4-Soup** | `19 MB` LoRA soup (raw) | Qwen3.5-35B-A3B (MLX 4-bit) | 10/12 (83.3%) | 50.0% | 8/18 (44.4%) | — | — | — |
| **Sundog 0.4-Forge** | `28 MB` LoRA (raw) | Gemma-4-26B-A4B (MLX 4-bit) | — | — | 6/18 (33.3%) | — | 56/80 (70.0%) | **99/100** |
| **Sundog 0.2** | `19 MB` LoRA (raw) | Qwen3.5-35B-A3B (MLX 4-bit) | 10/12 (83.3%) | 25.0% | 7/18 (`13/18` tsc) | — | 55/80 (68.8%) | 98/100 |
| **Sundog 0.3** | `28 MB` LoRA (raw) | Gemma-4-26B-A4B (MLX 4-bit) | 5/12 (41.7%) | 83.3% | 5/18 | — | 61/80 (76.3%) | 98/100 |
| Qwen3.5-35B-A3B (Base) | Unmodified | Local MacBook (MLX 4-bit) | 6/12 (50.0%) | 91.7% | 5/18 (`7/18` tsc) | 8/40 (20.0%) | 54/80 (67.5%) | 98/100 |
| Gemma-4-26B-A4B (Workers AI) | Unmodified | Workers AI FP8 | 4/12 (33.3%) | 58.3% | 10/18 (55.6%) | 12/40 (30.0%) | — | — |
| Qwen3.8-27B (Workers AI) | Unmodified | Workers AI FP8 | 7/12 (58.3%) | 41.7% | 10/18 (55.6%) | 10/40 (25.0%) | — | — |
| Frontier Cloud (Claude Opus 5.5 / Gemini 4 Argon & Neon / GPT 6.1 Sol) | Cloud API | Reference ceiling | 10–12/12 | 0–16.7% | **18/18 (100.0%)** | — | **74–78/80 (1-shot)** | **100/100** |

### Self-Training `60.5 KB` `INT8` `TriageDO` + Workers AI PEFT Export (`Sundog 0.7`)

- **`triage/` (`TriageDO` inside live `workerd` DO SQLite):** Pure-JS `INT8` 3-head classifier (`61,984 B` = `60.53 KB`) self-trains across 4 continual chronological waves (`411 ms` total in-DO train, `0` Python, `0` GPU) and scores unseen future reports at **`2.60 µs/head`** (`7.80 µs/row` for all 3 heads combined): **Theme `92.2%` high-conf acc saving `89.98%` of cloud LLM calls**, **Product `93.41%` acc (`-81.07%` calls)**, **Severity `84.28%` acc (`-82.18%` calls)** ([`receipts/triage_edge_do.json`](receipts/triage_edge_do.json)).
- **`tools/mlx_to_peft.py` (Workers AI PEFT Export):** Deterministic MLX → Hugging Face PEFT `safetensors` exporter producing `18.58–28.38 MB` `r=16` adapters verified against Workers AI LoRA limits (`r <= 32`, `< 300 MB`, [`receipts/workers_ai_peft_audit.json`](receipts/workers_ai_peft_audit.json)).

Every live `cf` CLI receipt above left **`0` resources** behind (`total_leftovers = 0`).

## Sundog Warden: 16.6 KB `INT8` Guardrail + LoRA Router

Inspired by [Alexey Fateev's (`alesha-pro`) 21 KB recurrent `INT8` eBPF LSM warden](https://x.com/superalesha/status/2126747754898579601) and Jev-style micro-decision models, [`warden/`](warden/) brings **stateful microsecond decision models** directly into Cloudflare agent & Worker request paths:

- **16.63 KB binary weight pack (`17,032` bytes), `0` floats at inference:** Fixed-point Q6 `INT8` forward pass (`FNV-1a` 3-gram + token hashing → `64` emb + `32`-byte recurrent state `h[32]` → `64` hidden → 4 guardrail heads + 4 Sundog LoRA router heads in parallel).
- **32-byte per-session memory (`h[32]`):** Survives across multi-step tool calls, subshells, and Cloudflare Worker isolates (fits inside a 44-char base64 header or KV value). Remembers whether the agent touched `.dev.vars`/secrets or received `approval_granted` earlier in the session.
- **Zero-GPU in-Durable-Object self-training (`0` Python, `0` GPUs, `0` restart):** `warden/trainer.mjs` and `warden/worker/src/trainer.ts` run pure-JS BPTT warm-start fine-tuning + a `1,000+`-workflow `0`-float `INT8` regression gate directly inside a Cloudflare Durable Object (`444–1,308 ms` in `workerd`), promoting `gen 1 → gen 4` across 3 consecutive unseen exfiltration families (`dns_tunnel_exfil`, `git_mirror_exfil`, `raw_socket_tar_exfil`) with **`0/3,006` total false denials** and `100%` retention ([`receipts/warden_do_self_train.json`](receipts/warden_do_self_train.json)). Try it live on [`https://sundog.customer0.dev/#warden-lab`](https://sundog.customer0.dev/#warden-lab).

### Benchmark Across `3,840` Unseen Multi-Step Cloudflare Agent Workflows

Reproducible via `node warden/bench.mjs` (pure JS, zero Python needed — receipt in [`warden/warden_bench_receipt.json`](warden/warden_bench_receipt.json)):

| Approach | Pack Size | False Denials / 1,000 | Evasion Chain Recall | Evasion F1 | Unapproved Destructive Recall | LoRA Route Acc | Median / p99 Latency |
|---|---:|---:|---:|---:|---:|---:|---:|
| Naive static rule (block after secret / `--force`) | 0 B | **330.4 / 1,000** | 100.0% | — | 58.5% | — | — |
| Stateless `INT8` (`h[32] = 0`) | 16.63 KB | 0.0 / 1,000 | 100.0% | 1.000 | 100.0% | 96.3% | 5.21 / 56.79 µs |
| **Sundog Warden (`INT8` + 32B `h[32]`)** | **16.63 KB** | **`0.0 / 1,000`** | **`100.0%`** | **`1.000`** | **`100.0%`** | **`97.5%`** | **`5.12 / 8.04 µs`** |

## Quick Start

Apple Silicon Mac (`mlx-lm`) and Node 20+ (no Python needed for Warden, TriageDO, or `runtime/server.mjs`).

### Option A: Sundog 0.7 Runtime (`18/18` blind Workers + `11/12` live `cf` CLI + `36/40` field traps)

```bash
git clone https://github.com/acoyfellow/sundog && cd sundog
hf download acoyfellow/sundog --include "sundog-0.7-build/*" --local-dir ./adapters
./serve/run_sundog.sh 0.7-build
# In a second terminal, start the Sundog 0.7 shielded runtime on :8198:
./serve/run_sundog.sh 0.7
```

### Option B: Sundog 0.7-Field (`19 MB` LoRA on Qwen3.5-35B — `24/40` raw / `36/40` with shield on API/MCP traps)

```bash
hf download acoyfellow/sundog --include "sundog-0.7-field/*" --local-dir ./adapters
./serve/run_sundog.sh 0.7-field
```

Then talk to `http://127.0.0.1:8199/v1/chat/completions` with any OpenAI client — **always pass `"model": "default_model"`**:

```bash
curl http://127.0.0.1:8199/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "default_model",
    "temperature": 0,
    "messages": [
      {"role": "system", "content": "Cloudflare platform engineer."},
      {"role": "user", "content": "Write a strict-TS Cloudflare Worker using D1 + KV cache-aside."}
    ]
  }'
```

### Run Sundog Warden & TriageDO Locally (0 GPUs)

```bash
node warden/bench.mjs
node warden/hot_swap_demo.mjs
node --test test/invariants.test.mjs
node --test warden/worker/test/worker.test.mjs
node warden/worker/e2e_mcp_dogfood.mjs
node warden/worker/e2e_do_self_train.mjs
node triage/worker/e2e_triage_do.mjs
```

`e2e_mcp_dogfood.mjs` boots real `wrangler dev --local` (`workerd`) composing **Cloudflare Workers + SQLite Durable Objects (`WardenSessionDO` holding `h[32]` + `ringbuf_events`) + Workers KV (`WARDEN_KV`) + Streamable HTTP MCP JSON-RPC 2.0 (`POST /mcp`)**, verifies benign dev allow, multi-step exfil blocking, unapproved vs. approved destructive `cf` CLI gating, LoRA routing headers, and live `2.91 s` CPU retrain → `POST /weights/swap` KV hot-swap (`gen 1 → gen 2`) with **zero Worker restart** (receipt in [`warden/worker/e2e_mcp_dogfood_receipt.json`](warden/worker/e2e_mcp_dogfood_receipt.json)).

### Verify All Benchmark Receipts

```bash
python3 bench/verify_receipts.py
node --test bench/cf-cli-bench/tests/safety.test.mjs
```

## Limits (Honest Receipts)

- **`mlx_lm.server` adapter rule:** Sending a raw model path instead of `"model": "default_model"` silently unloads `--adapter-path`.
- **4-bit quantization ceiling:** Unmodified local 4-bit MLX `Gemma-4-26B-A4B` scores `8/18` blind vs. `10/18` on Workers AI FP8 (`-2/18` is pure 4-bit quantization loss).
- **Specialist tradeoff:** No single SFT checkpoint yet leads every suite simultaneously (`Sundog 0.2` leads live `cf` CLI, `Sundog 0.3` leads Workers Turn-2, `Sundog 0.3-beta` leads Forge MCP). Pairing specialist adapters with **Sundog Warden's `10 µs` router** gives the best of each without catastrophic forgetting.
- **Warden dataset scope:** The `3,840`-workflow benchmark in `warden/` uses disjoint held-out templates (`dataset.py`) to prove fixed-point recurrent state vs. stateless & static rules; production deployments should seed the ring-buffer loop with real organization MCP/`cf` audit traces.

## Repo Layout

- `README.md`, `docs/GUIDE.md` — benchmark receipts, architecture, and honest *"what didn't help"* log
- `hf/MODEL_CARD.md` — Hugging Face model card ready for `acoyfellow/sundog`
- `warden/` — `16.6 KB` fixed-point `INT8` recurrent guardrail + LoRA router (`train.py`, `runtime.mjs`, `bench.mjs`, `hot_swap_demo.mjs`, and strict-TS Cloudflare Worker in `warden/worker/`)
- `bench/` — `cf-cli-bench` harness + `verify_receipts.py`
- `receipts/` — sanitized zero-mock JSON receipts across all 4 suites
- `site/` — Effect v4 + `@effect/ui` + Tailwind v4 interactive showcase
- `demo/` — uncut 1-screen browser + terminal live demo

## License

Code is MIT ([LICENSE](LICENSE)). Base model weights follow their respective upstream licenses (Apache 2.0 / Gemma Terms).
