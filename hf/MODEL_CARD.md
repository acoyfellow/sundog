---
license: mit
tags:
  - cloudflare
  - workers
  - mlx
  - lora
  - moe
  - tool-calling
---

# Sundog — Cloudflare-Native Local Models & Adapters

**Sundog** is a versioned family of compact local models, `19–38 MB` MoE LoRA adapters, and a `16.63 KB` fixed-point `INT8` recurrent guardrail (**Sundog Warden**) trained for real Cloudflare engineering: live `cf` CLI operations, strict-TypeScript Cloudflare Workers, and Forge MCP schemas.

- **GitHub (code, harnesses, 32 zero-mock receipts, Warden, TriageDO, PEFT converter):** https://github.com/acoyfellow/sundog
- **Executive brief & live DO lab:** https://sundog.customer0.dev (full lab at https://sundog.customer0.dev/lab)

## Releases in This Pack

| Release | Folder | Base Model | Size | Live `cf` CLI (12) | Blind `cf-build-bench` (18) | `cf-field-bench` (40) | Workers Turn-2 (80) | Forge MCP (100) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| **Sundog 0.7 Runtime** | Single `19 MB` LoRA + static/Gotcha shield | Local MLX 4-bit (`0` cloud LLMs, official Docker) | Pack | **11/12 (91.7%, 0% halluc.)** | **18/18 (100.0%, 18/18 tsc)** | **36/40 (90.0%)** | **71/80 (88.8%)** | **99/100 (99.0%)** |
| **Sundog 0.7-Field** | `sundog-0.7-field/` | Qwen3.5-35B-A3B | 19 MB | — | — | **24/40 (60.0%)** (+30 pts vs FP8) | — | — |
| Sundog 0.6 Runtime | 3-layer shield (`cf`/`tsc`/`wrangler --dry-run`) | Local MLX 4-bit (`0` cloud LLMs) | Pack | **11/12 (91.7%, 0% halluc.)** | 16/18 (88.9%, 17/18 tsc) | — | **71/80 (88.8%)** | **99/100 (99.0%)** |
| **Sundog 0.4-Build** | `sundog-0.4-build/` | Qwen3.5-35B-A3B | 19 MB | 8/12 | 10/18 (55.6%) | — | 50/80 (`16/16` repair) | — |
| **Sundog 0.4-Soup** | `sundog-0.4-soup/` | Qwen3.5-35B-A3B | 19 MB | 10/12 (83.3%) | 8/18 | — | — | — |
| **Sundog 0.4-Soup-Build** | `sundog-0.4-soup-build/` | Qwen3.5-35B-A3B | 19 MB | — | 10/18 (55.6%) | — | — | — |
| **Sundog 0.4-Forge** | `sundog-0.4-forge/` | Gemma-4-26B-A4B | 28 MB | — | 6/18 | — | 56/80 | **99/100 (99.0%)** |
| **Sundog 0.2** | `sundog-0.2-cli/` | Qwen3.5-35B-A3B | 19 MB | 10/12 (83.3%) | 7/18 (`13/18` tsc) | — | 55/80 (68.8%) | 98/100 |
| **Sundog 0.3** | `sundog-0.3-workers/` | Gemma-4-26B-A4B | 28 MB | 5/12 | 5/18 | — | 61/80 (76.3%) | 98/100 |
| **Sundog TriageDO** | `triage/` | Pure-JS `INT8` DO | **60.53 KB** | `-89.98%` cloud LLM triage @ `92.2%` theme acc (`2.6 µs/head`, `0` GPU) | — | — | — | — |
| **Sundog Warden** | `warden/` | Fixed-point `INT8` RNN | **16.63 KB** | `0/15,548` real-trace false denials · `39 ms` median in-DO retrain | — | — | — | — |

Every live `cf` CLI run completed with **`0` leftovers**. Every coding benchmark ran real `wrangler`, `tsc --noEmit --strict`, and `vitest` with `0` contamination. `Sundog 0.4-Build` and `Sundog 0.4-Soup-Build` match Cloudflare Workers AI FP8 (`10/18`) locally in 4-bit.

## Quick Download & Run (Apple Silicon MLX)

```bash
hf download acoyfellow/sundog --include "sundog-0.4-build/*" --local-dir ./adapters
python3 -m mlx_lm server \
  --model mlx-community/Qwen3.5-35B-A3B-4bit \
  --adapter-path ./adapters/sundog-0.4-build \
  --host 127.0.0.1 --port 8199 --temp 0.0
```

> **Important `mlx_lm.server` note:** Always send `"model": "default_model"` in OpenAI API requests. Sending a base model path silently unloads `--adapter-path`.
