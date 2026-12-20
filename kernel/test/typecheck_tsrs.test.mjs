import test from "node:test";
import assert from "node:assert/strict";
import { TS_BACKENDS, resolveTsBackend, typecheckWorkersFiles, typecheckWorkersTs } from "../typecheck.mjs";

const KV_NULL = `export default { async fetch(r: Request, env: { KV: KVNamespace }): Promise<Response> { const v = await env.KV.get("x"); const n: number = v; return new Response(String(n)); } };`;
const VALID_DO = `import { DurableObject } from "cloudflare:workers";
export interface Env { COUNTER: DurableObjectNamespace; BUCKET: R2Bucket; DB: D1Database }
export class Counter extends DurableObject<Env> {
  async fetch(_request: Request): Promise<Response> {
    const n = ((await this.ctx.storage.get<number>("n")) ?? 0) + 1;
    await this.ctx.storage.put("n", n);
    return Response.json({ n });
  }
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const id = env.COUNTER.idFromName(new URL(request.url).pathname);
    const row = await env.DB.prepare("select 1 as x").first<{ x: number }>();
    const obj = await env.BUCKET.head("k");
    return new Response(String(row?.x ?? 0) + (obj?.httpEtag ?? ""), { status: 200, headers: { "x-id": id.toString() } });
  },
};`;

test("backend registry exposes tsc (default) and tsrs and rejects unknown names", () => {
  assert.deepEqual([...TS_BACKENDS], ["tsc", "tsrs"]);
  assert.equal(resolveTsBackend({ backend: "TSRS" }), "tsrs");
  assert.throws(() => resolveTsBackend({ backend: "swc" }), /Unknown Sundog TypeScript backend/);
});

test("tsrs backend reports the same TS2322 diagnostic text and location as the tsc backend", () => {
  const a = typecheckWorkersTs(KV_NULL, {}, { backend: "tsc" });
  const b = typecheckWorkersTs(KV_NULL, {}, { backend: "tsrs" });
  assert.equal(a.backend, "tsc");
  assert.equal(b.backend, "tsrs");
  assert.equal(b.ok, false);
  assert.deepEqual(b.errors, a.errors);
  assert.ok(b.errors[0].startsWith("TS2322 (line 1:"));
});

test("tsrs backend accepts valid DurableObject<Env> + D1 + R2 Worker code (no false positives)", () => {
  const r = typecheckWorkersFiles({ "src/index.ts": VALID_DO }, { backend: "tsrs" });
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
});

test("tsrs backend keeps multi-file prefixes and cross-file errors identical to tsc", () => {
  const files = {
    "src/index.ts": `import { add } from "./util";\nexport default { fetch(): Response { return new Response(String(add(1, "2"))); } };`,
    "src/util.ts": "export function add(a: number, b: number) { return a + b; }",
  };
  const a = typecheckWorkersFiles(files, { backend: "tsc" });
  const b = typecheckWorkersFiles(files, { backend: "tsrs" });
  assert.deepEqual(b.errors, a.errors);
  assert.ok(b.errors[0].startsWith("src/index.ts: TS2345"));
});

test("tsrs backend never reports ok for syntax errors and returns warm results under the 100ms kernel budget", () => {
  const bad = typecheckWorkersTs("export default { async fetch(: Promise<Response> { return new Response('x') } };", {}, { backend: "tsrs" });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.startsWith("TS1138")));
  const warm = [];
  for (let i = 0; i < 5; i++) warm.push(typecheckWorkersTs(`${KV_NULL}\n// ${i}`, {}, { backend: "tsrs" }).elapsedMs);
  const median = warm.sort((x, y) => x - y)[2];
  assert.ok(median < 100, `expected warm tsrs median < 100ms, got ${median}ms (${warm.join(", ")})`);
});
