# ADR-004: Guards Are Unbypassable

- Status: Accepted
- Enforced by: `scripts/enforce-laws.mjs`, `.github/workflows/ci.yml`

## Law

Lint, law checks, formal specs, drift locks, and golden-path tests cannot be silently skipped, disabled, or bypassed by any human or agent.

## Rules

1. Disable directives (`eslint-disable`, `oxlint-disable`, `@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `semguard-ignore`, `sundog-ignore`) fail CI.
2. Skipped or focused tests (`test.skip`, `it.skip`, `describe.skip`, `t.skip`, `{ skip: true }`, `.only`) in golden-path test files fail CI.
3. Bypass flags (`--no-verify`, `SUNDOG_SKIP_GUARDS`, `SKIP_CI`) in scripts, workflows, or `package.json` fail CI.
4. All guard files listed in `protectedGuards` of `paths/registry.json` trigger a full CI run on any edit.
