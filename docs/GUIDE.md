# Sundog Technical Guide

Everything behind the numbers in [README.md](../README.md): how Sundog is trained on a single Apple Silicon MacBook, how each zero-mock suite is graded, and what did **not** help.

## Architecture: Dense-Keys MoE LoRA

Both `Sundog 0.2` (on `Qwen3.5-35B-A3B`, 3B active) and `Sundog 0.3` (on `Gemma-4-26B-A4B`, 4B active) freeze all sparse routed experts and adapt only the top 12–16 dense attention and MLP projections (`self_attn.{q,k,v,o}_proj`, `mlp.{gate,up,down}_proj`, rank `16`).

- **Tiny footprint:** `19 MB` (`Sundog 0.2`, `4.87M` params) and `28–38 MB` (`Sundog 0.3`, `7.43M–9.93M` params).
- **Local M4 Pro training:** Runs in `9–73 min` at batch size 1 with gradient checkpointing and a `1 GB` MLX Metal cache cap, keeping memory flat with zero swap growth.
- **Exact tool-call formatting:**
  - `Qwen3.5` targets native XML `<tool_call><function=...>`.
  - `Gemma-4` requires OpenAI tool arguments converted to dicts so `chat_template.jinja` renders native `<|tool_call>call:fn{...}<tool_call|>` and preserves native EOS token `50` (`<|tool_response>`).

## Zero-Mock Grading Suites

Every single metric in `receipts/` comes from real execution — never LLM-as-judge:

1. **Live `cf` CLI (12 tasks):** Runs the real `cf` CLI against a real Cloudflare account across KV, R2, D1, Queues, Vectorize, Workers, and schema discovery. Every task verifies real created state and enforces **`0` leftovers** on cleanup.
2. **Blind `cf-build-bench` (18 tasks):** Unseen full-stack Workers repos graded by real `wrangler`, `tsc --noEmit --strict`, and `vitest` inside an isolated sandbox.
3. **Workers Micro (80 tasks, 1-shot + Turn-2 repair):** 5 families (`cfg`, `http`, `storage`, `stateful`, `repair`) graded by `@cloudflare/vitest-pool-workers`.
4. **Forge MCP (100 tasks):** Deterministic schema + argument validator running at `0.005 ms` median per check.

All training sets pass exact + normalized prompt deduplication (`0` contamination across `180–218` held-out benchmark prompts).

## What Didn't Help (Saved Receipts)

Publishing only winning numbers hides the real engineering lessons. Every ablation below is preserved in `receipts/`:

1. **Sending a raw model path to `mlx_lm.server` silently unloads LoRA adapters.** `mlx_lm/server.py` only binds `--adapter-path` to `"model": "default_model"`. Passing the base model path evaluates the unmodified base while logging HTTP 200.
2. **4-bit local QAT quantization costs `-2/18` blind tasks vs. cloud FP8.** Benchmarking raw unmodified local 4-bit `gemma4_26b_a4b_qat_4bit` (`enable_thinking: true`) scored `8/18 (44.4%)` vs. Workers AI FP8's `10/18 (55.6%)`. That cleanly separates quantization loss from adapter forgetting.
3. **Non-thinking SFT suppresses Gemma-4's `<|channel>thought` scratchpad.** Re-enabling `enable_thinking: true` at inference after non-thinking SFT matched non-thinking turn-for-turn.
4. **Replacing Gemma-4's native `<|tool_response>` (EOS token `50`) with `<turn|>` (token `106`) breaks multi-turn loops.** In `Sundog 0.3-think-1`, swapping token `50` for token `106` caused `13/18` blind tasks to terminate at turn 2. Restoring token `50` in `Sundog 0.3-think-2` immediately restored `3–6` turn loops and flipped `d1-crud`.
5. **Small synthetic sets overfit fast.** Training `500` steps on `107` unique self-distilled thinking rows dropped `val_loss` to `0.092` while hurting generalization (`1/12` CLI, `5/18` blind). Diverse `1,300–2,900` row drift-filtered mixes (`Sundog 0.2` and `Sundog 0.3`) generalized dramatically better (`10/12` CLI and `61/80` Workers Turn-2).
6. **One adapter rarely wins every axis simultaneously.** `Sundog 0.2` wins live `cf` CLI (`10/12`) and strict `tsc` (`13/18`), `Sundog 0.3` wins Workers Turn-2 (`61/80`), `Sundog 0.3-beta` wins Forge (`99/100`), and base Gemma-4 holds strong general coding (`8/18` local / `10/18` FP8). That is why `warden/` pairs a tiny `<21 KB` fixed-point `INT8` microsecond classifier/router with specialist adapters instead of forcing one SFT checkpoint to carry everything.
