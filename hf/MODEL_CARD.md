---
license: mit
tags:
  - cloudflare
  - workers
  - mlx
  - lora
  - peft
  - edge-ai
---

# Sundog (`v0.97`)

**Prompts are wishes. Wrap any AI model in real checks.**

This repository hosts the compact model artifacts—`19–28 MB` LoRA adapters (MLX + Workers AI PEFT) and the `16.6 KB` fixed-point `INT8` edge guard—that pair with the **Sundog `.5 / 1.5` harness kernel**.

[GitHub](https://github.com/acoyfellow/sundog) · [Live Overview](https://sundog.customer0.dev) · [Chat A/B](https://sundog.customer0.dev/chat) · [Benchmarks](https://sundog.customer0.dev/bench) · [Lab](https://sundog.customer0.dev/lab)

## Artifacts

| Artifact | Path | Base / Format | Size | Key Proof |
|---|---|---|---:|---|
| **Sundog 0.7 Build** | `sundog-0.7-build/` | Qwen3.5-35B-A3B (MLX 4-bit) | 19 MB | `18/18` blind `cf-build-bench` (`$0/task`, with shield) |
| **Sundog 0.7 Field** | `sundog-0.7-field/` | Qwen3.5-35B-A3B (MLX 4-bit) | 19 MB | `24/40` raw · `36/40` shielded on API/MCP traps |
| **Workers AI PEFT** | `peft/sundog-0.7-{build,field}/` | HF PEFT `r=16` `safetensors` | 19 MB | Ready for Cloudflare Workers AI LoRA limits |
| **Sundog Warden** | `warden/warden_gen1.bin` | Fixed-point `INT8` RNN (`0` floats) | 16.6 KB | `9 µs` · `0/1,196` false denials · in-DO self-train |
| **Earlier Checkpoints** | `sundog-0.{2,3,4}-*/` | Qwen3.5-35B / Gemma-4-26B (MLX) | 19–28 MB | Historical baselines & `99/100` Forge MCP adapter |

## Kernel Proof (`v0.97` · `github.com/acoyfellow/sundog`)

- **6-Arm Ablation:** `89%` (`25/28`) vs `57%` raw (`gpt-oss-20b`), `100%` at `-50%` bill (`claude-opus-5-5`), `0/10` false corruptions.
- **White-Box Audit (`gpt-6.2-astra`):** `0/12` unpatched breaks across false corruption, multi-file `tsc`, JSONC wrangler, and Claim-Before-Act.
- **Live Cloudflare Deploys:** `9/10` live HTTPS 200s vs `4/10` raw (`5–0` H2H, `-12%` cost, `0` orphans, `10` counterfactuals).
- **State Sensitivity v2:** `81%` (`100/124`, `0` autopilot) vs `56%` raw across 124 real production failure pairs.
- **Pre-1.0 Audit (`AUDIT_V097_PASS`):** Lifts all 3 model tiers, `25/32` blind Trial B, **16/16** Kill Bench (`0%` hallucination).

## Quick Start (Apple Silicon MLX)

```bash
hf download acoyfellow/sundog --include "sundog-0.7-build/*" --local-dir ./adapters
python3 -m mlx_lm server \
  --model mlx-community/Qwen3.5-35B-A3B-4bit \
  --adapter-path ./adapters/sundog-0.7-build \
  --host 127.0.0.1 --port 8199 --temp 0.0
```

Send `"model": "default_model"` in OpenAI API requests—passing a raw model path unloads `--adapter-path` in `mlx_lm.server`.

## License

Code and adapters are MIT. Upstream base weights follow their respective licenses (Apache 2.0 / Gemma Terms).
