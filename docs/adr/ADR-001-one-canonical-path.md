# ADR-001: One Canonical Path Per Golden Flow

- Status: Accepted
- Enforced by: `scripts/enforce-laws.mjs`, `paths/registry.json`, `scripts/run-affected.mjs`

## Law

Every golden user path in Sundog has exactly one entry point set, one owner file list, one formal `spock` spec, and one end-to-end test, all declared in `paths/registry.json`.

## Rules

1. Add or modify a golden path only by updating `paths/registry.json` alongside its spec and tests.
2. Never add a second parallel code path that bypasses a registered golden path's entry point.
3. Changes touching no golden path run fast law checks only. Changes touching a non-core path run that path's spec and tests. Changes touching any core path or protected guard run the full suite.
