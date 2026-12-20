// Parity + latency + install-footprint comparison of the two kernel/typecheck.mjs backends:
//   tsc  = TypeScript 5.x compiler API (warm-program reuse, the default)
//   tsrs = @tsrs/wasm 7.1.0 (Rust port of TypeScript 7.1 as WebAssembly, persistent worker thread)
// Each backend runs in its own fresh Node process so cold-start numbers are honest.
// Usage: node bench/tsrs_backend_bench.mjs [--json out.json]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const WARM_RUNS = 20;

async function corpus() {
  const { TORTURE_CASES } = await import("./torture_suite.mjs");
  const { ALCHEMY_TASKS } = await import("../alchemy-bench/tasks.mjs");
  const { ALCHEMY_TASKS_V097 } = await import("../alchemy-bench/tasks_v097.mjs");
  const cases = [];
  for (const tc of TORTURE_CASES) cases.push({ id: tc.id, files: { "src/index.ts": tc.code } });
  for (const [set, tasks] of [["v096", ALCHEMY_TASKS], ["v097", ALCHEMY_TASKS_V097]]) {
    for (const t of tasks) {
      const ts = Object.fromEntries(Object.entries(t.files || {}).filter(([k]) => /\.tsx?$/.test(k)));
      if (Object.keys(ts).length) cases.push({ id: `alchemy-${set}:${t.id}`, files: ts });
    }
  }
  const neg = {
    "neg-ts2322-kv-null": `export default { async fetch(r: Request, env: { KV: KVNamespace }): Promise<Response> { const v = await env.KV.get("x"); const n: number = v; return new Response(String(n)); } };`,
    "neg-ts2339-kv-method": `export interface Env { KV: KVNamespace; }\nexport default { async fetch(request: Request, env: Env): Promise<Response> { const x = await env.KV.nonExistent('k'); return new Response(x); } };`,
    "neg-ts2345-d1-bind": `export interface Env { DB: D1Database }\nexport default { async fetch(_r: Request, env: Env): Promise<Response> { const n: number = "1"; await env.DB.prepare("select 1").bind({}).run(); return new Response(String(n)); } };`,
    "neg-ts1005-syntax": `export default { async fetch(: Promise<Response> { return new Response("x") } };`,
    "neg-ts7006-implicit-any": `export default { async fetch(r): Promise<Response> { return new Response(r.url); } };`,
    "neg-do-missing-member": `import { DurableObject } from "cloudflare:workers";\nexport class C extends DurableObject<{}> { async fetch(): Promise<Response> { await this.ctx.storage.nope(); return new Response("x"); } }`,
    "neg-r2-wrong-arg": `export interface Env { B: R2Bucket }\nexport default { async fetch(_r: Request, env: Env): Promise<Response> { await env.B.put(123); return new Response("x"); } };`,
    "neg-queue-batch": `export default { async queue(batch: MessageBatch<{ id: string }>): Promise<void> { for (const m of batch.messages) { const n: number = m.body.id; m.ack(n); } } };`,
  };
  for (const [id, code] of Object.entries(neg)) cases.push({ id, files: { "src/index.ts": code } });
  cases.push({
    id: "multi-cross-file-ts2345",
    files: {
      "src/index.ts": `import { DurableObject } from "cloudflare:workers"; import { add } from "./util"; export class C extends DurableObject<{}> { async fetch(){ return new Response(String(add(1,"2"))); } }`,
      "src/util.ts": "export function add(a:number,b:number){return a+b}",
    },
  });
  // Documented divergence: tsrs checks against Workers globals only (lib es2022, no DOM), like Cloudflare's
  // recommended tsconfig; the tsc backend keeps TypeScript's default lib (which includes DOM).
  cases.push({
    id: "dom-global-divergence",
    expectDivergence: true,
    files: { "src/index.ts": `export default { async fetch(): Promise<Response> { const t = document.title; return new Response(t); } };` },
  });
  return cases;
}

async function child(backend) {
  const t0 = performance.now();
  const { typecheckWorkersFiles } = await import("../kernel/typecheck.mjs");
  const importMs = performance.now() - t0;
  const cases = await corpus();
  const results = {};
  let firstMs = null;
  const perCase = [];
  for (const c of cases) {
    const r = typecheckWorkersFiles(c.files, { backend });
    if (firstMs === null) firstMs = r.elapsedMs;
    else perCase.push(r.elapsedMs);
    results[c.id] = { ok: r.ok, errors: r.errors };
  }
  const warm = [];
  const probe = cases.find((c) => c.id === "neg-ts2339-kv-method").files["src/index.ts"];
  for (let i = 0; i < WARM_RUNS; i++) {
    const r = typecheckWorkersFiles({ "src/index.ts": `${probe}\n// run ${i}` }, { backend });
    warm.push(r.elapsedMs);
  }
  const rss = process.memoryUsage().rss;
  return { backend, importMs, firstMs, perCase, warm, results, rssBytes: rss };
}

function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { n: s.length, p50: +q(0.5).toFixed(2), p95: +q(0.95).toFixed(2), max: +s[s.length - 1].toFixed(2) };
}

function dirBytes(dir) {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? dirBytes(p) : fs.statSync(p).size;
  }
  return total;
}

if (process.argv[2] === "--child") {
  const out = await child(process.argv[3]);
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

const runs = {};
for (const backend of ["tsc", "tsrs"]) {
  const t0 = performance.now();
  const p = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--child", backend], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, SUNDOG_TS_BACKEND: "" },
  });
  if (p.status !== 0) {
    console.error(p.stderr);
    process.exit(1);
  }
  runs[backend] = { ...JSON.parse(p.stdout), processMs: performance.now() - t0 };
}

const ids = Object.keys(runs.tsc.results);
const mismatches = [];
let verdictAgree = 0;
let exactAgree = 0;
for (const id of ids) {
  const a = runs.tsc.results[id];
  const b = runs.tsrs.results[id];
  if (a.ok === b.ok) verdictAgree++;
  const same = JSON.stringify(a.errors) === JSON.stringify(b.errors);
  if (same) exactAgree++;
  else mismatches.push({ id, tsc: a.errors, tsrs: b.errors });
}
// Gate: every case must reach the same ok/fail verdict, except the documented DOM-lib divergence. Exact diagnostic
// text can differ between TypeScript 5.x and 7.x (for example TS2307 vs TS2591 for a missing node: module, or TS7
// reporting only syntax errors once parsing fails); those are listed for review, not hidden.
const unexpected = ids
  .filter((id) => id !== "dom-global-divergence" && runs.tsc.results[id].ok !== runs.tsrs.results[id].ok)
  .map((id) => ({ id, tsc: runs.tsc.results[id].errors, tsrs: runs.tsrs.results[id].errors }));
const nm = path.join(REPO, "alchemy-bench", "node_modules");
const report = {
  node: process.version,
  corpusSize: ids.length,
  verdictAgree,
  exactDiagnosticAgree: exactAgree,
  verdictMismatches: unexpected,
  diagnosticTextDiffs: mismatches.filter((m) => m.id !== "dom-global-divergence"),
  documentedDivergence: mismatches.filter((m) => m.id === "dom-global-divergence"),
  latencyMs: Object.fromEntries(
    Object.entries(runs).map(([k, r]) => [
      k,
      {
        moduleImport: +r.importMs.toFixed(2),
        firstCheckCold: r.firstMs,
        corpusPerCase: stats(r.perCase),
        warmSingleFile: stats(r.warm),
        processRssMB: +(r.rssBytes / 1048576).toFixed(1),
      },
    ]),
  ),
  installFootprintBytes: {
    typescript: dirBytes(path.join(nm, "typescript")),
    typescriptJsLoaded: fs.statSync(path.join(nm, "typescript", "lib", "typescript.js")).size,
    tsrsWasm: dirBytes(path.join(nm, "@tsrs", "wasm")),
    tsrsWasmBinary: fs.statSync(path.join(nm, "@tsrs", "wasm", "tsrs.wasm")).size,
  },
};
const jsonIdx = process.argv.indexOf("--json");
if (jsonIdx > 0) fs.writeFileSync(process.argv[jsonIdx + 1], JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
process.exit(unexpected.length ? 1 : 0);
