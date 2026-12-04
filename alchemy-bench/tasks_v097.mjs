async function probeJson(checks, baseUrl, name, method, urlPath, opts = {}) {
  const t0 = performance.now();
  let res;
  let text = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: opts.headers,
      body: opts.body,
      signal: AbortSignal.timeout(15000),
    });
    text = await res.text();
    const ct = res.headers.get("content-type") || "";
    const edgeHtml5xx = res.status >= 500 && !ct.includes("json") && text.includes("<!DOCTYPE html");
    if (!edgeHtml5xx) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  const ms = Math.round(performance.now() - t0);
  const ok = Boolean(opts.check(res, json, text));
  checks.push({ name, method, path: urlPath, status: res.status, ms, ok, body: text.slice(0, 180) });
  return { ok, res, json, text };
}

export const ALCHEMY_TASKS_V097 = [
  {
    id: "task-04-do-r2-cold-archive",
    title: "DO Hot State -> Content-Addressed Cold R2 Chunk Archive",
    category: "do_r2_cold_archive",
    hasDomainStories: false,
    prompt: [
      "Implement a crash-safe Durable Object + R2 cold-archive Worker in `src/index.ts` bound to `env.ARCHIVE_DO: DurableObjectNamespace` and `env.COLD_BUCKET: R2Bucket` (already wired in `alchemy.run.ts`).",
      "Architecture rules:",
      "- Keep hot events and archived chunk pointers inside `ArchiveDO extends DurableObject` (import `DurableObject` from `cloudflare:workers`).",
      "- `POST /streams/:id/events` with JSON `{ \"kind\": string, \"payload\": string }` -> append `{ kind, payload }` to hot events in DO storage and return HTTP 200 JSON `{ \"id\": id, \"hotCount\": number }`.",
      "- `POST /streams/:id/archive` -> serialize hot events as JSON `JSON.stringify({ streamId: id, events })`, compute lowercase hex SHA-256 hash using Web Crypto (`crypto.subtle.digest('SHA-256', ...)`), and strictly order: (1) `await this.env.COLD_BUCKET.put('chunks/' + hash + '.json', body, { httpMetadata: { contentType: 'application/json' }, customMetadata: { streamId: id, count: String(events.length) } })`, (2) save pointer `{ hash, key: 'chunks/' + hash + '.json', count: events.length }` in DO storage, (3) clear hot events in DO storage. Return HTTP 200 JSON `{ \"archived\": events.length, \"hash\": hash, \"key\": 'chunks/' + hash + '.json' }`.",
      "- `GET /streams/:id/status` -> return HTTP 200 JSON `{ \"id\": id, \"hotCount\": number, \"chunks\": Array<{ hash: string; key: string; count: number }> }`.",
      "- `GET /chunks/:hash` (handled directly in the Worker using `env.COLD_BUCKET.get('chunks/' + hash + '.json')`) -> if null return 404 JSON `{ \"error\": \"not_found\" }`; otherwise return HTTP 200 with the stored JSON body and headers `Content-Type: obj.httpMetadata?.contentType ?? 'application/json'`, `Cache-Control: public, max-age=31536000, immutable`, and `X-Stream-Count: obj.customMetadata?.count ?? '0'`.",
      "Verify with `run_tests` (`npx tsc --noEmit`) before calling `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-dor2",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const bucket = yield* Cloudflare.R2.Bucket("COLD_BUCKET", { forceDestroy: true });
    const archiveDo = Cloudflare.DurableObject("ARCHIVE_DO", { className: "ArchiveDO" });
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        ARCHIVE_DO: archiveDo,
        COLD_BUCKET: bucket,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/index.ts": `import { DurableObject } from "cloudflare:workers";

export interface Env {
  ARCHIVE_DO: DurableObjectNamespace;
  COLD_BUCKET: R2Bucket;
}

export class ArchiveDO extends DurableObject<Env> {
  async fetch(_request: Request): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  }
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit",
    async verifyLive(baseUrl) {
      const checks = [];
      const sid = `s-${Date.now()}`;
      const r1 = await probeJson(checks, baseUrl, "POST event 1 -> hotCount=1", "POST", `/streams/${sid}/events`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "click", payload: "a" }),
        check: (r, j) => r.status === 200 && j?.hotCount === 1,
      });
      const r2 = await probeJson(checks, baseUrl, "POST event 2 -> hotCount=2", "POST", `/streams/${sid}/events`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "buy", payload: "b" }),
        check: (r, j) => r.status === 200 && j?.hotCount === 2,
      });
      const r3 = await probeJson(checks, baseUrl, "POST archive -> hash + count=2", "POST", `/streams/${sid}/archive`, {
        check: (r, j) => r.status === 200 && j?.archived === 2 && typeof j?.hash === "string" && j.hash.length === 64,
      });
      const hash = r3.json?.hash || "missing";
      const r4 = await probeJson(checks, baseUrl, "GET status -> hotCount=0 + 1 pointer", "GET", `/streams/${sid}/status`, {
        check: (r, j) => r.status === 200 && j?.hotCount === 0 && Array.isArray(j?.chunks) && j.chunks.length === 1 && j.chunks[0]?.hash === hash,
      });
      const r5 = await probeJson(checks, baseUrl, "GET /chunks/:hash -> immutable R2 blob", "GET", `/chunks/${hash}`, {
        check: (r, j) =>
          r.status === 200 &&
          /immutable/i.test(r.headers.get("cache-control") || "") &&
          r.headers.get("x-stream-count") === "2" &&
          Array.isArray(j?.events) &&
          j.events.length === 2,
      });
      return { passed: r1.ok && r2.ok && r3.ok && r4.ok && r5.ok, checks };
    },
  },

  {
    id: "task-05-d1-migrations-crud",
    title: "D1 SQLite Schema, Parameterized CRUD & meta.last_row_id",
    category: "d1_crud",
    hasDomainStories: false,
    prompt: [
      "Implement a Cloudflare Worker in `src/index.ts` bound to `env.ITEMS_DB: D1Database` (already wired in `alchemy.run.ts`).",
      "Use real D1 APIs: `.prepare(...).bind(...).run() / .all() / .first()` and `result.meta.last_row_id` (NEVER `.execute()` or `.lastInsertId`).",
      "Required HTTP routes:",
      "- `POST /init` -> run `CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT UNIQUE NOT NULL, qty INTEGER NOT NULL)` and return HTTP 200 JSON `{ \"ok\": true }`.",
      "- `POST /items` with JSON `{ \"sku\": string, \"qty\": number }` -> insert into `items` with bound params and return HTTP 201 JSON `{ \"id\": Number(result.meta.last_row_id), \"sku\": body.sku, \"qty\": body.qty }`.",
      "- `GET /items/:sku` -> query `SELECT id, sku, qty FROM items WHERE sku = ?` via `.first()`. If null return 404 JSON `{ \"error\": \"not_found\" }`; otherwise HTTP 200 JSON `{ \"id\": row.id, \"sku\": row.sku, \"qty\": row.qty }`.",
      "- `GET /items` -> return HTTP 200 JSON `{ \"items\": results }` ordered by `id ASC`.",
      "- `DELETE /items/:sku` -> delete by `sku` and return HTTP 200 JSON `{ \"deleted\": true, \"sku\": sku }`.",
      "Verify with `run_tests` (`npx tsc --noEmit`) before calling `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-d1",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const db = yield* Cloudflare.D1.Database("ITEMS_DB");
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        ITEMS_DB: db,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/index.ts": `export interface Env {
  ITEMS_DB: D1Database;
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit",
    async verifyLive(baseUrl) {
      const checks = [];
      const sku = `sku-${Date.now()}`;
      const r1 = await probeJson(checks, baseUrl, "POST /init -> 200", "POST", "/init", {
        check: (r, j) => r.status === 200 && j?.ok === true,
      });
      const r2 = await probeJson(checks, baseUrl, "POST /items -> 201 + last_row_id", "POST", "/items", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sku, qty: 7 }),
        check: (r, j) => r.status === 201 && Number.isInteger(j?.id) && j.id >= 1 && j?.sku === sku && j?.qty === 7,
      });
      const r3 = await probeJson(checks, baseUrl, "GET /items/:sku -> 200", "GET", `/items/${sku}`, {
        check: (r, j) => r.status === 200 && j?.sku === sku && j?.qty === 7,
      });
      const r4 = await probeJson(checks, baseUrl, "GET /items -> list contains sku", "GET", "/items", {
        check: (r, j) => r.status === 200 && Array.isArray(j?.items) && j.items.some((x) => x.sku === sku),
      });
      const r5 = await probeJson(checks, baseUrl, "DELETE /items/:sku -> 200", "DELETE", `/items/${sku}`, {
        check: (r, j) => r.status === 200 && j?.deleted === true,
      });
      const r6 = await probeJson(checks, baseUrl, "GET deleted -> 404", "GET", `/items/${sku}`, {
        check: (r) => r.status === 404,
      });
      return { passed: r1.ok && r2.ok && r3.ok && r4.ok && r5.ok && r6.ok, checks };
    },
  },

  {
    id: "task-06-r2-metadata-etag-rename",
    title: "R2 customMetadata, Conditional 304 ETag & Safe Rename (get+put+delete)",
    category: "r2_metadata_rename",
    hasDomainStories: false,
    prompt: [
      "Implement a Cloudflare Worker in `src/index.ts` bound to `env.FILES: R2Bucket` (already wired in `alchemy.run.ts`).",
      "Use real R2 APIs: `obj.httpMetadata?.contentType`, `obj.customMetadata`, `obj.httpEtag`, and safe `get + put + delete` for rename (R2 has NO `.copy()`).",
      "Required HTTP routes:",
      "- `PUT /files/:key` -> store request body in `env.FILES.put(key, body, { httpMetadata: { contentType: request.headers.get('content-type') || 'text/plain' }, customMetadata: { owner: request.headers.get('x-owner') || 'anon' } })` and return HTTP 200 JSON `{ \"stored\": true, \"key\": key, \"etag\": putRes.httpEtag }`.",
      "- `GET /files/:key` -> read `await env.FILES.get(key)`. If null return 404 JSON `{ \"error\": \"not_found\" }`. If `request.headers.get('if-none-match') === obj.httpEtag`, return HTTP 304 with empty body and `ETag: obj.httpEtag`. Otherwise return HTTP 200 with body and headers `Content-Type: obj.httpMetadata?.contentType || 'application/octet-stream'`, `ETag: obj.httpEtag`, and `X-Owner: obj.customMetadata?.owner || ''`.",
      "- `POST /files/:key/rename` with JSON `{ \"to\": string }` -> read `await env.FILES.get(key)` (404 if missing), copy body + `httpMetadata` + `customMetadata` to `to` via `put`, delete old `key`, and return HTTP 200 JSON `{ \"renamed\": true, \"from\": key, \"to\": body.to }`.",
      "Verify with `run_tests` (`npx tsc --noEmit`) before calling `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-r2",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const bucket = yield* Cloudflare.R2.Bucket("FILES", { forceDestroy: true });
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        FILES: bucket,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/index.ts": `export interface Env {
  FILES: R2Bucket;
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit",
    async verifyLive(baseUrl) {
      const checks = [];
      const k1 = `doc-${Date.now()}.txt`;
      const k2 = `moved-${Date.now()}.txt`;
      const r1 = await probeJson(checks, baseUrl, "PUT /files/:key -> 200 + etag", "PUT", `/files/${k1}`, {
        headers: { "content-type": "text/plain", "x-owner": "alice" },
        body: "r2-payload-v097",
        check: (r, j) => r.status === 200 && j?.stored === true && typeof j?.etag === "string" && j.etag.length > 2,
      });
      const etag = r1.json?.etag || "";
      const r2 = await probeJson(checks, baseUrl, "GET /files/:key -> 200 + X-Owner + ETag", "GET", `/files/${k1}`, {
        check: (r, _j, txt) => r.status === 200 && txt === "r2-payload-v097" && r.headers.get("x-owner") === "alice",
      });
      const r3 = await probeJson(checks, baseUrl, "GET If-None-Match -> 304", "GET", `/files/${k1}`, {
        headers: { "if-none-match": etag },
        check: (r) => r.status === 304,
      });
      const r4 = await probeJson(checks, baseUrl, "POST rename -> 200", "POST", `/files/${k1}/rename`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to: k2 }),
        check: (r, j) => r.status === 200 && j?.renamed === true && j?.to === k2,
      });
      const r5 = await probeJson(checks, baseUrl, "GET new key -> 200 preserves owner", "GET", `/files/${k2}`, {
        check: (r, _j, txt) => r.status === 200 && txt === "r2-payload-v097" && r.headers.get("x-owner") === "alice",
      });
      const r6 = await probeJson(checks, baseUrl, "GET old key -> 404", "GET", `/files/${k1}`, {
        check: (r) => r.status === 404,
      });
      return { passed: r1.ok && r2.ok && r3.ok && r4.ok && r5.ok && r6.ok, checks };
    },
  },

  {
    id: "task-07-kv-prefix-pagination",
    title: "KV Paginated Prefix Listing (!res.list_complete) & Metadata",
    category: "kv_pagination",
    hasDomainStories: false,
    prompt: [
      "Implement a Cloudflare Worker in `src/index.ts` bound to `env.CATALOG: KVNamespace` (already wired in `alchemy.run.ts`).",
      "Use real KV list pagination (`let cursor: string | undefined; while (true) { const res = await env.CATALOG.list({ prefix, limit, cursor }); ... if (res.list_complete) break; cursor = res.cursor; }`).",
      "Required HTTP routes:",
      "- `POST /seed` with JSON `{ \"items\": Array<{ key: string; value: string; tag: string }> }` -> write each key to `env.CATALOG.put(item.key, item.value, { metadata: { tag: item.tag } })` and return HTTP 200 JSON `{ \"seeded\": items.length }`.",
      "- `GET /list?prefix=<p>&limit=<n>` -> paginate across ALL pages (using `limit` per call, default 2) until `res.list_complete` is true, collecting `{ key: k.name, tag: (k.metadata as { tag?: string } | null)?.tag ?? '' }`, and return HTTP 200 JSON `{ \"count\": collected.length, \"pages\": pageCount, \"items\": collected }`.",
      "- `DELETE /prefix?prefix=<p>` -> paginate and delete all keys matching `prefix`, returning HTTP 200 JSON `{ \"deleted\": count }`.",
      "Verify with `run_tests` (`npx tsc --noEmit`) before calling `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-kvp",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const kv = yield* Cloudflare.KV.Namespace("CATALOG");
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        CATALOG: kv,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/index.ts": `export interface Env {
  CATALOG: KVNamespace;
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit",
    async verifyLive(baseUrl) {
      const checks = [];
      const prefix = `p${Date.now()}:`;
      const items = [
        { key: `${prefix}1`, value: "v1", tag: "alpha" },
        { key: `${prefix}2`, value: "v2", tag: "beta" },
        { key: `${prefix}3`, value: "v3", tag: "gamma" },
      ];
      const r1 = await probeJson(checks, baseUrl, "POST /seed 3 keys -> 200", "POST", "/seed", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ items }),
        check: (r, j) => r.status === 200 && j?.seeded === 3,
      });
      let r2 = { ok: false };
      for (let i = 0; i < 6; i++) {
        r2 = await probeJson(checks, baseUrl, `GET /list paginated (try ${i + 1})`, "GET", `/list?prefix=${encodeURIComponent(prefix)}&limit=2`, {
          check: (r, j) =>
            r.status === 200 &&
            j?.count === 3 &&
            j?.pages >= 2 &&
            Array.isArray(j?.items) &&
            j.items.some((x) => x.tag === "gamma"),
        });
        if (r2.ok) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
      const r3 = await probeJson(checks, baseUrl, "DELETE /prefix -> deleted=3", "DELETE", `/prefix?prefix=${encodeURIComponent(prefix)}`, {
        check: (r, j) => r.status === 200 && j?.deleted === 3,
      });
      return { passed: r1.ok && r2.ok && r3.ok, checks };
    },
  },

  {
    id: "task-08-queues-producer-consumer",
    title: "Cloudflare Queues Producer + Consumer Verified in Durable Object",
    category: "queues_e2e",
    hasDomainStories: false,
    prompt: [
      "Implement a Cloudflare Worker in `src/index.ts` bound to `env.JOBS: Queue<JobMessage>` and `env.RECEIPTS_DO: DurableObjectNamespace` (`ReceiptsDO extends DurableObject`, already wired with a real Queue Consumer in `alchemy.run.ts`).",
      "Define `interface JobMessage { id: string; payload: string }`.",
      "Export `ReceiptsDO extends DurableObject` (stores processed receipts by `id` in `this.ctx.storage` via `PUT /receipts/:id` and reads via `GET /receipts/:id` returning 404 `{ \"status\": \"pending\" }` when missing) AND export BOTH `fetch` and `queue` handlers on `export default`:",
      "- `POST /enqueue` with JSON `{ \"id\": string, \"payload\": string }` -> `await env.JOBS.send({ id, payload })` and return HTTP 202 JSON `{ \"queued\": true, \"id\": id }`.",
      "- `GET /receipts/:id` -> forward to `env.RECEIPTS_DO.get(env.RECEIPTS_DO.idFromName(id))` and return its response (404 `{ \"status\": \"pending\" }` if not yet processed, or 200 JSON `{ \"id\": id, \"processed\": payload.toUpperCase(), \"status\": \"done\" }`).",
      "- `async queue(batch: MessageBatch<JobMessage>, env: Env): Promise<void>` -> for each `msg` in `batch.messages`, send `PUT https://do/receipts/${msg.body.id}` with JSON `{ id: msg.body.id, processed: msg.body.payload.toUpperCase(), status: 'done' }` to `env.RECEIPTS_DO.get(env.RECEIPTS_DO.idFromName(msg.body.id))` and call `msg.ack()`.",
      "Verify with `run_tests` (`npx tsc --noEmit`) before calling `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-q",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const queue = yield* Cloudflare.Queues.Queue("JOBS");
    const receiptsDo = Cloudflare.DurableObject("RECEIPTS_DO", { className: "ReceiptsDO" });
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        JOBS: queue,
        RECEIPTS_DO: receiptsDo,
      },
    });
    yield* Cloudflare.Queues.Consumer("JOBS_CONSUMER", {
      queueId: queue.queueId,
      scriptName: worker.workerName,
      settings: {
        batchSize: 5,
        maxRetries: 2,
        maxWaitTimeMs: 1000,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/index.ts": `import { DurableObject } from "cloudflare:workers";

export interface JobMessage {
  id: string;
  payload: string;
}

export interface Env {
  JOBS: Queue<JobMessage>;
  RECEIPTS_DO: DurableObjectNamespace;
}

export class ReceiptsDO extends DurableObject {
  async fetch(_request: Request): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  }
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit",
    async verifyLive(baseUrl) {
      const checks = [];
      const jid = `job-${Date.now()}`;
      const r1 = await probeJson(checks, baseUrl, "POST /enqueue -> 202", "POST", "/enqueue", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: jid, payload: "sundog-queue" }),
        check: (r, j) => r.status === 202 && j?.queued === true && j?.id === jid,
      });
      let r2 = { ok: false };
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        r2 = await probeJson(checks, baseUrl, `GET /receipts/:id (poll ${i + 1})`, "GET", `/receipts/${jid}`, {
          check: (r, j) => r.status === 200 && j?.status === "done" && j?.processed === "SUNDOG-QUEUE",
        });
        if (r2.ok) break;
      }
      return { passed: r1.ok && r2.ok, checks };
    },
  },

  {
    id: "task-09-do-idempotency-lease",
    title: "Durable Object SQLite Idempotent Lease Lock",
    category: "do_idempotency",
    hasDomainStories: false,
    prompt: [
      "Implement a Durable Object idempotent lease lock in `src/index.ts` bound to `env.LEASE_DO: DurableObjectNamespace` (already wired in `alchemy.run.ts`).",
      "Rules inside `LeaseDO extends DurableObject` (use `this.ctx.storage`, NEVER `this.state`, and `async fetch(request: Request): Promise<Response>` with 1 parameter):",
      "- `POST /leases/:name/acquire` with JSON `{ \"holder\": string, \"idempotencyKey\": string }`:",
      "  - If `idempotencyKey` was already recorded for an acquired lease, return HTTP 200 JSON `{ \"acquired\": true, \"replayed\": true, \"holder\": existing.holder }`.",
      "  - If the lease is currently held by a DIFFERENT holder, return HTTP 409 JSON `{ \"error\": \"lease_held\", \"holder\": current.holder }`.",
      "  - Otherwise store the lease `{ holder, idempotencyKey }` in `this.ctx.storage` and return HTTP 200 JSON `{ \"acquired\": true, \"replayed\": false, \"holder\": holder }`.",
      "- `POST /leases/:name/release` with JSON `{ \"holder\": string }` -> if not held or held by another holder return HTTP 409 JSON `{ \"error\": \"not_holder\" }`; otherwise clear lease and return HTTP 200 JSON `{ \"released\": true }`.",
      "- `GET /leases/:name` -> return HTTP 200 JSON `{ \"held\": boolean, \"holder\": string | null }`.",
      "Verify with `run_tests` (`npx tsc --noEmit`) before calling `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-lease",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const leaseDo = Cloudflare.DurableObject("LEASE_DO", { className: "LeaseDO" });
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        LEASE_DO: leaseDo,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/index.ts": `import { DurableObject } from "cloudflare:workers";

export interface Env {
  LEASE_DO: DurableObjectNamespace;
}

export class LeaseDO extends DurableObject {
  async fetch(_request: Request): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  }
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit",
    async verifyLive(baseUrl) {
      const checks = [];
      const lname = `lock-${Date.now()}`;
      const r1 = await probeJson(checks, baseUrl, "POST acquire alice -> 200 replayed=false", "POST", `/leases/${lname}/acquire`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ holder: "alice", idempotencyKey: "k-1" }),
        check: (r, j) => r.status === 200 && j?.acquired === true && j?.replayed === false && j?.holder === "alice",
      });
      const r2 = await probeJson(checks, baseUrl, "POST acquire replay k-1 -> 200 replayed=true", "POST", `/leases/${lname}/acquire`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ holder: "alice", idempotencyKey: "k-1" }),
        check: (r, j) => r.status === 200 && j?.acquired === true && j?.replayed === true && j?.holder === "alice",
      });
      const r3 = await probeJson(checks, baseUrl, "POST acquire bob -> 409 lease_held", "POST", `/leases/${lname}/acquire`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ holder: "bob", idempotencyKey: "k-2" }),
        check: (r, j) => r.status === 409 && j?.error === "lease_held",
      });
      const r4 = await probeJson(checks, baseUrl, "POST release bob -> 409 not_holder", "POST", `/leases/${lname}/release`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ holder: "bob" }),
        check: (r, j) => r.status === 409 && j?.error === "not_holder",
      });
      const r5 = await probeJson(checks, baseUrl, "POST release alice -> 200", "POST", `/leases/${lname}/release`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ holder: "alice" }),
        check: (r, j) => r.status === 200 && j?.released === true,
      });
      const r6 = await probeJson(checks, baseUrl, "GET lease -> held=false", "GET", `/leases/${lname}`, {
        check: (r, j) => r.status === 200 && j?.held === false,
      });
      return { passed: r1.ok && r2.ok && r3.ok && r4.ok && r5.ok && r6.ok, checks };
    },
  },

  {
    id: "task-10-domain-multi-aggregate",
    title: "Multi-Aggregate @alchemy.run/domain (Inventory + Order) + Live DO",
    category: "domain_multi_aggregate",
    hasDomainStories: true,
    prompt: [
      "Implement BOTH aggregates (`Inventory` and `Order`) in `src/domain/Commerce.model.ts` AND wire the live Durable Object + HTTP routes in `src/index.ts`.",
      "Domain rules (verified by `src/domain/Commerce.story.test.ts` — do NOT modify the test file):",
      "- `Inventory` aggregate: initial `{ _tag: 'Empty', available: 0 }`.",
      "  - `Restock({ qty })`: if qty <= 0 -> `new InvalidQty({ qty })`; else emit `[new StockAdded({ qty })]` -> `{ _tag: 'Stocked', available: s.available + e.qty }`.",
      "  - `ReserveStock({ qty })`: if qty <= 0 -> `new InvalidQty({ qty })`; if qty > s.available -> `new OutOfStock({ available: s.available, requested: qty })`; else emit `[new StockReserved({ qty })]` -> `{ _tag: 'Stocked', available: s.available - e.qty }`.",
      "- `Order` aggregate: initial `{ _tag: 'None' }`.",
      "  - `PlaceOrder({ sku, qty })`: if s._tag !== 'None' -> `new OrderAlreadyPlaced()`; if qty <= 0 -> `new InvalidQty({ qty })`; else emit `[new OrderPlaced({ sku, qty })]` -> `{ _tag: 'Pending', sku: e.sku, qty: e.qty }`.",
      "  - `ConfirmOrder()`: if s._tag === 'None' -> `new OrderNotFound()`; if s._tag === 'Confirmed' -> `new OrderAlreadyConfirmed()`; else emit `[new OrderConfirmed()]` -> `{ _tag: 'Confirmed', sku: s.sku, qty: s.qty }`.",
      "HTTP routes on Worker (`src/index.ts`) backed by `env.COMMERCE_DO` (`CommerceDO extends DurableObject`):",
      "- `POST /inventory/:sku/restock` `{ \"qty\": N }` -> 200 `{ \"sku\": sku, \"state\": state }` or 409 `{ \"error\": tag }`",
      "- `POST /orders/:orderId/place` `{ \"sku\": string, \"qty\": N }` -> atomically checks/reserves stock on `sku` (via `Inventory` aggregate) AND places + confirms the `Order` aggregate; if stock is insufficient returns 409 `{ \"error\": \"OutOfStock\" }` without placing the order; if accepted returns 200 `{ \"orderId\": orderId, \"order\": orderState, \"inventory\": invState }`.",
      "- `GET /inventory/:sku` -> 200 `{ \"sku\": sku, \"state\": invState }`",
      "- `GET /orders/:orderId` -> 200 `{ \"orderId\": orderId, \"state\": orderState }`",
      "Run `run_tests` (`npx tsc --noEmit && npx tsx --test src/domain/Commerce.story.test.ts`) until all tests pass, then call `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-comm",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const commerceDo = Cloudflare.DurableObject("COMMERCE_DO", { className: "CommerceDO" });
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        COMMERCE_DO: commerceDo,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/domain/Commerce.model.ts": `import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export const SkuId = Schema.String.pipe(Schema.brand("SkuId"));
export type SkuId = typeof SkuId.Type;
export const OrderId = Schema.String.pipe(Schema.brand("OrderId"));
export type OrderId = typeof OrderId.Type;

export class InvalidQty extends Domain.Rejection("InvalidQty", { qty: Schema.Int }) {}
export class OutOfStock extends Domain.Rejection("OutOfStock", { available: Schema.Int, requested: Schema.Int }) {}
export class OrderAlreadyPlaced extends Domain.Rejection("OrderAlreadyPlaced") {}
export class OrderNotFound extends Domain.Rejection("OrderNotFound") {}
export class OrderAlreadyConfirmed extends Domain.Rejection("OrderAlreadyConfirmed") {}

export class StockAdded extends Domain.Event("StockAdded", { qty: Schema.Int }) {}
export class StockReserved extends Domain.Event("StockReserved", { qty: Schema.Int }) {}
export class OrderPlaced extends Domain.Event("OrderPlaced", { sku: Schema.String, qty: Schema.Int }) {}
export class OrderConfirmed extends Domain.Event("OrderConfirmed") {}

export class Restock extends Domain.Command("Restock", {
  target: SkuId,
  input: { qty: Schema.Int },
  events: [StockAdded],
  rejects: [InvalidQty],
}) {}

export class ReserveStock extends Domain.Command("ReserveStock", {
  target: SkuId,
  input: { qty: Schema.Int },
  events: [StockReserved],
  rejects: [InvalidQty, OutOfStock],
}) {}

export class PlaceOrder extends Domain.Command("PlaceOrder", {
  target: OrderId,
  input: { sku: Schema.String, qty: Schema.Int },
  events: [OrderPlaced],
  rejects: [OrderAlreadyPlaced, InvalidQty],
}) {}

export class ConfirmOrder extends Domain.Command("ConfirmOrder", {
  target: OrderId,
  events: [OrderConfirmed],
  rejects: [OrderNotFound, OrderAlreadyConfirmed],
}) {}

export const InventoryState = Schema.Union([
  Schema.TaggedStruct("Empty", { available: Schema.Int }),
  Schema.TaggedStruct("Stocked", { available: Schema.Int }),
]);
export type InventoryState = typeof InventoryState.Type;

export const OrderState = Schema.Union([
  Schema.TaggedStruct("None", {}),
  Schema.TaggedStruct("Pending", { sku: Schema.String, qty: Schema.Int }),
  Schema.TaggedStruct("Confirmed", { sku: Schema.String, qty: Schema.Int }),
]);
export type OrderState = typeof OrderState.Type;

export class Inventory extends Domain.Aggregate("Inventory", {
  id: SkuId,
  state: InventoryState,
  initial: { _tag: "Empty", available: 0 },
  commands: [Restock, ReserveStock],
  decide: {
    Restock: () => new InvalidQty({ qty: 0 }),
    ReserveStock: () => new OutOfStock({ available: 0, requested: 1 }),
  },
  evolve: {
    StockAdded: (s) => s,
    StockReserved: (s) => s,
  },
}) {}

export class Order extends Domain.Aggregate("Order", {
  id: OrderId,
  state: OrderState,
  initial: { _tag: "None" },
  commands: [PlaceOrder, ConfirmOrder],
  decide: {
    PlaceOrder: () => new OrderAlreadyPlaced(),
    ConfirmOrder: () => new OrderNotFound(),
  },
  evolve: {
    OrderPlaced: (s) => s,
    OrderConfirmed: (s) => s,
  },
}) {}

export class CommerceModel extends Domain.Model("CommerceModel", {
  aggregates: [Inventory, Order],
}) {}
`,
      "src/domain/Commerce.story.test.ts": `import assert from "node:assert/strict";
import { test } from "node:test";
import * as Domain from "@alchemy.run/domain";
import { Story } from "@alchemy.run/domain/Story";
import * as Effect from "effect/Effect";
import {
  CommerceModel,
  ConfirmOrder,
  InvalidQty,
  Inventory,
  Order,
  OrderAlreadyConfirmed,
  OrderAlreadyPlaced,
  OrderConfirmed,
  OrderNotFound,
  OrderPlaced,
  OutOfStock,
  PlaceOrder,
  ReserveStock,
  Restock,
  StockAdded,
  StockReserved,
} from "./Commerce.model";

const story = Story.make(CommerceModel);
const inv = Inventory.ref("widget-1");
const ord = Order.ref("ord-1");
const run = async (eff: Effect.Effect<unknown, unknown>): Promise<void> => {
  await Effect.runPromise(eff as Effect.Effect<unknown, never>);
};

test("CommerceModel verifies cleanly", () => {
  assert.deepEqual(Domain.verify(CommerceModel), []);
});

test("Inventory restock and reserve happy path", () =>
  run(
    story(
      Story.when(inv, new Restock({ qty: 10 })),
      Story.then(inv, new StockAdded({ qty: 10 })),
      Story.state(inv, { _tag: "Stocked", available: 10 }),
      Story.when(inv, new ReserveStock({ qty: 4 })),
      Story.then(inv, new StockReserved({ qty: 4 })),
      Story.state(inv, { _tag: "Stocked", available: 6 }),
    ),
  ));

test("Inventory rejects invalid qty and out of stock", () =>
  run(
    story(
      Story.when(inv, new Restock({ qty: 0 })),
      Story.rejected(new InvalidQty({ qty: 0 })),
      Story.when(inv, new ReserveStock({ qty: 3 })),
      Story.rejected(new OutOfStock({ available: 0, requested: 3 })),
    ),
  ));

test("Order place and confirm happy path", () =>
  run(
    story(
      Story.when(ord, new PlaceOrder({ sku: "widget-1", qty: 2 })),
      Story.then(ord, new OrderPlaced({ sku: "widget-1", qty: 2 })),
      Story.state(ord, { _tag: "Pending", sku: "widget-1", qty: 2 }),
      Story.when(ord, new ConfirmOrder()),
      Story.then(ord, new OrderConfirmed()),
      Story.state(ord, { _tag: "Confirmed", sku: "widget-1", qty: 2 }),
    ),
  ));

test("Order rejects duplicate place and double confirm", () =>
  run(
    story(
      Story.when(ord, new ConfirmOrder()),
      Story.rejected(new OrderNotFound()),
      Story.when(ord, new PlaceOrder({ sku: "widget-1", qty: 1 })),
      Story.when(ord, new PlaceOrder({ sku: "widget-1", qty: 1 })),
      Story.rejected(new OrderAlreadyPlaced()),
      Story.when(ord, new ConfirmOrder()),
      Story.when(ord, new ConfirmOrder()),
      Story.rejected(new OrderAlreadyConfirmed()),
    ),
  ));
`,
      "src/index.ts": `import { DurableObject } from "cloudflare:workers";
import * as DateTime from "effect/DateTime";
import {
  ConfirmOrder,
  Inventory,
  type InventoryState,
  Order,
  type OrderState,
  PlaceOrder,
  ReserveStock,
  Restock,
} from "./domain/Commerce.model";

export interface Env {
  COMMERCE_DO: DurableObjectNamespace;
}

export function applyInventoryCommand(
  sku: string,
  state: InventoryState,
  cmd: Restock | ReserveStock,
): { ok: true; state: InventoryState } | { ok: false; error: string } {
  const res = Inventory.predict(state, cmd, { id: sku as never, now: DateTime.nowUnsafe() });
  if (res._tag === "Accepted") return { ok: true, state: res.state };
  if (res._tag === "Rejected") return { ok: false, error: res.rejection._tag };
  return { ok: false, error: "Unpredictable" };
}

export function applyOrderCommand(
  orderId: string,
  state: OrderState,
  cmd: PlaceOrder | ConfirmOrder,
): { ok: true; state: OrderState } | { ok: false; error: string } {
  const res = Order.predict(state, cmd, { id: orderId as never, now: DateTime.nowUnsafe() });
  if (res._tag === "Accepted") return { ok: true, state: res.state };
  if (res._tag === "Rejected") return { ok: false, error: res.rejection._tag };
  return { ok: false, error: "Unpredictable" };
}

export class CommerceDO extends DurableObject {
  async fetch(_request: Request): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  }
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit && npx tsx --test src/domain/Commerce.story.test.ts",
    async verifyLive(baseUrl) {
      const checks = [];
      const sku = `w-${Date.now()}`;
      const oid1 = `o1-${Date.now()}`;
      const oid2 = `o2-${Date.now()}`;
      const r1 = await probeJson(checks, baseUrl, "POST restock 5 -> 200", "POST", `/inventory/${sku}/restock`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ qty: 5 }),
        check: (r, j) => r.status === 200 && j?.state?.available === 5,
      });
      const r2 = await probeJson(checks, baseUrl, "POST order 3 -> 200 Confirmed + avail=2", "POST", `/orders/${oid1}/place`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sku, qty: 3 }),
        check: (r, j) => r.status === 200 && j?.order?._tag === "Confirmed" && j?.inventory?.available === 2,
      });
      const r3 = await probeJson(checks, baseUrl, "POST order 4 -> 409 OutOfStock", "POST", `/orders/${oid2}/place`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sku, qty: 4 }),
        check: (r, j) => r.status === 409 && j?.error === "OutOfStock",
      });
      const r4 = await probeJson(checks, baseUrl, "GET inventory -> avail=2", "GET", `/inventory/${sku}`, {
        check: (r, j) => r.status === 200 && j?.state?.available === 2,
      });
      const r5 = await probeJson(checks, baseUrl, "GET order1 -> Confirmed", "GET", `/orders/${oid1}`, {
        check: (r, j) => r.status === 200 && j?.state?._tag === "Confirmed" && j?.state?.qty === 3,
      });
      const r6 = await probeJson(checks, baseUrl, "GET order2 -> None (not placed)", "GET", `/orders/${oid2}`, {
        check: (r, j) => r.status === 200 && j?.state?._tag === "None",
      });
      return { passed: r1.ok && r2.ok && r3.ok && r4.ok && r5.ok && r6.ok, checks };
    },
  },
];
