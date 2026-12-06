# ADR-002: One Owner Per Concept

- Status: Accepted
- Enforced by: `scripts/enforce-laws.mjs`, `.ast-grep/rules/`

## Law

Every shared parsing, transformation, routing, or guard concept has one canonical owner module. Callers import from that owner and never copy the helper.

## Canonical Owners

| Concept | Single Owner |
|---|---|
| JSONC stripping, strict JSON extraction, multi-file `=== FILE:` extraction, `attachLessonsTail`, Workers source sanitization | `edge/sanitize_helpers.mjs` |
| Layer 0.5 safety guard (`HandwiredHybridGuard`) | `edge/handwired-guard.mjs` + `edge/pipeline.mjs` |
| AST + Wrangler + SQL Fact Graph | `kernel/fact_graph.mjs` |
| Whole-program Datalog `semguard` runner | `kernel/semguard.mjs` |
| In-process Workers TypeScript checker | `kernel/typecheck.mjs` |

## Rules

1. Defining duplicate `stripJsonc*`, `extractFirstJson*`, `extractProjectFiles*`, or `attachLessonsTail` functions outside `edge/sanitize_helpers.mjs` fails CI.
2. When consolidating duplicates, delete the dead copy in the same commit.
