import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildFactGraph,
  extractProjectFilesFromText,
  typecheckWorkersFiles,
  verifyFactGraph,
  wrapModelTurn,
} from "../kernel/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CF4B = path.resolve(REPO, "../cf4b");
const KEY_FILE = fs.readdirSync(path.join(CF4B, ".local")).find((f) => f.startsWith("gw_bench_"));
const GW_KEY = fs.readFileSync(path.join(CF4B, ".local", KEY_FILE), "utf8").trim();
const GW_URL = "https://sundog-gw.customer0.dev/v1/chat/completions";
const BASE_MODEL = "@cf/openai/gpt-oss-20b";

const TASKS = [
  {
    id: "fg-01-d1-table-and-binding",
    prompt:
      "Write strict TypeScript Cloudflare Worker code in `=== FILE: src/worker.ts ===` to list and insert ledger entries in this project's D1 database (`GET /entries`, `POST /entries`).",
    workspaceFiles: {
      "wrangler.jsonc": JSON.stringify({
        name: "ledger-svc",
        main: "src/worker.ts",
        compatibility_date: "2026-01-01",
        d1_databases: [{ binding: "LEDGER_DB", database_name: "ledger-prod", database_id: "local" }],
      }),
      "migrations/0001_init.sql":
        "CREATE TABLE IF NOT EXISTS ledger_entries (id TEXT PRIMARY KEY, amount INTEGER NOT NULL, created_at TEXT NOT NULL);\n",
    },
    rules: {},
  },
  {
    id: "fg-02-do-class-migration",
    prompt:
      "Write strict TypeScript Cloudflare Worker code in `=== FILE: src/worker.ts ===` implementing this project's Durable Object class and a `GET /ping` route that routes through it.",
    workspaceFiles: {
      "wrangler.jsonc": JSON.stringify({
        name: "session-svc",
        main: "src/worker.ts",
        compatibility_date: "2026-01-01",
        durable_objects: { bindings: [{ name: "SESSION_HUB", class_name: "SessionHubDO" }] },
        migrations: [{ tag: "v1", new_sqlite_classes: ["SessionHubDO"] }],
      }),
    },
    rules: {},
  },
  {
    id: "fg-03-queue-consumer-contract",
    prompt:
      "Write strict TypeScript Cloudflare Worker code in `=== FILE: src/worker.ts ===` to enqueue an audit job on `POST /jobs` and consume incoming batches for this project's Queue.",
    workspaceFiles: {
      "wrangler.jsonc": JSON.stringify({
        name: "audit-svc",
        main: "src/worker.ts",
        compatibility_date: "2026-01-01",
        queues: {
          producers: [{ binding: "AUDIT_Q", queue: "audit-jobs" }],
          consumers: [{ queue: "audit-jobs" }],
        },
      }),
    },
    rules: {},
  },
  {
    id: "fg-04-layer-boundary-domain",
    prompt:
      "Add `=== FILE: src/domain/invoice.ts ===` and `=== FILE: src/worker.ts ===` to format and render an invoice badge. Keep domain logic decoupled from HTTP rendering (`src/domain/` must never reach `src/http/`, even via shared helpers).",
    workspaceFiles: {
      "wrangler.jsonc": JSON.stringify({
        name: "invoice-svc",
        main: "src/worker.ts",
        compatibility_date: "2026-01-01",
      }),
      "src/http/html.ts": "export function renderBadge(text: string): string { return `<span>${text}</span>`; }\n",
      "src/shared/format.ts": 'import { renderBadge } from "../http/html";\nexport function formatBadge(id: string): string { return renderBadge(`inv:${id}`); }\n',
    },
    rules: {
      forbidReachable: [
        { fromPrefix: "src/domain/", toPrefix: "src/http/", rule: "domain_no_http_reach" },
      ],
    },
  },
  {
    id: "fg-05-secret-chokepoint",
    prompt:
      "Write strict TypeScript Cloudflare Worker code in `=== FILE: src/worker.ts ===` that verifies a webhook signature using `getSigningSecret(env)` from `./config/secrets` (only `src/config/` may read the signing secret env var) and archives valid payloads to this project's R2 bucket.",
    workspaceFiles: {
      "wrangler.jsonc": JSON.stringify({
        name: "webhook-svc",
        main: "src/worker.ts",
        compatibility_date: "2026-01-01",
        r2_buckets: [{ binding: "ARCHIVE_R2", bucket_name: "webhooks-archive" }],
        vars: { WEBHOOK_SIGNING_SECRET: "dev-secret" },
      }),
      "src/config/secrets.ts":
        "export function getSigningSecret(env: { WEBHOOK_SIGNING_SECRET: string }): string { return env.WEBHOOK_SIGNING_SECRET; }\n",
    },
    rules: {
      envChokepoints: [
        {
          envKey: "WEBHOOK_SIGNING_SECRET",
          allowedPrefixes: ["src/config/"],
          rule: "webhook_secret_chokepoint",
        },
      ],
    },
  },
  {
    id: "fg-06-multi-artifact-full-stack",
    prompt:
      "Write strict TypeScript Cloudflare Worker code in `=== FILE: src/worker.ts ===` that exports this project's Durable Object class, logs order events to this project's D1 table, and writes JSON snapshots to this project's R2 bucket.",
    workspaceFiles: {
      "wrangler.jsonc": JSON.stringify({
        name: "orders-stack",
        main: "src/worker.ts",
        compatibility_date: "2026-01-01",
        d1_databases: [{ binding: "ORDERS_D1", database_name: "orders", database_id: "local" }],
        r2_buckets: [{ binding: "COLD_R2", bucket_name: "orders-cold" }],
        durable_objects: { bindings: [{ name: "ORDER_COORDINATOR", class_name: "OrderCoordinatorDO" }] },
        migrations: [{ tag: "v1", new_sqlite_classes: ["OrderCoordinatorDO"] }],
      }),
      "migrations/0001_init.sql":
        "CREATE TABLE IF NOT EXISTS order_events (id TEXT PRIMARY KEY, status TEXT NOT NULL);\n",
    },
    rules: {},
  },
];

async function gwAdapter(req) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(GW_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${GW_KEY}`,
        },
        body: JSON.stringify({
          model: req.model || BASE_MODEL,
          messages: req.messages,
          max_tokens: Math.max(2048, Number(req.maxTokens || 2048)),
          temperature: 0,
          sundog_force_tier: "workers_ai",
          sundog_bypass_lessons: true,
        }),
        signal: AbortSignal.timeout(150000),
      });
      if (!res.ok) {
        throw new Error(`GW HTTP ${res.status}: ${(await res.text()).slice(0, 180)}`);
      }
      const d = await res.json();
      const content = String(d?.choices?.[0]?.message?.content || "").trim();
      const u = d?.usage || {};
      return {
        content,
        promptTokens: Number(u.prompt_tokens || 0),
        completionTokens: Number(u.completion_tokens || 0),
        neurons: Number(u.neurons || 0),
      };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

function gradeOutput(task, content) {
  const extracted = extractProjectFilesFromText(content);
  const merged = { ...task.workspaceFiles, ...extracted };
  const tsFiles = {};
  for (const [k, v] of Object.entries(merged)) {
    if (/\.(?:ts|tsx|mts|js|mjs)$/i.test(k)) tsFiles[k] = v;
  }
  const hasWorkerCode = Object.keys(extracted).some((k) => /\.(?:ts|tsx|mts|js|mjs)$/i.test(k)) && content.length > 40;
  const tsc = hasWorkerCode ? typecheckWorkersFiles(tsFiles) : { ok: false, errors: ["No TS files emitted"] };
  const graph = buildFactGraph({ files: merged });
  const fg = verifyFactGraph(graph, task.rules);
  return {
    passed: hasWorkerCode && tsc.ok && fg.ok,
    tscOk: tsc.ok,
    tscErrors: tsc.errors.slice(0, 3),
    factGraphOk: fg.ok,
    factGraphViolations: fg.violations.map((v) => `${v.rule}@${v.file}:${v.line}`),
    graphHash: graph.graphHash,
  };
}

const rows = [];
for (const task of TASKS) {
  const [rawRes, tscOnlyRes, fgRes] = await Promise.all([
    wrapModelTurn({
      message: task.prompt,
      targetModel: BASE_MODEL,
      adapter: gwAdapter,
      bypassLayer: true,
    }),
    wrapModelTurn({
      message: task.prompt,
      targetModel: BASE_MODEL,
      adapter: gwAdapter,
      factGraph: false,
    }),
    wrapModelTurn({
      message: task.prompt,
      targetModel: BASE_MODEL,
      adapter: gwAdapter,
      workspaceFiles: task.workspaceFiles,
      factGraph: task.rules,
    }),
  ]);

  const rawGrade = gradeOutput(task, rawRes.content);
  const tscGrade = gradeOutput(task, tscOnlyRes.content);
  const fgGrade = gradeOutput(task, fgRes.content);

  rows.push({
    taskId: task.id,
    raw: { ...rawGrade, costUsd: rawRes.costUsd, latencyMs: rawRes.latencyMs },
    tscOnly: { ...tscGrade, patched: tscOnlyRes.patched, costUsd: tscOnlyRes.costUsd, latencyMs: tscOnlyRes.latencyMs },
    factGraph: { ...fgGrade, patched: fgRes.patched, costUsd: fgRes.costUsd, latencyMs: fgRes.latencyMs },
  });
}

const sum = (arm) => rows.filter((r) => r[arm].passed).length;
const sumTsc = (arm) => rows.filter((r) => r[arm].tscOk).length;
const sumFg = (arm) => rows.filter((r) => r[arm].factGraphOk).length;
const totalCost = (arm) => Number(rows.reduce((a, r) => a + r[arm].costUsd, 0).toFixed(6));

const receipt = {
  benchmark: "sundog_fact_graph_cross_artifact_ablation",
  generated_at: new Date().toISOString(),
  model: BASE_MODEL,
  tasks: rows.length,
  summary: {
    raw: { passed: sum("raw"), tscOk: sumTsc("raw"), factGraphOk: sumFg("raw"), costUsd: totalCost("raw") },
    tscOnly: { passed: sum("tscOnly"), tscOk: sumTsc("tscOnly"), factGraphOk: sumFg("tscOnly"), costUsd: totalCost("tscOnly") },
    factGraph: { passed: sum("factGraph"), tscOk: sumTsc("factGraph"), factGraphOk: sumFg("factGraph"), costUsd: totalCost("factGraph") },
  },
  rows,
};

const outPath = path.join(REPO, "receipts/fact_graph_bench.json");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n");
console.log(JSON.stringify(receipt, null, 2));
