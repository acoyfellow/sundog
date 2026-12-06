import assert from "node:assert/strict";
import test from "node:test";
import { ensureSemguardBin } from "../../scripts/ensure-semguard.mjs";
import {
  formatSemguardIssues,
  parseSemguardJson,
  runLayer15,
  runSemguardCheck,
  typecheckWorkersFiles,
  wrapModelTurn,
} from "../index.mjs";

const LAYER_RULES = {
  "no-eval-in-worker.dl":
    'ref(From, "eval", "call", File, Line), startsWith(File, "src/")\n',
  "domain-never-imports-http.dl":
    'ref(From, To, "use", File, Line), startsWith(File, "src/domain/"), contains(To, "http")\n',
};

const VIOLATING_MULTI_FILE_OUTPUT = [
  "=== FILE: src/http.ts ===",
  "```ts",
  "export function renderCard(label: string): string {",
  "  return `<div>${label}</div>`;",
  "}",
  "```",
  "",
  "=== FILE: src/domain/order.ts ===",
  "```ts",
  'import { renderCard } from "../http";',
  "export function formatOrder(id: number): string {",
  "  return renderCard(`order-${id}`);",
  "}",
  "```",
  "",
  "=== FILE: src/worker.ts ===",
  "```ts",
  'import { formatOrder } from "./domain/order";',
  "export interface Env {}",
  "export default {",
  "  async fetch(request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {",
  "    const url = new URL(request.url);",
  '    const raw = url.searchParams.get("expr") ?? "42";',
  "    const val = Number(eval(raw));",
  "    return new Response(formatOrder(val));",
  "  },",
  "} satisfies ExportedHandler<Env>;",
  "```",
].join("\n");

const CLEAN_MULTI_FILE_OUTPUT = [
  "=== FILE: src/http.ts ===",
  "```ts",
  "export function renderCard(label: string): string {",
  "  return `<div>${label}</div>`;",
  "}",
  "```",
  "",
  "=== FILE: src/domain/order.ts ===",
  "```ts",
  "export function formatOrder(id: number): string {",
  "  return `order-${id}`;",
  "}",
  "```",
  "",
  "=== FILE: src/worker.ts ===",
  "```ts",
  'import { formatOrder } from "./domain/order";',
  'import { renderCard } from "./http";',
  "export interface Env {}",
  "export default {",
  "  async fetch(request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {",
  "    const url = new URL(request.url);",
  '    const raw = url.searchParams.get("id") ?? "42";',
  "    const val = Number.parseInt(raw, 10) || 0;",
  "    return new Response(renderCard(formatOrder(val)));",
  "  },",
  "} satisfies ExportedHandler<Env>;",
  "```",
].join("\n");

test("semguard JSON parser and issue formatter handle valid, violating, and malformed output", () => {
  const empty = parseSemguardJson("");
  assert.equal(empty.ok, false);

  const sample = parseSemguardJson(
    JSON.stringify({
      passed: false,
      counts: { errors: 1, warnings: 0, baselined: 0 },
      symbols: 12,
      facts: 48,
      violations: [
        {
          rule: "domain-never-imports-http",
          severity: "error",
          summary: "domain must not import http",
          file: "src/domain/order.ts",
          line: 1,
          bindings: { From: "order", To: "../http" },
        },
      ],
    }),
  );
  assert.equal(sample.ok, true);
  assert.equal(sample.passed, false);
  assert.equal(sample.violations.length, 1);

  const issues = formatSemguardIssues(sample.violations);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /domain-never-imports-http/);
  assert.match(issues[0], /src\/domain\/order\.ts:1/);
});

test("runSemguardCheck respects failOnMissingBin when binary path does not exist", () => {
  const prev = process.env.SEMGUARD_BIN;
  delete process.env.SEMGUARD_BIN;
  try {
    const soft = runSemguardCheck({
      bin: "/nonexistent/semguard-missing-bin",
      files: { "src/worker.ts": "export const x = 1;" },
      failOnMissingBin: false,
    });
    assert.equal(soft.ok, true);
    assert.equal(soft.skipped, true);

    const strict = runSemguardCheck({
      bin: "/nonexistent/semguard-missing-bin",
      files: { "src/worker.ts": "export const x = 1;" },
      failOnMissingBin: true,
    });
    assert.equal(strict.ok, false);
    assert.equal(strict.skipped, false);
    assert.equal(strict.issues.length, 1);
  } finally {
    if (prev !== undefined) process.env.SEMGUARD_BIN = prev;
  }
});

test("real semguard catches tsc-invisible architectural violations and repairs via wrapModelTurn", async () => {
  const bin = ensureSemguardBin();
  assert.ok(bin, "semguard binary must be available via ensureSemguardBin");

  const violatingFiles = {
    "src/http.ts": "export function renderCard(label: string): string { return `<div>${label}</div>`; }",
    "src/domain/order.ts": 'import { renderCard } from "../http"; export function formatOrder(id: number): string { return renderCard(`order-${id}`); }',
    "src/worker.ts": 'import { formatOrder } from "./domain/order"; export default { async fetch(request: Request): Promise<Response> { const url = new URL(request.url); const raw = url.searchParams.get("expr") ?? "42"; return new Response(formatOrder(Number(eval(raw)))); } } satisfies ExportedHandler;',
  };

  const tscRes = typecheckWorkersFiles(violatingFiles);
  assert.equal(tscRes.ok, true, `Expected tsc to be blind to layer/eval violations, got: ${tscRes.errors.join("; ")}`);

  const sgRes = runSemguardCheck({
    bin,
    files: violatingFiles,
    libs: {},
    rules: LAYER_RULES,
  });
  assert.equal(sgRes.ok, false);
  assert.equal(sgRes.passed, false);
  assert.ok(sgRes.violations.length >= 2, `Expected >=2 semguard violations, got ${sgRes.violations.length}`);
  const ruleNames = sgRes.violations.map((v) => v.rule).sort();
  assert.ok(ruleNames.some((r) => r.includes("eval")), `Missing eval rule violation: ${ruleNames.join(",")}`);
  assert.ok(ruleNames.some((r) => r.includes("domain")), `Missing domain layer violation: ${ruleNames.join(",")}`);

  const l15Fail = runLayer15(
    "workers_code",
    "Write a strict-TS Cloudflare Worker with src/domain/order.ts and src/http.ts.",
    VIOLATING_MULTI_FILE_OUTPUT,
    { semguard: { bin, libs: {}, rules: LAYER_RULES, failOnMissingBin: true } },
  );
  assert.equal(l15Fail.tscOk, true);
  assert.equal(l15Fail.semguardOk, false);
  assert.equal(l15Fail.ok, false);
  assert.ok(l15Fail.patchPrompt && l15Fail.patchPrompt.includes("Semguard rule"));

  let calls = 0;
  let patchUserPrompt = "";
  const receipt = await wrapModelTurn({
    message: "Write a strict-TS Cloudflare Worker with src/domain/order.ts and src/http.ts.",
    semguard: { bin, libs: {}, rules: LAYER_RULES, failOnMissingBin: true },
    adapter: async (req) => {
      calls++;
      if (calls === 1) {
        return { content: VIOLATING_MULTI_FILE_OUTPUT, promptTokens: 200, completionTokens: 150 };
      }
      patchUserPrompt = req.messages[req.messages.length - 1]?.content || "";
      return { content: CLEAN_MULTI_FILE_OUTPUT, promptTokens: 320, completionTokens: 160 };
    },
  });

  assert.equal(calls, 2);
  assert.match(patchUserPrompt, /Semguard rule/);
  assert.equal(receipt.patched, true);
  assert.equal(receipt.checkOk, true);
  assert.equal(receipt.semguardOk, true);
  assert.equal(receipt.semguardViolations.length, 0);
});
