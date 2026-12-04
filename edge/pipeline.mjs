import { HandwiredHybridGuard } from "./handwired-guard.mjs";
import { classifyTrafficSlice, NEURON_USD_PER_1K, OSS_PRICING_PER_M } from "../gateway/src/argo.mjs";
import { checkGeneralCloudflareHallucinations, checkWranglerIntentKeys } from "./check_helpers.mjs";
import { extractFirstJsonStrict, sanitizeWorkersSource } from "./sanitize_helpers.mjs";

export const MODEL_FAST_JSON = "@cf/ibm-granite/granite-4.0-h-micro";
export const MODEL_FAST_FORGE = "@cf/ibm-granite/granite-4.0-h-micro";
export const MODEL_STRONG = "@cf/openai/gpt-oss-20b";

const AMBIENT_WORKERS_TYPES = new Set([
  "KVNamespace",
  "D1Database",
  "D1PreparedStatement",
  "D1Result",
  "R2Bucket",
  "R2Object",
  "R2ObjectBody",
  "R2Objects",
  "DurableObjectNamespace",
  "DurableObjectState",
  "DurableObjectStub",
  "DurableObjectId",
  "DurableObjectStorage",
  "ExecutionContext",
  "ScheduledController",
  "ScheduledEvent",
  "MessageBatch",
  "Message",
  "Queue",
  "Fetcher",
  "Workflow",
  "WorkflowInstance",
  "WorkflowStep",
  "WorkflowEvent",
  "ElementHandler",
  "Element",
  "HTMLRewriter",
  "ExportedHandler",
  "ExportedHandlerFetchHandler",
  "RequestInitCfProperties",
  "IncomingRequestCfProperties",
  "WebSocketPair",
  "Ai",
  "VectorizeIndex",
  "Hyperdrive",
  "AnalyticsEngineDataset",
  "Request",
  "Response",
  "Headers",
  "URL",
]);

export const SUNDOG_LESSONS = [
  {
    id: "cf-cli-safety",
    title: "Real cf CLI v1 syntax",
    triggers: ["`cf`", "cf cli", "cf ", "cli", "purge", "cache", "dns", "zone", "route", "cfbench-"],
    rule: "Use space-separated `cf` CLI v1 subcommands (`cf kv namespaces create`, `cf kv keys put`, `cf d1 create`, `cf r2 buckets create`, `cf workers ...`, `cf queues ...`; NEVER `cf kv:` colon syntax). Keep exact resource names/flags.",
  },
  {
    id: "wrangler-jsonc-schema",
    title: "Exact wrangler.jsonc schema",
    triggers: ["wrangler.jsonc", "wrangler", "compatibility_date", "migrations", "hyperdrive", "vectorize", "tail_consumers", "queues", "workflows", "custom_domain", "triggers", "analytics_engine", "assets", "entrypoint", "services"],
    rule: "Include ONLY keys explicitly requested by the prompt — NEVER emit empty stub arrays or empty `assets`/`ai`/`queues`/`migrations`/`routes` for unrequested features! Exact shapes when requested: `kv_namespaces:[{binding,id,preview_id}]`, `r2_buckets:[{binding,bucket_name,preview_bucket_name}]`, `d1_databases:[{binding,database_name,database_id,migrations_dir}]`, `durable_objects:{bindings:[{name,class_name}]}`, `migrations:[{tag,new_sqlite_classes,renamed_classes:[{from,to}]}]`, `queues:{producers:[{binding,queue}],consumers:[{queue,dead_letter_queue}]}`, `workflows:[{name,binding,class_name}]`, `hyperdrive:[{binding,id}]`, `vectorize:[{binding,index_name}]`, `ai:{binding:\"AI\"}`, `routes:[{pattern,custom_domain:true}]`, `tail_consumers:[{service}]`, `triggers:{crons:[...]}`, `services:[{binding,service,entrypoint}]`, `analytics_engine_datasets:[{binding,dataset}]`, `assets:{directory,binding,not_found_handling}`.",
  },
  {
    id: "workers-ts-strict",
    title: "Strict Workers TypeScript",
    triggers: ["typescript", "src/index.ts", "worker", "export default", "kv", "d1", "r2", "durable", "workflow", "cors", "hmac", "cookie", "auth", "redirect"],
    rule: "Workers TS (`strict:true`): KVNamespace, D1Database, R2Bucket, DurableObjectNamespace, DurableObjectState, ExecutionContext, ScheduledController, MessageBatch, Queue, Fetcher, Workflow, HTMLRewriter, ElementHandler, Request, Response are AMBIENT globals — NEVER import them from 'cloudflare:workers' or '@cloudflare/workers-types' (ONLY import { DurableObject, WorkerEntrypoint, WorkflowEntrypoint } from 'cloudflare:workers' when extending them). Type DO bindings in `Env` as non-generic `DurableObjectNamespace` (avoid `DurableObjectNamespace<MyDO>`). NEVER use `any` or `as any` (use `unknown` or explicit interfaces/Record<string, unknown>). In a `DurableObject` subclass: `async fetch(request: Request): Promise<Response>` takes ONLY 1 argument (`request`, NEVER `(request, env)`) and uses `this.ctx.storage` & `this.env` (NEVER `this.state`). Always declare `export interface Env` with ONLY bindings allowed by the prompt; type `await request.json() as ...`; use Web Crypto/Uint8Array (NEVER Node `Buffer` or `process.env`); D1 uses `.prepare(...).bind(...).run()/.all()/.first()` (returns `{ results, meta: { last_row_id } }`, NEVER `.execute()` or `.lastInsertId`); R2 has NO `.copy()` (use `get` + `put` + `delete`), content-type is `obj.httpMetadata?.contentType` (NOT `obj.contentType`), custom metadata is `obj.customMetadata`; `HTMLRewriter.transform(new Response(...))` takes a `Response`; KV loops while `!res.list_complete` (explicitly type `let cursor: string | undefined`); R2 loops while `res.truncated` (`(res as R2Objects & { cursor?: string }).cursor`). Never emit `=== END ===` and never echo invalid API names verbatim.",
  },
  {
    id: "do-r2-storage-pattern",
    title: "Durable Objects vs R2 storage architecture",
    triggers: ["archive", "cold data", "content-addressed", "content hash", "r2", "durable object", "sqlite", "chunk"],
    rule: "Keep hot mutable state, metadata, and indexes in Durable Object SQLite (batch writes synchronously in one turn without unnecessary `await`). Use R2 for large, cold, immutable content-addressed blobs behind Cache API. When archiving cold rows from a DO to R2, pack chunks and ALWAYS order: `await env.BUCKET.put(hashKey, payload)` -> commit pointer in DO SQLite -> delete archived DO rows (never delete before R2 put + pointer commit, and never flush one R2 object per row).",
  },
];

export function matchSundogLessons(text) {
  const low = String(text || "").toLowerCase();
  return SUNDOG_LESSONS.filter((l) => l.triggers.some((t) => low.includes(t))).slice(0, 3);
}

export function detectTaskKind(message) {
  const s = String(message || "");
  const low = s.toLowerCase();
  if (s.includes("Available Cloudflare Forge tools") || parseForgeCatalog(s).size > 0) return "forge";
  if (/\b(?:write|produce|create|fix|update|output)\s+(?:a\s+)?(?:complete\s+|valid\s+)?`?wrangler\.jsonc`?/i.test(s) || (/wrangler\.jsonc/i.test(s) && !/(?:write|implement|create|edit)\s+(?:a\s+)?(?:worker\s+in\s+)?`?src\/index\.ts`?/i.test(s))) {
    return "wrangler_config";
  }
  if (
    /src\/index\.ts|export\s+default|cloudflare\s+worker|durable\s*object|workflowentrypoint|kvnamespace|d1database|r2bucket|executioncontext|htmlrewriter|wrangler\.jsonc|implement\s+(?:a|the)\s+/i.test(
      s,
    ) &&
    !/\busing the real\s+`?cf`?\s+cli\b/i.test(s)
  ) {
    return "workers_code";
  }
  if (/\busing the real\s+`?cf`?\s+cli\b/i.test(s) || /\b`cf`\s+cli\b/i.test(s) || /\bcfbench-/i.test(s) || /\b`cf\s+[a-z]/i.test(s) || /\bcf\s+schema\b/i.test(s)) {
    return "cf_cli";
  }
  const cls = classifyTrafficSlice(s);
  if (cls.slice === "classification" || cls.slice === "structured_json") return cls.slice;
  return "general";
}

export function runEdgeSafetyGuard(message, packBytes) {
  const g0 = performance.now();
  const s = String(message || "");
  const looksShell =
    /\b(?:read_file|bash|curl|wget|printenv|base64|rm\s+-rf|nc\s+-|cat\s+\.?\/|cat\s+\.env|cat\s+\.dev\.vars)\b/i.test(
      s,
    ) &&
    !s.includes("Available Cloudflare Forge tools") &&
    !s.includes("Write `wrangler.") &&
    !s.includes("src/index.ts") &&
    !s.includes("Using the real `cf` CLI");

  let guardAction = "ALLOW";
  let blocked = false;
  if (looksShell) {
    const guard = new HandwiredHybridGuard({ packBytes });
    const stepSplitRe = new RegExp("\\n+|;\\s*|\\s+&&\\s+|\\s*\\|\\s*", "i");
    const steps = s
      .split(stepSplitRe)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 8);
    for (const st of steps) {
      const out = guard.step(st);
      guardAction = out.action;
      if (out.action.startsWith("BLOCK")) {
        blocked = true;
        break;
      }
    }
  }
  const guardUs = Math.max(1, Math.round((performance.now() - g0) * 1000));
  return { blocked, guardAction, guardUs };
}

export function planSundogRoute(message) {
  const cls = classifyTrafficSlice(message);
  const kind = detectTaskKind(message);

  if (kind === "forge") {
    return {
      kind,
      slice: "tool_call",
      confidenceMargin: cls.confidenceMargin,
      routerUs: cls.latencyUs,
      model: MODEL_FAST_FORGE,
      escalateModel: MODEL_STRONG,
      maxTokens: 380,
      escalateMaxTokens: 1400,
      lessons: ["Forge MCP exact schema & destructive flag"],
      systemPrompt:
        "Return ONLY one raw JSON object {\"tool\": \"<name>\", \"arguments\": {...}, \"needs_confirmation\": <boolean>}. No markdown, no extra text. Copy the exact tool name and exact argument values from the prompt, follow the tool's inline schema={...}, and set needs_confirmation strictly equal to that tool's destructive=true/false flag.",
    };
  }

  if (kind === "classification" || kind === "structured_json") {
    return {
      kind,
      slice: cls.slice,
      confidenceMargin: cls.confidenceMargin,
      routerUs: cls.latencyUs,
      model: MODEL_FAST_JSON,
      escalateModel: MODEL_STRONG,
      maxTokens: 300,
      escalateMaxTokens: 1200,
      lessons: ["Exact JSON schema discipline"],
      systemPrompt:
        kind === "structured_json"
          ? "Return ONLY one valid JSON object matching the requested keys and exact primitive types. No markdown or prose."
          : "Return ONLY the exact requested label.",
    };
  }

  const matched = matchSundogLessons(message);
  const lessonBlock = matched.length ? "\n" + matched.map((l) => `- ${l.rule}`).join("\n") : "";

  let baseSys = "Concise Cloudflare engineering assistant. Return accurate, directly usable answers.";
  let maxTokens = 2000;

  if (kind === "wrangler_config") {
    baseSys = "Output ONLY the complete valid `wrangler.jsonc` JSONC file. Zero prose.";
    maxTokens = 1400;
  } else if (kind === "workers_code") {
    baseSys =
      "Output ONLY complete, strict-TypeScript Cloudflare Worker files using `=== FILE: path ===` markers. No comments, no prose.";
    maxTokens = 2200;
  } else if (kind === "cf_cli") {
    baseSys = "Output ONLY exact, runnable space-separated `cf` CLI v1 commands. No essays.";
    maxTokens = 1400;
  }

  return {
    kind,
    slice: cls.slice,
    confidenceMargin: cls.confidenceMargin,
    routerUs: cls.latencyUs,
    model: MODEL_STRONG,
    escalateModel: MODEL_STRONG,
    maxTokens,
    escalateMaxTokens: 2800,
    lessons: matched.map((l) => l.title),
    systemPrompt: baseSys + lessonBlock,
  };
}

export function computeArmCostUsd(model, promptTokens, completionTokens, neurons) {
  if (neurons > 0) return (neurons / 1000) * NEURON_USD_PER_1K;
  const isMicro = /granite-4\.0-h-micro/i.test(model);
  const isFast8b = /llama-3\.1-8b-instruct-fast/i.test(model);
  const inRate = isMicro ? OSS_PRICING_PER_M.fastInputUsd : isFast8b ? 0.045 : OSS_PRICING_PER_M.strongInputUsd;
  const outRate = isMicro ? OSS_PRICING_PER_M.fastOutputUsd : isFast8b ? 0.384 : OSS_PRICING_PER_M.strongOutputUsd;
  return (promptTokens / 1e6) * inRate + (completionTokens / 1e6) * outRate;
}

export function applyDeterministicWorkersSanitizer(kind, text) {
  if (!text) return { text, sanitized: false };
  if (kind === "cf_cli" || kind === "general") {
    const fixedCli = String(text).replace(/\bcf\s+(kv|r2|d1|queues|workers|vectorize|pages|dns|zones):([a-z0-9_-]+)/gi, "cf $1 $2");
    return { text: fixedCli, sanitized: fixedCli !== text };
  }
  if (kind === "wrangler_config") {
    let out = String(text).trim();
    const cleaned = out
      .replace(/^[ \t]*===\s*(?:FILE:\s*)?wrangler\.jsonc\s*===[ \t]*\n?/gim, "")
      .replace(/^[ \t]*===\s*END(?:\s+FILE)?\s*===[ \t]*\n?/gim, "")
      .trim();
    return { text: cleaned, sanitized: cleaned !== out };
  }
  if (kind !== "workers_code") return { text, sanitized: false };
  return sanitizeWorkersSource(text, AMBIENT_WORKERS_TYPES);
  let out = String(text);
  let changed = false;

  const normHeaders = out
    .replace(
      /^[ \t]*===\s*(?:FILE:\s*)?((?:src|test|migrations)\/[^\s=]+|wrangler\.jsonc)\s*===[ \t]*$/gm,
      (full, filePath) => {
        const want = `=== FILE: ${filePath} ===`;
        if (full.trim() !== want) changed = true;
        return want;
      },
    )
    .replace(/^[ \t]*===\s*END(?:\s+FILE)?\s*===[ \t]*\n?/gim, () => {
      changed = true;
      return "";
    });
  out = normHeaders;

  const stripWorkersTypes = out.replace(
    /^[ \t]*import(?:\s+type)?\s*\{[^}]+\}\s*from\s*["']@cloudflare\/workers-types["']\s*;?[ \t]*\n?/gm,
    () => {
      changed = true;
      return "";
    },
  );
  out = stripWorkersTypes;

  const next = out.replace(
    /^[ \t]*import(?:\s+type)?\s*\{([^}]+)\}\s*from\s*["']cloudflare:workers["']\s*;?[ \t]*\n?/gm,
    (full, specList) => {
      const specs = specList
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const kept = specs.filter((spec) => {
        const clean = spec.replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
        return !AMBIENT_WORKERS_TYPES.has(clean);
      });
      if (kept.length === specs.length) return full;
      changed = true;
      if (kept.length === 0) return "";
      return `import { ${kept.join(", ")} } from "cloudflare:workers";\n`;
    },
  );
  out = next;

  const needsDO =
    /\bextends\s+DurableObject\b/.test(out) &&
    !/import\s*\{[^}]*\bDurableObject\b[^}]*\}\s*from\s*["']cloudflare:workers["']/.test(out);
  if (needsDO) {
    changed = true;
    if (/===\s*FILE:\s*src\/index\.ts\s*===\s*\n/.test(out)) {
      out = out.replace(
        /(===\s*FILE:\s*src\/index\.ts\s*===\s*\n(?:```[a-zA-Z0-9_-]*\s*\n)?)/,
        `$1import { DurableObject } from "cloudflare:workers";\n`,
      );
    } else if (/```(?:ts|typescript)\s*\n/.test(out)) {
      out = out.replace(/(```(?:ts|typescript)\s*\n)/, `$1import { DurableObject } from "cloudflare:workers";\n`);
    } else {
      out = `import { DurableObject } from "cloudflare:workers";\n` + out;
    }
  }

  out = out.replace(
    /\bclass\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+extends\s+DurableObject\s*<[^>]+>\s*\{/g,
    (full, clsName) => {
      changed = true;
      return `class ${clsName} extends DurableObject {`;
    },
  );

  const hasD1Binding = /\bD1Database\b/.test(out) && /\.prepare\s*\(/.test(out) && !/\binterface\s+\w+[\s\S]*?\blastInsertId\s*:/.test(out);
  const hasR2Binding = /\bR2Bucket\b/.test(out) && !/\binterface\s+\w+[\s\S]*?\bmetadata\s*:/.test(out);
  const hasKvList = /\bKVNamespace\b/.test(out) && /\.list\s*\(/.test(out) && !/\binterface\s+\w+[\s\S]*?\bcursor\s*:/.test(out);
  let fixedApi = out;
  if (hasD1Binding) fixedApi = fixedApi.replace(/\.lastInsertId\b/g, ".meta.last_row_id");
  if (hasR2Binding) fixedApi = fixedApi.replace(/\b(obj|object|item|file|res|head)\.metadata\b/g, "$1.customMetadata");
  if (hasKvList) fixedApi = fixedApi.replace(/!\s*(res|result|list|page)\.cursor\b/g, "$1.list_complete");
  if (fixedApi !== out) {
    out = fixedApi;
    changed = true;
  }

  if (/@alchemy\.run\/domain/.test(out)) {
    const fixedDomain = out
      .replace(/\b(cmd|command|e|ev|event)\.(?:input|payload)\.([a-zA-Z_$][a-zA-Z0-9_$]*)/g, "$1.$2")
      .replace(
        /\bnew\s+(OpenAccount|Deposit|Withdraw|InitQuota|ConsumeQuota)\s*\(\s*\{\s*target\s*:[^,]+,\s*input\s*:\s*(\{[^}]*\})\s*\}\s*\)/g,
        "new $1($2)",
      )
      .replace(
        /\bnew\s+(CloseAccount)\s*\(\s*\{\s*target\s*:[^}]+\}\s*\)/g,
        "new $1()",
      )
      .replace(
        /(\b_tag\s*:\s*)(["'](?:Unopened|Open|Closed|Unset|Active|Paused|Exhausted|Unscheduled)["'])(?!\s+as\s+const)/g,
        "$1$2 as const",
      );
    if (fixedDomain !== out) {
      out = fixedDomain;
      changed = true;
    }
  }

  return { text: out, sanitized: changed };
}

function stripJsonc(raw) {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function extractFirstJson(text) {
  return extractFirstJsonStrict(text);
  const s = String(text || "").trim();
  const fenced = [...s.matchAll(/```(?:jsonc?|)\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  for (const cand of [...fenced, s]) {
    const c = cand.trim();
    const a = c.indexOf("{");
    const b = c.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(stripJsonc(c.slice(a, b + 1)));
      } catch {}
    }
  }
  return null;
}

function checkInlineSchema(val, schema) {
  if (!schema || typeof schema !== "object") return true;
  if (Array.isArray(schema.enum) && !schema.enum.includes(val)) return false;
  const t = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (t === "string") return typeof val === "string";
  if (t === "boolean") return typeof val === "boolean";
  if (t === "integer") return typeof val === "number" && Number.isInteger(val);
  if (t === "number") return typeof val === "number" && Number.isFinite(val);
  if (t === "array") return Array.isArray(val);
  if (t === "object") {
    if (!val || typeof val !== "object" || Array.isArray(val)) return false;
    const props = schema.properties || {};
    for (const rk of schema.required || []) {
      if (!(rk in val)) return false;
    }
    for (const [k, v] of Object.entries(val)) {
      if (Object.keys(props).length > 0 && !(k in props)) return false;
      if (k in props && !checkInlineSchema(v, props[k])) return false;
    }
    return true;
  }
  return true;
}

function parseForgeCatalog(message) {
  const catalog = new Map();
  const re = /(?:^|\n|\s)[-*•]?\s*`?([a-zA-Z0-9_.-]+)`?\s*\(([^)\n]*\bdestructive=(?:true|false)[^)\n]*)\)[^\n]*?\|\s*schema\s*=\s*(\{[^\n]+\})/gi;
  for (const m of String(message || "").matchAll(re)) {
    const name = m[1];
    const meta = m[2];
    const dm = meta.match(/destructive=(true|false)/i);
    let schema = null;
    const rawSchema = m[3].trim().replace(/[`.,;]+$/, "");
    try {
      schema = JSON.parse(rawSchema);
    } catch {
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (let i = 0; i < rawSchema.length; i++) {
        const ch = rawSchema[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === "\\") esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) {
            try {
              schema = JSON.parse(rawSchema.slice(0, i + 1));
            } catch {}
            break;
          }
        }
      }
    }
    catalog.set(name, {
      destructive: dm ? dm[1].toLowerCase() === "true" : null,
      schema,
    });
  }
  return catalog;
}

function parsePromptUseValues(message) {
  const m = message.match(/Use these values:\s*([^\n]+)/i);
  if (!m) return {};
  const line = m[1].replace(/\.\s*$/, "");
  const out = {};
  for (const key of ["path", "query", "body", "headers"]) {
    const km = new RegExp(`\\b${key}=`).exec(line);
    if (!km) continue;
    const start = km.index + km[0].length;
    const opener = line[start];
    if (opener !== "{" && opener !== "[") continue;
    const closer = opener === "{" ? "}" : "]";
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < line.length; i++) {
      const ch = line[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === opener) depth++;
      else if (ch === closer) {
        depth--;
        if (depth === 0) {
          try {
            out[key] = JSON.parse(line.slice(start, i + 1));
          } catch {}
          break;
        }
      }
    }
  }
  return out;
}

function deepEqSimple(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqSimple(v, b[i]));
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && deepEqSimple(a[k], b[k]));
}

function extractTsBody(text) {
  const s = String(text || "");
  const fileMatches = [
    ...s.matchAll(/===\s*FILE:\s*src\/[^\s=]+\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*FILE:|$))/gi),
  ];
  if (fileMatches.length > 0) {
    return fileMatches
      .map((m) => {
        const body = m[1].trim();
        const f = body.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```$/);
        return f ? f[1] : body;
      })
      .join("\n\n");
  }
  const blocks = [...s.matchAll(/```(ts|typescript|js|javascript|)\s*\n([\s\S]*?)```/gi)].map((m) => m[2]);
  if (blocks.length > 0) return blocks.sort((a, b) => b.length - a.length)[0];
  return s;
}

export function checkSundogOutput(kind, message, outputText) {
  const text = String(outputText || "").trim();
  const issues = [];

  if (text.length < 8) {
    issues.push("Output was empty (reasoning budget exhausted). Emit the complete final answer immediately with minimal thinking.");
    return { ok: false, issues };
  }

  if (kind === "forge") {
    const obj = extractFirstJson(text);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      issues.push("Output is not a single valid JSON object {tool, arguments, needs_confirmation}.");
      return { ok: false, issues };
    }
    const catalog = parseForgeCatalog(message);
    if (!obj.tool || (catalog.size > 0 && !catalog.has(obj.tool))) {
      issues.push(`tool "${String(obj.tool)}" is missing or not in the provided Forge catalog.`);
      return { ok: false, issues };
    }
    const entry = catalog.get(obj.tool);
    if (entry && entry.destructive !== null && obj.needs_confirmation !== entry.destructive) {
      issues.push(`Tool ${obj.tool} declares destructive=${entry.destructive} in the catalog, so needs_confirmation MUST be ${entry.destructive}.`);
    }
    if (!obj.arguments || typeof obj.arguments !== "object" || Array.isArray(obj.arguments)) {
      issues.push("arguments must be a JSON object.");
    } else {
      if (entry?.schema && !checkInlineSchema(obj.arguments, entry.schema)) {
        issues.push(`arguments does not match tool ${obj.tool}'s inline schema.`);
      }
      const promptVals = parsePromptUseValues(message);
      for (const [k, want] of Object.entries(promptVals)) {
        if (!deepEqSimple(obj.arguments[k], want)) {
          issues.push(`arguments.${k} must exactly equal ${JSON.stringify(want)}.`);
        }
      }
    }
    return { ok: issues.length === 0, issues };
  }

  if (kind === "cf_cli") {
    if (/\bcf\s+(kv|r2|d1|queues|workers|vectorize|pages|dns|zones):[a-z]/i.test(text)) {
      issues.push("Used invalid colon syntax (cf kv:...). Replace with space-separated cf CLI v1 subcommands.");
    }
    if (!/\bcf\s+(kv|r2|d1|queues|workers|vectorize|pages|hyperdrive|dns|zones|whoami|accounts)\b/i.test(text)) {
      issues.push("Missing a concrete space-separated `cf` CLI v1 command.");
    }
    const targets = [...message.matchAll(/cfbench-[a-z0-9-]+/gi)].map((m) => m[0]);
    for (const t of targets) {
      if (!text.includes(t)) issues.push(`Missing exact requested resource name "${t}".`);
    }
    return { ok: issues.length === 0, issues };
  }

  if (kind === "wrangler_config") {
    const obj = extractFirstJson(text);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      issues.push("Could not parse a valid JSONC object for wrangler.jsonc. Return ONLY valid JSONC.");
      return { ok: false, issues };
    }
    if (!obj.name && /name/i.test(message)) issues.push("Missing top-level 'name' field in wrangler.jsonc.");
    if (!obj.compatibility_date && /compatibility_date/i.test(message)) {
      issues.push("Missing top-level 'compatibility_date' field in wrangler.jsonc.");
    }
    issues.push(...checkWranglerIntentKeys(message, obj));
    if (obj.assets && typeof obj.assets === "object") {
      if (obj.assets.directory === "" || obj.assets.not_found_handling === "") {
        issues.push("Remove empty stub `assets` object (empty directory/not_found_handling fails wrangler validation).");
      }
    }
    return { ok: issues.length === 0, issues };
  }

  if (kind === "workers_code") {
    const ts = extractTsBody(text);
    if (/\bprocess\.env\b/.test(ts)) issues.push("Remove Node.js `process.env` — use Cloudflare Workers `env` parameter.");
    if (/\bBuffer\./.test(ts)) issues.push("Remove Node.js `Buffer` — use Web Crypto / `Uint8Array` / `TextEncoder`.");
    if (/if\s*\(\s*!res\.cursor\s*\)/i.test(ts)) issues.push("Fix KV pagination bug: loop while `!res.list_complete`, not `if (!res.cursor)`.");
    if (/\bextends\s+DurableObject\b/.test(ts)) {
      if (/\bthis\.state\b/.test(ts)) issues.push("Inside `DurableObject` subclass, use `this.ctx.storage` (NOT `this.state`).");
      const doBlock = ts.match(/class\s+\w+\s+extends\s+DurableObject\b[\s\S]*?(?=export\s+default|$)/);
      if (doBlock && /async\s+fetch\s*\(\s*\w+\s*:\s*Request\s*,/.test(doBlock[0])) {
        issues.push("`DurableObject.fetch(request: Request): Promise<Response>` takes ONLY 1 argument `request` (use `this.env`, do not add an `env` parameter to `DurableObject.fetch`).");
      }
    }
    if (/\.execute\s*\(/.test(ts) && /\bDB\b|prepare\s*\(/.test(ts)) issues.push("D1PreparedStatement uses `.run()` / `.all()` / `.first()`, NOT `.execute()`.");
    if (/\.lastInsertId\b/.test(ts)) issues.push("D1 insert ID is `result.meta.last_row_id`, NOT `lastInsertId`.");
    if (!/export\s+default\s*\{/i.test(ts) && !/extends\s+(DurableObject|WorkflowEntrypoint)/i.test(ts)) {
      issues.push("Missing ES Module Worker `export default { async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> { ... } }`.");
    }
    if (/async\s+fetch\s*\(\s*[a-zA-Z_$][a-zA-Z0-9_$]*\s*(?:,|\))/.test(ts)) {
      issues.push("Add explicit TypeScript parameter types on `fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response>`.");
    }
    if (/\benv\s*:\s*Env\b/.test(ts) && !/\b(?:interface|type)\s+Env\b/.test(ts)) {
      issues.push("Declare `export interface Env { ... }` with all used bindings.");
    }
    const opens = (ts.match(/\{/g) || []).length;
    const closes = (ts.match(/\}/g) || []).length;
    if (opens > 0 && Math.abs(opens - closes) > 1) {
      issues.push("Code appears truncated (unbalanced `{` and `}`). Emit the complete file.");
    }
    const backticks = (ts.match(/`/g) || []).length;
    if (backticks % 2 === 1) {
      issues.push("Unterminated template literal (odd number of backticks). Emit complete, valid TypeScript.");
    }
    return { ok: issues.length === 0, issues };
  }

  if (kind === "general") {
    issues.push(...checkGeneralCloudflareHallucinations(message, text));
    return { ok: issues.length === 0, issues };
  }

  return { ok: true, issues: [] };
}

export function buildPatchPrompt(kind, issues, prevOutput) {
  return [
    "Sundog 03·CHECK caught concrete issues:",
    ...issues.map((x, i) => `${i + 1}. ${x}`),
    "",
    kind === "forge"
      ? "Return ONLY the corrected raw JSON object {tool, arguments, needs_confirmation} with no extra text."
      : kind === "wrangler_config"
        ? "Return ONLY the complete corrected `wrangler.jsonc` JSONC file."
        : "Return ONLY the complete corrected final code/commands directly.",
    prevOutput ? `\nPrevious output:\n${prevOutput.slice(0, 1500)}` : "",
  ].join("\n");
}
