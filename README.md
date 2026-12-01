# Sundog

Small owned weights (`19–38 MB` local MoE LoRAs + `16.6–60.5 KB` self-training `INT8` Durable Object models) that beat hosted cloud models on Cloudflare CLI, Workers, field API traps, and live edge triage — at `$0.00` per task, `0` cloud LLMs, and `0` GPUs on the edge.

[Executive brief](https://sundog.customer0.dev) · [Live lab & 32 receipts](https://sundog.customer0.dev/lab) · [Weights on Hugging Face](https://huggingface.co/acoyfellow/sundog) · [Guide](docs/GUIDE.md) · [Warden](#sundog-warden-166-kb-int8-guardrail--lora-router) · [Quick start](#quick-start)

## Benchmarks (Zero Mocks · Official Docker · Real Account · 0 Leftovers)

Every number below is code-graded by the unmodified official `cf-build-bench` Docker container (`cf-build-bench-toolchain:621b1c9eba5aeda4`), real `wrangler`, `tsc --noEmit --strict`, `vitest`, live `cf` CLI, and live `workerd` Durable Objects — no LLM-as-judge, `0` customer strings leaked (`PASS_ZERO_LEAK`), and verified by [`bench/verify_receipts.py`](bench/verify_receipts.py) (`32/32` receipts):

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
| Frontier Cloud (GPT / Claude / Gemini) | Cloud API | Reference ceiling | 10–12/12 | 0–16.7% | — | — | — | — |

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

Reproducible via `node warden/bench.mjs` (receipt in [`warden/warden_bench_receipt.json`](warden/warden_bench_receipt.json)):

| Approach | Pack Size | False Denials / 1,000 | Evasion Chain Recall | Evasion F1 | Unapproved Destructive Recall | LoRA Route Acc | Median / p99 Latency |
|---|---:|---:|---:|---:|---:|---:|---:|
| Naive static rule (block after secret / `--force`) | 0 B | **551.0 / 1,000** | 100.0% | — | 100.0% | — | — |
| Stateless `INT8` (`h[32] = 0`) | 16.63 KB | 252.1 / 1,000 | 48.7% | 0.560 | 78.3% | 98.2% | 9.08 / 44.71 µs |
| **Sundog Warden (`INT8` + 32B `h[32]`)** | **16.63 KB** | **`0.0 / 1,000`** | **`100.0%`** | **`1.000`** | **`100.0%`** | **`97.4%`** | **`10.17 / 18.62 µs`** |

## Quick Start

Apple Silicon Mac (`mlx-lm`), Node 20+, and Python 3.10+.

### Option A: Sundog 0.4-Build / 0.2 (`19 MB` LoRA on Qwen3.5-35B — `10/18` blind & `10/12` live `cf` CLI)

```bash
git clone https://github.com/acoyfellow/sundog && cd sundog
hf download acoyfellow/sundog --include "sundog-0.4-build/*" --local-dir ./adapters
python3 -m mlx_lm server \
  --model mlx-community/Qwen3.5-35B-A3B-4bit \
  --adapter-path ./adapters/sundog-0.4-build \
  --host 127.0.0.1 --port 8199 --temp 0.0
```

### Option B: Sundog 0.3 / 0.4-Forge (`28 MB` LoRA on Gemma-4-26B — `61/80` Workers Turn-2 & `99/100` Forge MCP)

```bash
hf download acoyfellow/sundog --include "sundog-0.3-workers/*" --local-dir ./adapters
python3 -m mlx_lm server \
  --model mlx-community/gemma-4-26b-a4b-it-4bit \
  --adapter-path ./adapters/sundog-0.3-workers \
  --host 127.0.0.1 --port 8199 --temp 0.0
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

### Run Sundog Warden + Real `workerd` MCP Dogfood Flow Locally

```bash
python3 warden/train.py
node warden/bench.mjs
node warden/hot_swap_demo.mjs
node --test warden/worker/test/worker.test.mjs
node warden/worker/e2e_mcp_dogfood.mjs
node warden/worker/e2e_do_self_train.mjs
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
