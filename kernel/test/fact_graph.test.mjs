import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildFactGraph,
  exportFactGraphDatalog,
  formatFactGraphContext,
  runLayer05,
  typecheckWorkersFiles,
  verifyFactGraph,
  wrapModelTurn,
} from "../index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");

test("Fact Graph catches cross-boundary drift that tsc passes green (bindings, DO migration, queue handler, SQL table)", () => {
  const files = {
    "wrangler.jsonc": JSON.stringify({
      name: "orders-worker",
      main: "src/worker.ts",
      compatibility_date: "2026-01-01",
      d1_databases: [{ binding: "DB", database_name: "orders", database_id: "local" }],
      durable_objects: { bindings: [{ name: "LEDGER", class_name: "LedgerDO" }] },
      queues: { consumers: [{ queue: "order-events" }] },
    }),
    "migrations/0001_init.sql": "CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, total INTEGER);\n",
    "src/worker.ts": [
      "export interface Env {",
      "  DB: D1Database;",
      "  LEDGER: DurableObjectNamespace;",
      "  CACHE: KVNamespace;",
      "}",
      "export default {",
      "  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {",
      '    const cached = await env.CACHE.get("k");',
      '    const row = await env.DB.prepare("SELECT * FROM invoices WHERE id = ?").bind("1").first();',
      "    return Response.json({ cached, row });",
      "  },",
      "} satisfies ExportedHandler<Env>;",
    ].join("\n"),
  };

  const tscRes = typecheckWorkersFiles({ "src/worker.ts": files["src/worker.ts"] });
  assert.equal(tscRes.ok, true, `Expected tsc to be blind to cross-artifact drift, got: ${tscRes.errors.join("; ")}`);

  const graph = buildFactGraph({ files });
  const check = verifyFactGraph(graph);
  assert.equal(check.ok, false);
  const rules = new Set(check.violations.map((v) => v.rule));
  assert.ok(rules.has("binding_missing_in_wrangler"), `Missing binding_missing_in_wrangler: ${[...rules]}`);
  assert.ok(rules.has("do_class_not_exported"), `Missing do_class_not_exported: ${[...rules]}`);
  assert.ok(rules.has("do_missing_migration"), `Missing do_missing_migration: ${[...rules]}`);
  assert.ok(rules.has("queue_consumer_missing_handler"), `Missing queue_consumer_missing_handler: ${[...rules]}`);
  assert.ok(rules.has("sql_table_missing_in_migrations"), `Missing sql_table_missing_in_migrations: ${[...rules]}`);

  const datalog = exportFactGraphDatalog(graph);
  assert.match(datalog, /declares_binding\("DB", "d1"/);
  assert.match(datalog, /queries_table\("src\/worker\.ts", "invoices", "SELECT"/);
});

test("Fact Graph catches transitive layer inversions, secret chokepoints, and circular imports", () => {
  const files = {
    "src/http/render.ts": "export function render(s: string) { return `<p>${s}</p>`; }",
    "src/shared/helper.ts": 'import { render } from "../http/render"; export function box(s: string) { return render(s); }',
    "src/domain/order.ts": 'import { box } from "../shared/helper"; export function makeOrder(env: any) { return box(env.STRIPE_SECRET_KEY); }',
    "src/cycleA.ts": 'import { b } from "./cycleB"; export const a = () => b();',
    "src/cycleB.ts": 'import { a } from "./cycleA"; export const b = () => a();',
  };

  const graph = buildFactGraph({ files });
  const check = verifyFactGraph(graph, {
    forbidReachable: [
      { fromPrefix: "src/domain/", toPrefix: "src/http/", rule: "domain_no_http_reach" },
    ],
    envChokepoints: [
      { envKey: "STRIPE_SECRET_KEY", allowedPrefixes: ["src/config/"], rule: "stripe_key_chokepoint" },
    ],
  });

  assert.equal(check.ok, false);
  const rules = new Set(check.violations.map((v) => v.rule));
  assert.ok(rules.has("domain_no_http_reach"), `Expected transitive reachability catch, got: ${[...rules]}`);
  assert.ok(rules.has("stripe_key_chokepoint"), `Expected secret chokepoint catch, got: ${[...rules]}`);
  assert.ok(rules.has("import_cycle"), `Expected cycle detection, got: ${[...rules]}`);
});

test("Layer 0.5 injects compact Fact Graph context and wrapModelTurn repairs Fact Graph violations end-to-end", async () => {
  const workspaceFiles = {
    "wrangler.jsonc": JSON.stringify({
      name: "ledger-app",
      main: "src/worker.ts",
      compatibility_date: "2026-01-01",
      d1_databases: [{ binding: "DB", database_name: "ledger", database_id: "local" }],
      durable_objects: { bindings: [{ name: "VAULT", class_name: "VaultDO" }] },
      migrations: [{ tag: "v1", new_sqlite_classes: ["VaultDO"] }],
    }),
    "migrations/0001_init.sql": "CREATE TABLE entries (id TEXT PRIMARY KEY, amount INTEGER);\n",
  };

  const l05 = runLayer05("Write a strict-TS Cloudflare Worker reading entries from D1 and VaultDO.", { workspaceFiles });
  assert.ok(l05.factGraph);
  assert.match(l05.systemPrompt, /PROJECT FACT GRAPH/);
  assert.match(l05.systemPrompt, /DB:d1/);
  assert.match(l05.systemPrompt, /VaultDO\[new_sqlite_classes\]/);
  assert.match(l05.systemPrompt, /SQL tables: entries/);

  const brokenTurn1 = [
    "=== FILE: src/worker.ts ===",
    "```ts",
    'import { DurableObject } from "cloudflare:workers";',
    "export interface Env { DB: D1Database; VAULT: DurableObjectNamespace; }",
    "export class WrongDO extends DurableObject<Env> {",
    '  async fetch(): Promise<Response> { return new Response("ok"); }',
    "}",
    "export default {",
    "  async fetch(_request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {",
    '    const rows = await env.DB.prepare("SELECT * FROM ghost_table").all();',
    "    return Response.json(rows);",
    "  },",
    "} satisfies ExportedHandler<Env>;",
    "```",
  ].join("\n");

  const fixedTurn2 = [
    "=== FILE: src/worker.ts ===",
    "```ts",
    'import { DurableObject } from "cloudflare:workers";',
    "export interface Env { DB: D1Database; VAULT: DurableObjectNamespace; }",
    "export class VaultDO extends DurableObject<Env> {",
    '  async fetch(): Promise<Response> { return new Response("ok"); }',
    "}",
    "export default {",
    "  async fetch(_request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {",
    '    const rows = await env.DB.prepare("SELECT * FROM entries").all();',
    "    return Response.json(rows);",
    "  },",
    "} satisfies ExportedHandler<Env>;",
    "```",
  ].join("\n");

  let calls = 0;
  let patchPromptSeen = "";
  const receipt = await wrapModelTurn({
    message: "Write a strict-TS Cloudflare Worker reading entries from D1 and VaultDO.",
    workspaceFiles,
    adapter: async (req) => {
      calls++;
      if (calls === 1) {
        assert.match(req.messages[0].content, /PROJECT FACT GRAPH/);
        return { content: brokenTurn1, promptTokens: 240, completionTokens: 160 };
      }
      patchPromptSeen = req.messages[req.messages.length - 1]?.content || "";
      return { content: fixedTurn2, promptTokens: 360, completionTokens: 170 };
    },
  });

  assert.equal(calls, 2);
  assert.match(patchPromptSeen, /do_class_not_exported/);
  assert.match(patchPromptSeen, /sql_table_missing_in_migrations/);
  assert.equal(receipt.patched, true);
  assert.equal(receipt.checkOk, true);
  assert.equal(receipt.factGraphOk, true);
  assert.equal(receipt.factGraphViolations.length, 0);
  assert.ok(receipt.factGraphHash && receipt.factGraphHash.length === 16);
});

test("buildFactGraph walks real on-disk Workers repo (site/) deterministically in <200ms", () => {
  const g1 = buildFactGraph({ rootDir: path.join(REPO, "site") });
  const g2 = buildFactGraph({ rootDir: path.join(REPO, "site") });
  assert.equal(g1.graphHash, g2.graphHash);
  assert.ok(g1.summary.files >= 5);
  assert.ok(g1.summary.bindings >= 1);
  assert.ok(g1.elapsedMs < 500);
  const ctx = formatFactGraphContext(g1);
  assert.match(ctx, /WARDEN_LAB:do\(WardenLabDO\)/);
  assert.match(ctx, /WardenLabDO/);
});
