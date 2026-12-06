# ADR-003: Golden Paths Change Only With Proofs Passing

- Status: Accepted
- Enforced by: `scripts/verify-drift-lock.mjs`, `specs/drift-lock.json`, `spock test specs/`, `test/golden_paths_e2e.test.mjs`

## Law

Every golden path is backed by a `spock` state-machine spec, a negative broken model that must fail, real code trace verification, and a SHA-256 drift lock.

## Rules

1. Every spec in `specs/*.spock` must declare both a passing `model ok` and a failing `model broken` with an explicit `expect = ...` violation.
2. Every golden path that writes to a database or state store must record real writes in `test/golden_paths_e2e.test.mjs` and validate them with `spock trace`, plus assert a mutated trace fails.
3. Changing any owner file listed in `paths/registry.json` without reviewing its spec and updating `specs/drift-lock.json` via `node scripts/verify-drift-lock.mjs --update` fails CI.
