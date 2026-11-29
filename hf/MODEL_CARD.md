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

**Sundog** is a versioned family of compact local models and `19–38 MB` MoE LoRA adapters trained for real Cloudflare engineering: live `cf` CLI operations, strict-TypeScript Cloudflare Workers, and Forge MCP schemas.

Code, zero-mock harnesses, verifiable receipts, interactive showcase, and **Sundog Warden** (`<21 KB` recurrent `INT8` guardrail + LoRA router): **https://github.com/acoyfellow/sundog**

## Releases in This Pack

| Release | Artifact | Base Model | Size | Live `cf` CLI (12) | Blind `cf-build-bench` (18) | Workers Turn-2 (80) | Forge MCP (100) |
|---|---|---|---:|---:|---:|---:|---:|
| **Sundog 0.1** | `v0.1/mlx-4bit` | Qwen3.5-4B (fused) | 2.2 GB | 1/12 | 2/18 | 35/80 (43.8%) | 98/100 |
| **Sundog 0.2** | `v0.2/mlx-lora` | Qwen3.5-35B-A3B | 19 MB | **10/12 (83.3%)** | 7/18 (`13/18` tsc) | 55/80 (68.8%) | 98/100 |
| **Sundog 0.3-alpha** | `v0.3-alpha/mlx-lora` | Gemma-4-26B-A4B | 28 MB | 5/12 | **8/18 (44.4%)** | — | — |
| **Sundog 0.3-beta** | `v0.3-beta/mlx-lora` | Gemma-4-26B-A4B | 38 MB | 7/12 | 5/18 | 53/80 (66.3%) | **99/100** |
| **Sundog 0.3** | `v0.3/mlx-lora` | Gemma-4-26B-A4B | 28 MB | 5/12 | 5/18 | **61/80 (76.3%)** | 98/100 |

Every live `cf` CLI run completed with **`0` leftovers**. Every coding benchmark ran real `wrangler`, `tsc --noEmit --strict`, and `vitest`.

## Quick Download & Run (Apple Silicon MLX)

```bash
hf download acoyfellow/sundog --include "v0.2/*" --local-dir ./adapters
python3 -m mlx_lm server \
  --model mlx-community/Qwen3.5-35B-A3B-4bit \
  --adapter-path ./adapters/v0.2/mlx-lora \
  --host 127.0.0.1 --port 8199 --temp 0.0
```

> **Important `mlx_lm.server` note:** Always send `"model": "default_model"` in OpenAI API requests. Sending a base model path silently unloads `--adapter-path`.
