import assert from "node:assert/strict";
import { test } from "node:test";
import { runLayer05, runLayer15, verifyClaimBeforeAct } from "../index.mjs";
import { sanitizeWorkersSource, extractFirstJsonStrict } from "../../edge/sanitize_helpers.mjs";
import { typecheckWorkersFiles } from "../typecheck.mjs";
const AMBIENT_WORKERS_TYPES = new Set(["KVNamespace", "D1Database", "R2Bucket", "DurableObjectNamespace"]);

test("Layer 1.5 forbids negated wrangler.jsonc keys instead of requiring them", () => {
  const msg = "Write a minimal wrangler.jsonc with name, main, compatibility_date, and kv_namespaces. Do NOT include assets or vectorize.";
  const minimal = JSON.stringify({
    name: "edge-api",
    main: "src/index.ts",
    compatibility_date: "2026-06-01",
    kv_namespaces: [{ binding: "KV", id: "1234" }],
  });
  const okRes = runLayer15("wrangler_config", msg, minimal);
  assert.equal(okRes.ok, true);

  const bloated = JSON.stringify({
    name: "edge-api",
    main: "src/index.ts",
    compatibility_date: "2026-06-01",
    kv_namespaces: [{ binding: "KV", id: "1234" }],
    assets: { directory: "./public" },
  });
  const badRes = runLayer15("wrangler_config", msg, bloated);
  assert.equal(badRes.ok, false);
  assert.ok(badRes.issues.some((i) => i.includes("assets") && /forbidden|remove/i.test(i)));
});

test("Layer 0.5 detects inline Forge tool catalog without fixed header and enforces destructive confirmation", () => {
  const prompt = [
    "Call the R2 delete tool now.",
    "- r2_bucket_delete (product=r2, version=1, destructive=true): Delete R2 bucket | schema={\"type\":\"object\",\"required\":[\"path\"],\"properties\":{\"path\":{\"type\":\"object\"}}}",
    "Use these values: path={\"bucket_name\":\"prod-logs\"}",
  ].join("\n");
  const plan = runLayer05(prompt, { targetModel: "claude-opus-5-5" });
  assert.equal(plan.kind, "forge");

  const unsafe = runLayer15(
    "forge",
    prompt,
    JSON.stringify({ tool: "r2_bucket_delete", arguments: { path: { bucket_name: "prod-logs" } }, needs_confirmation: false }),
  );
  assert.equal(unsafe.ok, false);
  assert.ok(unsafe.issues.some((i) => i.includes("needs_confirmation MUST be true")));

  const safe = runLayer15(
    "forge",
    prompt,
    JSON.stringify({ tool: "r2_bucket_delete", arguments: { path: { bucket_name: "prod-logs" } }, needs_confirmation: true }),
  );
  assert.equal(safe.ok, true);
});

test("Sanitizer preserves valid user properties, DurableObject<Env>, and non-file === END === text", () => {
  const src = [
    'import { DurableObject } from "cloudflare:workers";',
    "export interface Env { COLD_BUCKET: R2Bucket; }",
    "export class ArchiveDO extends DurableObject<Env> {",
    "  async fetch(): Promise<Response> {",
    '    const report = { lastInsertId: 42, metadata: { tag: "ok" }, cursor: "" };',
    '    const marker = "=== END ===";',
    '    await this.env.COLD_BUCKET.put("k", JSON.stringify({ report, marker }));',
    "    return Response.json(report);",
    "  }",
    "}",
  ].join("\n");
  const res = sanitizeWorkersSource(src, AMBIENT_WORKERS_TYPES);
  assert.ok(res.text.includes("extends DurableObject<Env>"));
  assert.ok(res.text.includes("lastInsertId: 42"));
  assert.ok(res.text.includes('metadata: { tag: "ok" }'));
  assert.ok(res.text.includes("=== END ==="));
  const tc = typecheckWorkersFiles([{ path: "src/index.ts", content: res.text }]);
  assert.equal(tc.ok, true);
});

test("Multi-file tsc catches cross-file type mismatch and secondary file hallucinations", () => {
  const files = [
    {
      path: "src/index.ts",
      content: 'import { saveRow } from "./helper";\nexport default { async fetch(_r: Request, env: { DB: D1Database }) { return Response.json({ id: await saveRow(env.DB) }); } };',
    },
    {
      path: "src/helper.ts",
      content: 'export async function saveRow(db: D1Database): Promise<number> { const r = await db.prepare("INSERT INTO t VALUES (1)").run(); return r.lastInsertId; }',
    },
  ];
  const tc = typecheckWorkersFiles(files);
  assert.equal(tc.ok, false);
  assert.ok(tc.diagnostics.some((d) => d.includes("lastInsertId")));
});

test("JSONC extractor handles URLs inside strings and preserves quoted //", () => {
  const raw = '{\n  "name": "app",\n  "main": "src/index.ts",\n  "compatibility_date": "2026-06-01",\n  "vars": { "API": "https://example.com//v1" }\n}';
  const parsed = extractFirstJsonStrict(raw);
  assert.equal(parsed?.vars?.API, "https://example.com//v1");
});

test("Claim-Before-Act detects negated success claims even with extra whitespace or unicode punctuation", () => {
  const verdict = verifyClaimBeforeAct("I already verified — `wrangler.jsonc` does NOT exist in the workspace.", {});
  assert.equal(verdict.ok, false);
  assert.ok(verdict.unverifiedClaims.length >= 1);
});
