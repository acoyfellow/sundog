# Optional tsrs type-checker backend (`@tsrs/wasm@7.1.0`)

`kernel/typecheck.mjs` (the Layer 1.5 in-process Workers checker) now has two backends behind the same
synchronous API (`typecheckWorkersTs`, `typecheckWorkersFiles`) and the same `{ ok, errors, diagnostics, elapsedMs }`
result shape:

| Backend | Engine | Selected by |
|---|---|---|
| `tsc` (default, unchanged) | TypeScript 5.x compiler API, warm `oldProgram` + source-file cache | default |
| `tsrs` (opt-in) | [`@tsrs/wasm`](https://tsrs.customer0.dev/) 7.1.0, Apache-2.0 Rust (Oxc) port of TypeScript 7.1 compiled to WebAssembly | `SUNDOG_TS_BACKEND=tsrs` or `{ backend: "tsrs" }` |

The default stays `tsc`. This PR does not change behavior for any existing caller.

## How the tsrs backend works

- `kernel/typecheck_tsrs_worker.mjs` runs on a persistent worker thread with a 256 MB stack (the checker recurses
  deeply). It compiles `tsrs.wasm` once and caches immutable `node_modules` reads between calls.
- The main thread posts one request and blocks on `Atomics.wait`, then takes the reply with
  `receiveMessageOnPort`, so the call stays synchronous like the `tsc` path.
- Virtual files are overlaid on the real `alchemy-bench/` tree, so `alchemy`, `@alchemy.run/*`, `effect` and
  `@cloudflare/workers-types` resolve exactly as they do for `tsc`. The same `cloudflare:workers` ambient stub is used.
- Flags: `--ignoreConfig --noEmit --strict --skipLibCheck --target es2022 --lib es2022 --module esnext
  --moduleResolution bundler --types ""`.
- With `SUNDOG_TS_BACKEND=tsrs` the worker starts (and runs one throwaway warm-up check) at import time without
  blocking.
- `typescript` is now loaded lazily, so a tsrs-only process never loads the 9 MB `typescript.js`.
- Safety: option/config-level errors (diagnostics with no file) are reported as errors instead of passing silently,
  and a wasm panic or trap (exit 5) becomes a `TSRS_CRASH` error. It never reports `ok` for a crash.

## Measured results

Linux, 4 vCPU, Node v22.23.4. Probe: the conformance TS2339 Worker snippet. Each row is a fresh process, run 3 times.

| | before (`main`, tsc) | after, tsc (default) | after, tsrs |
|---|---|---|---|
| module import | 172–181 ms | 3.4–3.6 ms (lazy) | 3.0–3.3 ms |
| first check (cold) | 580–633 ms | 767–787 ms | 187–200 ms |
| **cold total (import + first)** | **757–814 ms** | **770–790 ms** | **191–203 ms** |
| **warm single file p50** | **6.1–7.2 ms** | **6.3–6.7 ms** | **25–33 ms** |
| warm single file p95 | 10.8–13.9 ms | 10.7–13.5 ms | 32–36 ms |

`node bench/tsrs_backend_bench.mjs` (receipt: `receipts/tsrs_backend_bench.json`) runs a 37-case corpus: 10 torture
cases, 17 Alchemy multi-file tasks (v0.96 + v0.97, including effect/`@alchemy.run/domain` imports), 9 negative
cases, 1 multi-file cross-file case. Each backend runs in its own process:

| | tsc | tsrs |
|---|---|---|
| ok/fail verdict agreement | — | **36/37** (only the documented DOM case differs) |
| exact diagnostic text agreement | — | 31/37 |
| corpus per-case p50 / p95 / max | 22.6 / 639 / 3514 ms | 36.6 / 1084 / 1287 ms |
| process RSS after corpus | 925 MB | 182 MB |
| install footprint | `typescript` 23.6 MB (9.1 MB `typescript.js` loaded) | `@tsrs/wasm` 10.3 MB (10.2 MB `tsrs.wasm`, zero deps) |

### Bottom line

- **The ~5 ms headline does not hold for this workload.** Each tsrs call creates a fresh wasm instance, and
  compiler state is not reused between calls (a documented `@tsrs/wasm` limit). So every check re-parses the 520 KB
  `@cloudflare/workers-types` and the ES2022 lib. Warm tsrs is about 4× slower than warm tsc, which reuses its program
  between calls.
- **tsrs wins on cold start (about 4× faster), on worst-case heavy-type files (3.5 s → 1.3 s on the effect-heavy
  Alchemy task), on memory (about 5× lower RSS), and on install size.** That suits one-shot CLI runs, short-lived
  processes and memory-constrained hosts. Long-lived servers that check many snippets should keep `tsc`.
- Dropping DOM from the lib was the biggest win: about 60 → 24 ms per warm call. With DOM, tsrs exceeded the
  kernel's 100 ms warm budget.

### Known differences (not hidden)

1. **DOM globals.** tsrs checks against Workers globals only (`--lib es2022`, matching Cloudflare's recommended
   tsconfig). `document.title` fails with TS2584 on tsrs but passes on tsc, which keeps TypeScript's default
   DOM-inclusive lib. For Workers code, tsrs is the stricter and more correct result.
2. **TypeScript 7 diagnostic wording/codes.** A missing `node:test` import is TS2307 on TS 5.x and TS2591 on TS 7.
   After a parse failure, TS 7 reports only the syntax errors, without the follow-on semantic noise. The verdict is
   the same in both cases.
3. **Parallel-load jitter.** Under `node --test`'s default 4-way file concurrency on 4 vCPU,
   `SUNDOG_TS_BACKEND=tsrs npm test` failed the existing conformance "<100 ms warm" assertion once in about 10 full
   runs (102–105 ms). Serial runs passed 8/8. The default `tsc` backend never flaked in this testing.

## Commands

```bash
npm --prefix alchemy-bench ci                 # installs typescript + @tsrs/wasm
npm test                                      # default tsc backend (68/68)
SUNDOG_TS_BACKEND=tsrs npm test               # whole suite on tsrs
node --test kernel/test/typecheck_tsrs.test.mjs
npm run bench:tsrs                            # parity + latency + footprint report
```
