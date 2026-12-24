# AGENTS.md

Follow this path for every change in `sundog`. Machine-enforced rules live in code (`scripts/enforce-laws.mjs`, `scripts/verify-drift-lock.mjs`, `.ast-grep/rules/`), not prose.

## Done Looks Like

1. `node scripts/enforce-laws.mjs` exits `0` (ADRs, registry, zero duplicate owners, zero disable comments, zero skipped tests, zero bypass flags).
2. `node scripts/verify-drift-lock.mjs` exits `0` (all 7 `spock` specs pass both `model ok` and `model broken`, and no modeled owner drifted from `specs/drift-lock.json`).
3. `node scripts/run-affected.mjs` exits `0` (scoped tests + specs for non-core changes; full suite + E2E + fuzz for core paths or protected guards; fast law-only pass when no golden path changed).
4. `npm --prefix site run typecheck` exits `0` when touching `site/`.

## Golden Path Registry

Source of truth: [`paths/registry.json`](paths/registry.json).

| Path ID | Core | Spec | Primary Owners |
|---|---|---|---|
| `kernel-turn` | yes | `specs/kernel_turn.spock` | `kernel/index.mjs`, `kernel/typecheck.mjs`, `kernel/typecheck_tsrs_worker.mjs`, `edge/pipeline.mjs`, `edge/sanitize_helpers.mjs`, `edge/check_helpers.mjs` |
| `warden-edge-guard` | yes | `specs/warden_edge_guard.spock` | `warden/core.mjs`, `warden/runtime.mjs`, `warden/worker/src/index.ts`, `edge/handwired-guard.mjs`, `edge/sequence-guard.mjs` |
| `fact-graph-verify` | yes | `specs/fact_graph_verify.spock` | `kernel/fact_graph.mjs`, `kernel/semguard.mjs`, `bin/sundog.mjs`, `pi-extension/sundog.ts` |
| `gateway-argo` | no | `specs/gateway_argo.spock` | `gateway/src/handler.mjs`, `gateway/src/lesson-do.mjs`, `gateway/src/argo.mjs`, `gateway/src/index.mjs` |
| `site-chat-ab` | no | `specs/site_chat_ab.spock` | `site/worker/index.mjs`, `edge/cosm.mjs`, `site/src/{ChatPage,ShowcaseApp,BenchPage,commands,siteNav}.ts` |
| `local-proxy-runtime` | no | `specs/local_proxy_runtime.spock` | `runtime/server.mjs`, `runtime/{lessons,patch,cascade,evolve}.mjs` |
| `edge-models` | no | `specs/edge_models.spock` | `edge/{classifier,residual-adapter,do,index}.mjs` |

## Commands

```bash
npm run laws             # Enforce ADR-001..004 + ast-grep rules
npm run specs            # Verify specs/drift-lock.json + spock test specs/
npm run check:affected   # Run only affected golden paths (full on core/guards, fast on non-golden)
npm run ci               # Full local CI: laws + drift-lock + spock + all unit/E2E/fuzz tests
npm test                 # Full Node test suite (unit + seeded SQLite E2E + spock trace + fuzz)
```

When intentionally changing a golden path's behavior:
1. Update the code and its `.spock` spec (`specs/*.spock`).
2. Update E2E trace coverage in `test/golden_paths_e2e.test.mjs` and boundary fuzz cases in `test/fuzz_boundaries.test.mjs`.
3. Refresh the lock: `node scripts/verify-drift-lock.mjs --update`.

## Architecture Decision Records

- [`docs/adr/ADR-001-one-canonical-path.md`](docs/adr/ADR-001-one-canonical-path.md)
- [`docs/adr/ADR-002-one-owner-per-concept.md`](docs/adr/ADR-002-one-owner-per-concept.md)
- [`docs/adr/ADR-003-golden-paths-require-proofs.md`](docs/adr/ADR-003-golden-paths-require-proofs.md)
- [`docs/adr/ADR-004-unbypassable-guards.md`](docs/adr/ADR-004-unbypassable-guards.md)
