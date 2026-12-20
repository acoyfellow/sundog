# Sundog (`v0.97`)

**Prompts are wishes. Wrap any AI model in real checks.**

Sundog is a **Model-Agnostic Guard & Verifier** (`Layer 0.5 / 1.5`) delivered as a drop-in JavaScript library, CLI, and Cloudflare Worker proxy. It runs before and after any LLM or coding agent to block unsafe commands in `9 µs`, route easy calls cheaply, and check generated code with a real TypeScript compiler and project Fact Graph before you see it.

[Live Overview](https://sundog.customer0.dev) · [Chat A/B](https://sundog.customer0.dev/chat) · [Benchmarks](https://sundog.customer0.dev/bench) · [Lab](https://sundog.customer0.dev/lab) · [Architecture](docs/ARCHITECTURE.md)

## Architecture

```text
Layer 0.5  Before the model   16.6 KB INT8 guard (9 µs, $0) · 2 KB slice router · Claim-Before-Act · verified lessons
Layer 0.75 Flag arbiter       Hard safety floor · fast LLM false-flag judge with plain-English reason · SQLite self-training
Layer 1.0  Any model          Workers AI (Granite, GPT-OSS, Gemma, GLM), local MLX LoRAs, or frontier SOTA
Layer 1.5  After the model    Scoped AST sanitizer (0/10 false corruptions) · in-process tsc (9 ms) · 1-turn repair
```

## Proof (`v0.97` · Execution-Verified Receipts)

| Benchmark | Result | Receipt |
|---|---|---|
| **6-Arm Mechanism Ablation** (`gpt-oss-20b`) | **89%** (`25/28`) vs `57%` raw · `71%` wishes-only · `61%` regex-only · `68%` compiler-only | [`bench_ablation.json`](site/public/bench_ablation.json) |
| **Frontier SOTA + Sundog** (`claude-opus-5-5`) | **100%** (`28/28`) at **-50% bill** (`$0.068` vs `$0.137`) | [`bench_ablation.json`](site/public/bench_ablation.json) |
| **White-Box Audit + Torture Suite** (`gpt-6.2-astra`) | **0/12** unpatched breaks · **0/10** valid user TypeScript files corrupted | [`bench_redteam.json`](site/public/bench_redteam.json) |
| **Live Cloudflare Deploys (Alchemy)** | **9/10** live HTTPS 200s vs `4/10` raw (`5–0` H2H · `-12%` cost · `0` orphans · `10` counterfactuals) | [`bench_alchemy.json`](site/public/bench_alchemy.json) |
| **State Sensitivity v2** (`124` real failures) | **81%** (`100/124`, `0` autopilot) vs `56%` raw (`43–12`) | [`bench_ssi_v2.json`](site/public/bench_ssi_v2.json) |
| **3-Trial Pre-1.0 Audit** (`AUDIT_V097_PASS`) | 3/3 tiers lifted · `25/32` blind Trial B · **16/16** Kill Bench (`0%` halluc. vs `31%` raw) | [`fable-trial/verdict.json`](fable-trial/verdict.json) |
| **Edge Guard & Local LoRA** (`0` GPU) | `16.6 KB` guard (`9 µs`, `0/1,196` false denials) · `19 MB` local LoRA `18/18` blind `cf-build-bench` (`$0`) | [`receipts/`](receipts/) |

## Quick Start

Run the demo directly from GitHub:

```bash
npx github:acoyfellow/sundog demo
```

Install from GitHub (`github:acoyfellow/sundog`) and import via `@acoyfellow/sundog/kernel`:

```bash
npm install github:acoyfellow/sundog
```

```js
import { wrapModelTurn, SundogKernelMemory } from "@acoyfellow/sundog/kernel";

const result = await wrapModelTurn({
  message: "Write a strict-TS Cloudflare Worker using KV and D1.",
  adapter: myModelCall,
  memory: new SundogKernelMemory(),
});
```

Run tests and verify all `v0.97` gates from source:

```bash
git clone https://github.com/acoyfellow/sundog && cd sundog
npm test
npm run verify
node bench/verify_v097_gate.mjs
node bench/verify_ablation_gate.mjs
```

## Repo Layout

- `kernel/` — `.5 / 1.5` public API (`index.mjs`), in-process pre-warmed `tsc` (`typecheck.mjs`; opt-in `SUNDOG_TS_BACKEND=tsrs` Rust/WASM TS 7.1 backend, see `docs/tsrs-backend.md`), conformance tests
- `edge/` — `HandwiredHybridGuard`, `EdgeClassifier`, `SequenceGuard`, `ResidualAdapter`, `EdgeModelDO`, `pipeline.mjs`
- `gateway/` — Live OpenAI-compatible Cloudflare Worker + SQLite `LessonDO` (`sundog-gw.customer0.dev`)
- `site/` — Showcase web app (`/`, `/chat`, `/bench`, `/lab/*`, `/brand`)
- `bench/`, `alchemy-bench/`, `fable-trial/` — Reproducible benchmarks, live deploy harness, and pre-1.0 audit
- `docs/` — [Architecture](docs/ARCHITECTURE.md) and [Guide](docs/GUIDE.md)

## License

Code is MIT ([LICENSE](LICENSE)). Model weights follow their upstream licenses.
