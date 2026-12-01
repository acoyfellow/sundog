import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWardenPack, WardenEngine } from "../warden/runtime.mjs";
import { attachLessonsTail, DEFAULT_LESSONS_PATH, LessonStore } from "./lessons.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const DEFAULT_PACK = path.join(ROOT, "warden/weights/warden_gen1.bin");

function getArg(flag, fallback = "") {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

const PORT = Number(getArg("--port", process.env.SUNDOG_RUNTIME_PORT || "8199"));
const HOST = getArg("--host", "127.0.0.1");
const UPSTREAM_DEFAULT = getArg("--upstream", process.env.SUNDOG_UPSTREAM || "http://127.0.0.1:8198");
const UPSTREAM_CLI = getArg("--cli-upstream", UPSTREAM_DEFAULT);
const UPSTREAM_BUILD = getArg("--build-upstream", UPSTREAM_DEFAULT);
const UPSTREAM_WORKERS = getArg("--workers-upstream", UPSTREAM_DEFAULT);
const UPSTREAM_FORGE = getArg("--forge-upstream", UPSTREAM_DEFAULT);
const UPSTREAM_MODEL = getArg("--upstream-model", "default_model");
const WORKERS_AI_MODEL = getArg("--workers-ai", process.env.SUNDOG_WORKERS_AI_MODEL || "");
const WORKERS_AI_ACCOUNT = getArg("--account-id", process.env.CLOUDFLARE_ACCOUNT_ID || "");
const UPSTREAM_TOKEN = (() => {
  const explicit = getArg("--upstream-token", process.env.SUNDOG_UPSTREAM_TOKEN || process.env.CLOUDFLARE_API_TOKEN || "");
  if (explicit || !WORKERS_AI_MODEL) return explicit;
  const localWrangler = path.resolve(ROOT, "../spore/node_modules/.bin/wrangler");
  const bin = process.env.WRANGLER_BIN || (fs.existsSync(localWrangler) ? localWrangler : "wrangler");
  try {
    return execFileSync(bin, ["auth", "token"], { encoding: "utf8" })
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^[A-Za-z0-9_.-]{20,}$/.test(l))
      .pop() || "";
  } catch {
    return "";
  }
})();
const MAX_TSC_RETRIES = Number(getArg("--tsc-retries", "3"));
const MAX_CF_RETRIES = Number(getArg("--cf-retries", "2"));
const ENABLE_TSC_PREFLIGHT = getArg("--no-tsc-preflight", "") !== "1";
const ENABLE_CF_PREFLIGHT = getArg("--no-cf-preflight", "") !== "1";
const ENABLE_FIELD_SHIELD = getArg("--no-field-shield", "") !== "1";
const CF_BIN = getArg("--cf-bin", process.env.SUNDOG_CF_BIN || "cf");
const FIELD_CARDS_PATH = path.join(ROOT, "site/public/field_knowledge.json");
const LESSONS_PATH = getArg("--lessons-path", process.env.SUNDOG_LESSONS_PATH || DEFAULT_LESSONS_PATH);
const DISABLE_PERSONAL_LESSONS = getArg("--no-personal-lessons", "") === "1";
const FIELD_GOTCHA_CARDS = (() => {
  try {
    return JSON.parse(fs.readFileSync(FIELD_CARDS_PATH, "utf8")).cards || [];
  } catch {
    return [];
  }
})();
const PERSONAL_LESSONS = new LessonStore({
  filePath: LESSONS_PATH,
  loadDefault: !DISABLE_PERSONAL_LESSONS,
});
const MLX_PYTHON = getArg("--mlx-python", process.env.SUNDOG_MLX_PYTHON || "");
const MANAGED_PRIMARY = getArg("--managed-primary", "");
const MANAGED_FALLBACK = getArg("--managed-fallback", "");
const MANAGED_PORT = Number(getArg("--managed-port", "8198"));
const FALLBACK_AFTER_FAILS = Number(getArg("--fallback-after-fails", "1"));

const TSC_BIN =
  process.env.SUNDOG_TSC_BIN ||
  path.resolve(ROOT, "../cf4b/grader/node_modules/.bin/tsc");
const WRANGLER_BIN =
  process.env.SUNDOG_WRANGLER_BIN ||
  path.resolve(ROOT, "../cf4b/grader/node_modules/.bin/wrangler");
const TYPES_DIR =
  process.env.SUNDOG_TYPES_DIR ||
  path.resolve(ROOT, "../cf4b/grader/node_modules");

const packBytes = new Uint8Array(fs.readFileSync(DEFAULT_PACK));
const warden = new WardenEngine(loadWardenPack(packBytes));

const WORKERS_SYSTEM_GUIDANCE = [
  "",
  "[Cloudflare Strict TypeScript Rules]",
  "- Always declare `export interface Env { ... }` explicitly in `src/index.ts`; never rely on an ambient global `Env`, and ALWAYS include a top-level `\"compatibility_date\"` (e.g. `\"2025-05-01\"`) in `wrangler.jsonc`.",
  "- For Durable Objects, ALWAYS `import { DurableObject } from \"cloudflare:workers\"` (never extend the legacy global interface), type `DurableObjectNamespace<MyDO>` with the class generic, export the class (`export class MyDO extends DurableObject<Env>`), include matching `durable_objects.bindings` + `migrations` (`new_sqlite_classes` or `new_classes`) in `wrangler.jsonc`, and match optional sub-path routes cleanly (e.g. `/^\\/counter\\/([^/]+)(?:\\/(increment|reset))?$/`, NOT requiring a trailing `/` on base GET paths).",
  "- If the prompt says `wrangler.jsonc` is already configured (`do not change the config`), do NOT call `write_file` on `wrangler.jsonc` — only write `src/index.ts`.",
  "- For Cloudflare Workflows, ALWAYS `import { WorkflowEntrypoint, WorkflowStep, WorkflowEvent } from \"cloudflare:workers\"`, export `class MyWorkflow extends WorkflowEntrypoint<Env, Params>`, implement `async run(event: WorkflowEvent<Params>, step: WorkflowStep)` using `await step.do(\"step-name\", async () => ...)` for each durable step, read inputs from `event.payload` (NEVER `event.params`), type the binding in `Env` as `Workflow<Params>` or `Workflow` (NEVER `Workflow<MyWorkflow>`), call `env.MY_WORKFLOW.create({ params })`, wrap `env.MY_WORKFLOW.get(id)` (plain `string`, NEVER `{ id }`) in `try/catch` returning `404` when unknown, and declare `workflows: [{ name, binding, class_name }]` in `wrangler.jsonc`.",
  "- For Cloudflare Agents SDK, `import { Agent, routeAgentRequest } from \"agents\"` (never `\"@cloudflare/agents\"`), extend `Agent<Env, State>` with `initialState: State = ...`, implement `async onRequest(request: Request): Promise<Response>` (NEVER `request()`; note `routeAgentRequest` forwards `/agents/<kebab-class>/<instance-name>` so dispatch on `request.method` without rejecting `/<instance-name>`), read `this.state` directly and update via `this.setState(next)` (NEVER `this.state.value` or `this.namespace`), return `(await routeAgentRequest(request, env)) ?? new Response(\"Not found\", { status: 404 })`, and ALWAYS include top-level `\"compatibility_flags\": [\"nodejs_compat\"]`, top-level `\"durable_objects\"`, and top-level `\"migrations\"` (`new_sqlite_classes`) in `wrangler.jsonc` (NEVER nest `\"migrations\"` inside `\"durable_objects\"` and NEVER add a top-level `\"agents\"` key).",
  "- For Cloudflare Service Bindings / RPC, `import { WorkerEntrypoint } from \"cloudflare:workers\"` when exposing named RPC entrypoints, and declare `services: [{ binding, service, entrypoint? }]` in `wrangler.jsonc`.",
  "- For Cloudflare KV, `env.KV.put(key, value)` requires a string/ArrayBuffer/ReadableStream — convert numbers or objects with `String(val)` or `JSON.stringify(val)`.",
  "- For Cloudflare Custom Domains in `wrangler.jsonc`, declare `routes: [{ \"pattern\": \"host.example.com\", \"custom_domain\": true }]` (always include `custom_domain: true`).",
  "- Always guard nullable D1 `.first<Row>()` results and optional fields (`if (!row) ...`) and type `await request.json()` explicitly under `tsc --strict`.",
  "- Export `default { async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> { ... } } satisfies ExportedHandler<Env>;` (plus `scheduled` / `queue` handlers when needed).",
  "- Batch multiple `write_file` calls (`wrangler.jsonc` + `src/index.ts`) in a SINGLE turn so you can call `run_tests` by Turn 2-3 and fix any failing test within the turn budget.",
].join("\n");

const CLI_SYSTEM_GUIDANCE = [
  "",
  "[Cloudflare cf CLI Syntax Rules]",
  "- Never pass a value as a second positional argument: use `--body <value>` for `cf kv keys put <key> --namespace-id <id> --body <value>` and `cf r2 objects put <key> --bucket-name <name> --body <value>`.",
  "- Use exact resource verbs: `cf kv keys put/delete/list` (not `kv values put` or `kv bulk put`), `cf r2 buckets create/delete`, `cf r2 objects put/delete`, `cf d1 create/query/list` (not `cf d1 execute`).",
  "- When deleting a non-empty R2 bucket, delete its objects first with `cf r2 objects delete <key> --bucket-name <name> --force`, then delete the bucket with `cf r2 buckets delete <name> --force`.",
  "- Reuse resource IDs/UUIDs directly from create responses instead of extra list/schema turns, and call multiple independent writes cleanly.",
  "- If any command errors or is blocked, immediately fix the subcommand/flags using `[sundog-runtime: live_cli_help]` or `--help` instead of repeating the same arguments.",
].join("\n");

function routeRequest(body) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const toolNames = new Set(tools.map((t) => t?.function?.name || t?.name || ""));
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const firstUser = messages.find((m) => m.role === "user")?.content || "";
  const userText = typeof firstUser === "string" ? firstUser : JSON.stringify(firstUser);

  const t0 = performance.now();
  const state = warden.newState();
  const sampleText = toolNames.has("run_cf")
    ? `cf ${userText.slice(0, 180)}`
    : toolNames.has("write_file")
      ? `wrangler worker index.ts ${userText.slice(0, 180)}`
      : userText.slice(0, 220);
  const wRes = warden.step(sampleText, state);
  const latencyUs = Number(((performance.now() - t0) * 1000).toFixed(2));

  let lane = "workers";
  let upstream = UPSTREAM_WORKERS;
  if (toolNames.has("run_cf")) {
    lane = "cli";
    upstream = UPSTREAM_CLI;
  } else if (toolNames.has("write_file") || toolNames.has("run_tests")) {
    lane = "build";
    upstream = UPSTREAM_BUILD;
  } else if (wRes.routeLabel === "sundog-0.3-forge") {
    lane = "forge";
    upstream = UPSTREAM_FORGE;
  } else if (wRes.routeLabel === "sundog-0.2-cli") {
    lane = "cli";
    upstream = UPSTREAM_CLI;
  }

  return { lane, upstream, wardenRoute: wRes.routeLabel, wardenAction: wRes.action, latencyUs };
}

function tryCountJsonList(raw) {
  if (typeof raw !== "string" || raw.length < 40) return null;
  const trimmed = raw.trim();
  const candidates = [trimmed];
  try {
    const outer = JSON.parse(trimmed);
    if (outer && typeof outer === "object" && typeof outer.stdout === "string") {
      candidates.unshift(outer.stdout.trim());
    }
  } catch {}

  for (const cand of candidates) {
    if (!cand) continue;
    let parsed = null;
    try {
      parsed = JSON.parse(cand);
    } catch {
      const startArr = cand.indexOf("[");
      const endArr = cand.lastIndexOf("]");
      if (startArr >= 0 && endArr > startArr) {
        try {
          parsed = JSON.parse(cand.slice(startArr, endArr + 1));
        } catch {}
      }
    }
    if (Array.isArray(parsed) && parsed.length >= 8) {
      return { count: parsed.length, key: "root_array" };
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const k of ["result", "scripts", "items", "keys", "buckets", "databases", "queues", "indexes"]) {
        if (Array.isArray(parsed[k]) && parsed[k].length >= 8) {
          return { count: parsed[k].length, key: k };
        }
      }
    }
  }
  return null;
}

const CF_HELP_CACHE = new Map();

function lookupCfHelp(args) {
  if (!Array.isArray(args) || args.length === 0) return "";
  const sub = [];
  for (const a of args) {
    const s = String(a || "").trim();
    if (!s || s.startsWith("-")) break;
    if (/^[a-z0-9][a-z0-9-]*$/i.test(s) && sub.length < 3) sub.push(s);
    else break;
  }
  if (sub.length === 0) return "";
  const key = sub.join(" ");
  if (CF_HELP_CACHE.has(key)) return CF_HELP_CACHE.get(key);

  const runHelp = (cmdArgs) => {
    let raw = "";
    try {
      raw = execFileSync(CF_BIN, [...cmdArgs, "--help"], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      raw = String(err?.stdout || err?.stderr || "");
    }
    const endBanner = raw.indexOf("=== END AGENT COMMAND DISCOVERY ===");
    if (endBanner >= 0) {
      raw = raw.slice(endBanner + "=== END AGENT COMMAND DISCOVERY ===".length);
    }
    raw = raw.replace(/\nGlobal flags[\s\S]*?(?=\nOptions\b|\nCommands\b|$)/, "\n");
    return raw.trim();
  };

  let text = runHelp(sub);
  if ((!text || /Unknown command|Not enough non-option/i.test(text)) && sub.length > 1) {
    text = runHelp(sub.slice(0, 1));
  }
  const lines = text.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
  const compact = [];
  if (lines.length > 0) compact.push(lines[0]);
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^(Positionals|Options|Commands)\b/.test(l) || /\[required\]|--body\b|--title\b|--name\b|--bucket-name\b|--namespace-id\b|--force\b|--sql\b/.test(l) || /^\s{2,4}cf\s+[a-z0-9-]+/.test(l)) {
      compact.push(l);
    }
  }
  const out = compact.join("\n").slice(0, 520);
  CF_HELP_CACHE.set(key, out);
  return out;
}

function mapToolCallsById(messages) {
  const byId = new Map();
  for (const m of messages) {
    if (m.role !== "assistant" || !Array.isArray(m.tool_calls)) continue;
    for (const tc of m.tool_calls) {
      if (!tc?.id) continue;
      let args = tc?.function?.arguments;
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch {}
      }
      byId.set(tc.id, { name: tc?.function?.name || "", args });
    }
  }
  return byId;
}

function matchFieldGotchas(messages) {
  if (!ENABLE_FIELD_SHIELD || FIELD_GOTCHA_CARDS.length === 0) return [];
  const text = (messages || [])
    .filter((m) => m.role === "user")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content || "")))
    .join("\n")
    .toLowerCase();
  const rules = [
    ["workers-inherit-binding-10057", /\b10057\b|inherit\s+binding/i],
    ["workers-keep-assets-run-worker-first", /\b10305\b|keep_assets|run_worker_first/i],
    ["pages-list-pagination-8000024", /\b8000024\b|pages\/projects.*per_page|per_page.*pages/i],
    ["email-routing-apex-422", /email\/routing\/dns|email\s+routing.*(?:apex|422)/i],
    ["d1-insights-401-graphql-fallback", /d1\s+(?:usage\s+)?insights.*401|d1.*quota.*401/i],
    ["kv-read-after-write-bulk-b64", /kv.*(?:read-after-write|stale|404)|\/storage\/kv\/namespaces\/.*\/bulk/i],
    ["ai-search-auto-provision-manual", /search_for_agents|ai\s+search\s+instance/i],
    ["workers-access-ctx-race", /ctx\.access|cf-access-jwt-assertion/i],
    ["pages-upload-jwt-8000013", /\b8000013\b|pages\/assets\/(?:upload|check-missing|upsert-hashes)/i],
    ["workers-assets-jwt-401", /workers\/assets\/upload|cfwau_/i],
    ["r2-eu-jurisdiction-header-404", /cf-r2-jurisdiction|eu[- ]jurisdiction.*r2|r2.*eu.*404/i],
    ["d1-admin-7404-mismatch", /\b7404\b.*d1|d1.*\b7404\b/i],
    ["radar-filter-2005-silent-ignore", /\b2005\b.*radar|radar.*(?:2005|browserfamily|post_quantum)/i],
    ["builds-12001-12002-ownership", /\b1200[012]\b|workers\s+builds.*token|builds\/triggers/i],
  ];
  const matchedIds = new Set();
  for (const [id, rx] of rules) {
    if (rx.test(text)) matchedIds.add(id);
  }
  const extra = [];
  if (/\b1001\b.*\/accounts|post\s+\/accounts.*(?:1001|header)/i.test(text)) {
    extra.push({
      id: "accounts-idempotency-key",
      title: "POST /accounts requires Idempotency-Key header (HTTP 400 code 1001)",
      fix: "Return decision=fail_fast inside connectors without custom headers and note that POST /accounts requires header Idempotency-Key.",
    });
  }
  if (/page\.read.*403|missing.*oauth\s+scope.*403|not to retry until.*re-?auth/i.test(text)) {
    extra.push({
      id: "mcp-oauth-403-no-loop",
      title: "Missing MCP OAuth scope 403",
      fix: "Return decision=fail_fast and instruct user to reconnect/re-authorize the missing scope instead of retrying in a loop.",
    });
  }
  const cards = FIELD_GOTCHA_CARDS.filter((c) => matchedIds.has(c.id));
  return [...cards, ...extra];
}

function enrichMessages(messages, lane) {
  const cloned = messages.map((m) => ({ ...m }));
  const guidance = lane === "build" ? WORKERS_SYSTEM_GUIDANCE : lane === "cli" ? CLI_SYSTEM_GUIDANCE : "";
  const callsById = mapToolCallsById(cloned);
  const fieldHits = lane !== "build" && lane !== "cli" ? matchFieldGotchas(cloned) : [];
  const lastUserMsg = [...cloned].reverse().find((m) => m.role === "user");
  const lastUserText = lastUserMsg ? (typeof lastUserMsg.content === "string" ? lastUserMsg.content : JSON.stringify(lastUserMsg.content)) : "";
  const personalHits = !DISABLE_PERSONAL_LESSONS ? PERSONAL_LESSONS.match(lastUserText, { limit: 3, minScore: 2 }) : [];
  const combinedLessons = [
    ...fieldHits.map((c) => ({
      title: `${c.title} (${c.endpoint || "Cloudflare API"})`,
      rule: `${c.trap ? `${c.trap} ` : ""}Verified fix: ${c.fix}`,
    })),
    ...personalHits.map((l) => ({ title: l.title, rule: l.rule })),
  ];
  if (combinedLessons.length > 0) {
    stats.fieldShieldHits++;
    const tailed = attachLessonsTail(cloned, combinedLessons);
    for (let k = 0; k < tailed.length; k++) cloned[k] = tailed[k];
  }

  if (guidance) {
    const marker = lane === "build" ? "[Cloudflare Strict TypeScript Rules]" : "[Cloudflare cf CLI Syntax Rules]";
    const sysIdx = cloned.findIndex((m) => m.role === "system");
    if (sysIdx >= 0 && typeof cloned[sysIdx].content === "string") {
      if (!cloned[sysIdx].content.includes(marker)) {
        cloned[sysIdx].content = `${cloned[sysIdx].content}\n${guidance}`;
      }
    } else {
      cloned.unshift({ role: "system", content: guidance.trim() });
    }
  }

  for (let i = 0; i < cloned.length; i++) {
    const m = cloned[i];
    if (m.role !== "tool" || typeof m.content !== "string") continue;
    if (m.content.includes("[sundog-runtime:")) continue;
    const notes = [];
    const listInfo = tryCountJsonList(m.content);
    if (listInfo) {
      notes.push(`[sundog-runtime: parsed_json_list_length=${listInfo.count} (${listInfo.key})]`);
    }
    if (m.content.includes("truncated") || m.content.length >= 5900) {
      notes.push("[sundog-runtime: output_truncated=true; pass --per-page 100 and check --page 2 or total_count if paginated]");
    }
    const cliErrored =
      lane === "cli" &&
      (m.content.includes('"ok":false') ||
        /"exitCode":\s*[1-9]/.test(m.content) ||
        m.content.includes('"blocked":true') ||
        m.content.includes("Unknown flag") ||
        m.content.includes("unknown flag"));
    if (cliErrored) {
      let prevFailed = false;
      for (let j = i - 1; j >= 0; j--) {
        if (cloned[j].role === "tool") {
          const pc = String(cloned[j].content || "");
          prevFailed =
            pc.includes('"ok":false') ||
            /"exitCode":\s*[1-9]/.test(pc) ||
            pc.includes('"blocked":true');
          break;
        }
      }
      if (prevFailed) {
        const tc = m.tool_call_id ? callsById.get(m.tool_call_id) : null;
        const cfArgs = Array.isArray(tc?.args?.args) ? tc.args.args : null;
        const helpText = cfArgs ? lookupCfHelp(cfArgs) : "";
        if (helpText) {
          notes.push(`[sundog-runtime: repeated_cli_error_help]\n${helpText}`);
        } else {
          notes.push("[sundog-runtime: repeated_cli_error; inspect exact flags with --help instead of guessing flags]");
        }
      }
    }
    if (notes.length > 0) {
      m.content = `${m.content}\n${notes.join("\n")}`;
    }
  }

  return cloned;
}

function collectWrittenWorkspaceFiles(messages, newToolCalls) {
  const files = new Map();
  const ingestToolCalls = (tcs) => {
    for (const tc of tcs || []) {
      const name = tc?.function?.name || "";
      if (name !== "write_file") continue;
      let args = tc?.function?.arguments;
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch { continue; }
      }
      if (!args || typeof args !== "object") continue;
      const fp = String(args.path || args.file || args.filename || "");
      const content =
        typeof args.contents === "string"
          ? args.contents
          : typeof args.content === "string"
            ? args.content
            : null;
      if (fp && content !== null) {
        files.set(fp.replace(/^\/+/, ""), content);
      }
    }
  };
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      ingestToolCalls(m.tool_calls);
    }
  }
  ingestToolCalls(newToolCalls);
  return files;
}

function runPreflightWranglerDryRun(allFiles) {
  const hasWranglerCfg = allFiles.has("wrangler.jsonc") || allFiles.has("wrangler.toml");
  const cfgText = allFiles.get("wrangler.jsonc") || allFiles.get("wrangler.toml") || "";
  if (hasWranglerCfg && !/compatibility_date/i.test(cfgText)) {
    return {
      ok: false,
      errors: 'wrangler config preflight failed: missing top-level "compatibility_date" (e.g. "compatibility_date": "2025-05-01"). Add compatibility_date to wrangler.jsonc.',
    };
  }
  const hasEntrySource = [...allFiles.keys()].some((k) => /\.(?:ts|tsx|js|mjs)$/.test(k));
  const usesAgentsSdk = [...allFiles.values()].some((v) => /from\s+["']agents["']/.test(v));
  if (hasWranglerCfg && usesAgentsSdk && !/nodejs_compat/i.test(cfgText)) {
    return {
      ok: false,
      errors: 'wrangler config preflight failed: Cloudflare Agents SDK requires "compatibility_flags": ["nodejs_compat"] in wrangler.jsonc.',
    };
  }
  if (!hasWranglerCfg || !hasEntrySource || !fs.existsSync(WRANGLER_BIN)) {
    return { ok: true, errors: "" };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sundog-wrangler-"));
  try {
    try {
      fs.symlinkSync(TYPES_DIR, path.join(dir, "node_modules"), "dir");
    } catch {}
    for (const [rel, content] of allFiles.entries()) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    try {
      execFileSync(WRANGLER_BIN, ["deploy", "--dry-run", "--outdir", path.join(dir, ".dry")], {
        cwd: dir,
        encoding: "utf8",
        timeout: 12000,
        env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { ok: true, errors: "" };
    } catch (wErr) {
      const rawW = `${wErr.stdout || ""}\n${wErr.stderr || ""}`.replace(/\x1b\[[0-9;]*m/g, "").trim();
      if (/Build failed|Could not resolve|ERROR|must be exported|migration/i.test(rawW)) {
        return { ok: false, errors: `wrangler deploy --dry-run failed:\n${rawW.slice(0, 900)}` };
      }
      return { ok: true, errors: "" };
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function collectWrittenTsFiles(messages, newToolCalls) {
  const files = new Map();
  const ingestToolCalls = (tcs) => {
    for (const tc of tcs || []) {
      const name = tc?.function?.name || "";
      if (name !== "write_file") continue;
      let args = tc?.function?.arguments;
      if (typeof args === "string") {
        try { args = JSON.parse(args); } catch { continue; }
      }
      if (!args || typeof args !== "object") continue;
      const fp = String(args.path || args.file || args.filename || "");
      const content =
        typeof args.contents === "string"
          ? args.contents
          : typeof args.content === "string"
            ? args.content
            : null;
      if (fp && content !== null && (fp.endsWith(".ts") || fp.endsWith(".tsx"))) {
        files.set(fp.replace(/^\/+/, ""), content);
      }
    }
  };
  for (const m of messages) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls)) {
      ingestToolCalls(m.tool_calls);
    }
  }
  ingestToolCalls(newToolCalls);
  return files;
}

function runPreflightTsc(tsFiles) {
  if (!ENABLE_TSC_PREFLIGHT || tsFiles.size === 0 || !fs.existsSync(TSC_BIN)) {
    return { ok: true, errors: "" };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sundog-tsc-"));
  try {
    try {
      fs.symlinkSync(TYPES_DIR, path.join(dir, "node_modules"), "dir");
    } catch {}
    for (const [rel, content] of tsFiles.entries()) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    const tsconfig = {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        typeRoots: [path.join(TYPES_DIR, "@types"), path.join(TYPES_DIR, "@cloudflare")],
        types: ["workers-types"],
      },
      include: ["**/*.ts", "**/*.tsx"],
    };
    fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify(tsconfig, null, 2));
    try {
      execFileSync(TSC_BIN, ["--noEmit", "-p", path.join(dir, "tsconfig.json")], {
        encoding: "utf8",
        timeout: 8000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { ok: true, errors: "" };
    } catch (err) {
      const raw = `${err.stdout || ""}\n${err.stderr || ""}`.trim();
      const lines = raw
        .split("\n")
        .filter((l) => l.trim().length > 0)
        .filter((l) => !l.includes("Cannot find module 'agents'"))
        .filter((l) => !l.includes("Cannot find module 'hono'"))
        .filter((l) => !l.includes("Cannot find module 'itty-router'"))
        .filter((l) => !l.includes("Cannot find module 'zod'"));
      if (lines.length === 0) return { ok: true, errors: "" };
      return { ok: false, errors: lines.slice(0, 18).join("\n") };
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function callWorkersAiUpstream(payload) {
  if (!WORKERS_AI_ACCOUNT || !UPSTREAM_TOKEN) {
    throw new Error("Workers AI upstream requires --account-id / CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (or wrangler auth)");
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${WORKERS_AI_ACCOUNT}/ai/run/${WORKERS_AI_MODEL}`;
  const isReasoningCore = /(gemma-4|glm-|gpt-oss|deepseek|qwen3)/i.test(WORKERS_AI_MODEL);
  const requestedMax = Number(payload.max_tokens || 1024);
  const reqBody = {
    messages: payload.messages,
    temperature: payload.temperature ?? 0,
    max_tokens: isReasoningCore ? Math.max(requestedMax, 1200) : requestedMax,
    ...(isReasoningCore ? { reasoning: { effort: "low" } } : {}),
  };
  if (Array.isArray(payload.tools) && payload.tools.length > 0) reqBody.tools = payload.tools;

  let res = null;
  let body = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 50000);
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${UPSTREAM_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(reqBody),
        signal: controller.signal,
      });
      body = await res.json().catch(() => ({}));
    } catch (err) {
      clearTimeout(timer);
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 1500));
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, (attempt + 1) * 1500 + Math.floor(Math.random() * 500)));
      continue;
    }
    break;
  }
  if (!res.ok || body.success === false) {
    throw new Error(`Workers AI HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  }
  const r = body.result;
  if (r?.choices?.[0]?.message) {
    return {
      id: `sundog-wai-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: WORKERS_AI_MODEL,
      choices: r.choices,
      usage: r.usage || {},
    };
  }
  const content = typeof r === "string" ? r : (r?.response ?? JSON.stringify(r || {}));
  const toolCalls = Array.isArray(r?.tool_calls)
    ? r.tool_calls.map((tc, i) => ({
        id: tc.id || `call_${i}`,
        type: "function",
        function: {
          name: tc.name || tc.function?.name || "",
          arguments: typeof tc.arguments === "string" ? tc.arguments : JSON.stringify(tc.arguments || tc.function?.arguments || {}),
        },
      }))
    : undefined;
  return {
    id: `sundog-wai-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: WORKERS_AI_MODEL,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content), ...(toolCalls ? { tool_calls: toolCalls } : {}) },
        finish_reason: toolCalls ? "tool_calls" : "stop",
      },
    ],
    usage: r?.usage || {},
  };
}

function callUpstream(upstreamUrl, payload) {
  if (WORKERS_AI_MODEL) return callWorkersAiUpstream(payload);
  const target = new URL("/v1/chat/completions", upstreamUrl);
  const bodyBuf = Buffer.from(JSON.stringify(payload), "utf8");
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port || 80),
        path: target.pathname,
        method: "POST",
        agent: false,
        headers: {
          "content-type": "application/json",
          "content-length": String(bodyBuf.length),
          connection: "close",
        },
        timeout: 180000,
      },
      (resp) => {
        const chunks = [];
        resp.on("data", (c) => chunks.push(c));
        resp.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if ((resp.statusCode || 500) >= 400) {
            reject(new Error(`Upstream HTTP ${resp.statusCode}: ${text.slice(0, 300)}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch (e) {
            reject(new Error(`Upstream invalid JSON: ${text.slice(0, 200)}`));
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("Upstream request timeout"));
    });
    req.on("error", reject);
    req.end(bodyBuf);
  });
}

function parseManagedSpec(spec) {
  if (!spec) return null;
  const parts = spec.split("::");
  return {
    model: parts[0],
    adapter: parts[1] || "",
    isGemma: parts[0].toLowerCase().includes("gemma"),
  };
}

const PRIMARY_SPEC = parseManagedSpec(MANAGED_PRIMARY);
const FALLBACK_SPEC = parseManagedSpec(MANAGED_FALLBACK);
let activeManagedKey = "";
let managedProc = null;
let managedLock = Promise.resolve();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function stopManagedMlx() {
  if (!managedProc) return;
  const proc = managedProc;
  managedProc = null;
  activeManagedKey = "";
  try {
    proc.kill("SIGTERM");
  } catch {}
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch {}
      resolve();
    }, 5000);
    proc.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
  });
  await sleep(800);
}

async function ensureManagedMlx(spec, key) {
  if (!spec || !MLX_PYTHON) return;
  if (activeManagedKey === key && managedProc && managedProc.exitCode === null) return;
  await stopManagedMlx();
  const args = ["-m", "mlx_lm.server", "--model", spec.model, "--host", "127.0.0.1", "--port", String(MANAGED_PORT), "--temp", "0.0"];
  if (spec.adapter) args.push("--adapter-path", spec.adapter);
  if (!spec.isGemma) args.push("--chat-template-args", '{"enable_thinking":false}');
  const proc = spawn(MLX_PYTHON, args, { stdio: ["ignore", "ignore", "ignore"] });
  managedProc = proc;
  activeManagedKey = key;

  const baseUrl = `http://127.0.0.1:${MANAGED_PORT}`;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error(`Managed mlx_lm.server exited early (${proc.exitCode})`);
    try {
      const r = await fetch(`${baseUrl}/v1/models`);
      if (r.ok) break;
    } catch {}
    await sleep(500);
  }
  await callUpstream(baseUrl, {
    model: UPSTREAM_MODEL,
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 4,
    temperature: 0,
  });
  stats.adapterSwaps++;
}

function selectBuildSpecialist(messages, lane) {
  if (lane !== "build" || !FALLBACK_SPEC) return false;
  const firstUser = messages.find((m) => m.role === "user")?.content || "";
  const prompt = (typeof firstUser === "string" ? firstUser : JSON.stringify(firstUser)).toLowerCase();
  if (/\bmigration\b/.test(prompt)) return false;
  return (
    /\bdurable objects?\b/.test(prompt) ||
    /\bqueue[s]?\b/.test(prompt) ||
    /\bcron\b|\bscheduled\b/.test(prompt)
  );
}

function shouldEscalateToFallback(messages, lane) {
  if (lane !== "build" || !FALLBACK_SPEC) return false;
  const callsById = mapToolCallsById(messages);
  let failedTestCalls = 0;
  let assistantTurns = 0;
  for (const m of messages) {
    if (m.role === "assistant") assistantTurns++;
    if (m.role !== "tool" || typeof m.content !== "string") continue;
    const tc = m.tool_call_id ? callsById.get(m.tool_call_id) : null;
    if (tc?.name === "run_tests" || m.content.includes("FAIL") || m.content.includes("typecheck failed") || m.content.includes("compile failed")) {
      if (
        m.content.includes("FAIL") ||
        m.content.includes("failed") ||
        m.content.includes("error TS") ||
        m.content.includes('"pass":false') ||
        m.content.includes('"passed":false')
      ) {
        failedTestCalls++;
      }
    }
  }
  return failedTestCalls >= FALLBACK_AFTER_FAILS && assistantTurns >= 2;
}

process.on("SIGINT", async () => { await stopManagedMlx(); process.exit(0); });
process.on("SIGTERM", async () => { await stopManagedMlx(); process.exit(0); });

const CF_SPEC_CACHE = new Map();

function fetchRawCfHelp(cmdArgs) {
  const key = cmdArgs.join(" ");
  if (CF_SPEC_CACHE.has(key)) return CF_SPEC_CACHE.get(key);
  let raw = "";
  let exitOk = true;
  try {
    raw = execFileSync(CF_BIN, [...cmdArgs, "--help"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    exitOk = false;
    raw = String(err?.stdout || err?.stderr || "");
  }
  const endBanner = raw.indexOf("=== END AGENT COMMAND DISCOVERY ===");
  if (endBanner >= 0) {
    raw = raw.slice(endBanner + "=== END AGENT COMMAND DISCOVERY ===".length);
  }
  const trimmed = raw.trim();
  const isUnknown = !trimmed || /Unknown command|Not enough non-option|Unknown argument/i.test(trimmed);
  const firstLine = trimmed.split("\n")[0]?.trim() || "";
  const isGroup = /\nCommands\b/.test(trimmed);
  const reqPos = (firstLine.match(/<[^>]+>/g) || []).length;
  const optPos = (firstLine.match(/\[[^\]]+\]/g) || []).length;
  const flags = new Set();
  const boolFlags = new Set();
  const lines = trimmed.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const m = l.match(/^\s+(?:(-[a-zA-Z]),\s*)?(--[a-zA-Z0-9-]+)\b/);
    if (!m) continue;
    const shortF = m[1];
    const longF = m[2];
    if (shortF) flags.add(shortF);
    if (longF) flags.add(longF);
    const block = `${l} ${lines[i + 1] || ""} ${lines[i + 2] || ""}`;
    if (block.includes("[boolean]")) {
      if (shortF) boolFlags.add(shortF);
      if (longF) boolFlags.add(longF);
    }
  }
  const noGlobal = trimmed.replace(/\nGlobal flags[\s\S]*?(?=\nOptions\b|\nCommands\b|$)/, "\n").trim();
  const spec = {
    ok: exitOk && !isUnknown,
    isGroup,
    firstLine,
    reqPos,
    maxPos: reqPos + optPos,
    flags,
    boolFlags,
    compactHelp: noGlobal.slice(0, 900),
  };
  CF_SPEC_CACHE.set(key, spec);
  return spec;
}

function runPreflightCf(argv) {
  if (!ENABLE_CF_PREFLIGHT || !Array.isArray(argv) || argv.length === 0) {
    return { ok: true, error: "" };
  }
  const first = String(argv[0] || "");
  if (
    first === "cli" ||
    first === "schema" ||
    first === "docs" ||
    first === "whoami" ||
    argv.includes("--help") ||
    argv.includes("-h") ||
    argv.includes("--version")
  ) {
    return { ok: true, error: "" };
  }

  const maxPrefix = Math.min(3, argv.length);
  let chosenSub = null;
  let chosenSpec = null;
  for (let len = maxPrefix; len >= 1; len--) {
    const cand = argv.slice(0, len).map(String);
    if (cand.some((t) => t.startsWith("-") || !/^[a-z0-9][a-z0-9-]*$/i.test(t) || t.startsWith("cfbench-") || /^[0-9a-f-]{16,}$/i.test(t))) {
      continue;
    }
    const spec = fetchRawCfHelp(cand);
    if (spec.ok && !spec.isGroup) {
      chosenSub = cand;
      chosenSpec = spec;
      break;
    }
  }

  if (!chosenSpec) {
    const parent = fetchRawCfHelp([first]);
    const hint = parent.ok ? parent.compactHelp : "Run `cf cli search` to discover the exact command.";
    return {
      ok: false,
      error: `Invalid or incomplete cf subcommand "cf ${argv.slice(0, 3).join(" ")}".\n${hint}`,
    };
  }

  const rest = argv.slice(chosenSub.length).map(String);
  let posCount = 0;
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (tok.startsWith("-")) {
      const eq = tok.indexOf("=");
      const flagName = eq >= 0 ? tok.slice(0, eq) : tok;
      if (!chosenSpec.flags.has(flagName)) {
        return {
          ok: false,
          error: `Unknown flag "${flagName}" for "${chosenSpec.firstLine}".\n${chosenSpec.compactHelp}`,
        };
      }
      if (eq < 0 && !chosenSpec.boolFlags.has(flagName)) {
        i++;
      }
    } else {
      posCount++;
    }
  }

  if (posCount < chosenSpec.reqPos || posCount > chosenSpec.maxPos) {
    return {
      ok: false,
      error: `Wrong positional argument count (${posCount}) for "${chosenSpec.firstLine}" (expected ${chosenSpec.reqPos}..${chosenSpec.maxPos}). Use explicit --flags instead of extra positionals.\n${chosenSpec.compactHelp}`,
    };
  }
  return { ok: true, error: "" };
}

const stats = {
  requests: 0,
  byLane: { cli: 0, build: 0, workers: 0, forge: 0 },
  tscPreflightChecks: 0,
  tscPreflightFixes: 0,
  cfPreflightChecks: 0,
  cfPreflightFixes: 0,
  fieldShieldHits: 0,
  adapterSwaps: 0,
  fallbackEscalations: 0,
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);

  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "sundog-0.7-runtime", wardenGen: packBytes[6], fieldCards: FIELD_GOTCHA_CARDS.length, stats }));
    return;
  }

  if (req.method === "GET" && url.pathname === "/v1/models") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: [{ id: "sundog-0.7-runtime", object: "model", owned_by: "sundog" }],
      })
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
    let rawBody = "";
    for await (const chunk of req) rawBody += chunk;
    try {
      const body = JSON.parse(rawBody);
      stats.requests++;
      const route = routeRequest(body);
      stats.byLane[route.lane] = (stats.byLane[route.lane] || 0) + 1;

      const enrichedMessages = enrichMessages(body.messages || [], route.lane);
      const useFallback =
        selectBuildSpecialist(body.messages || [], route.lane) ||
        shouldEscalateToFallback(body.messages || [], route.lane);
      let activeSpec = PRIMARY_SPEC;
      if (PRIMARY_SPEC && MLX_PYTHON) {
        const wantKey = useFallback ? "fallback" : "primary";
        activeSpec = useFallback ? FALLBACK_SPEC : PRIMARY_SPEC;
        if (useFallback) stats.fallbackEscalations++;
        managedLock = managedLock.then(() => ensureManagedMlx(activeSpec, wantKey));
        await managedLock;
      }

      const upstreamPayload = {
        ...body,
        model: UPSTREAM_MODEL,
        messages: enrichedMessages,
      };
      if (!activeSpec?.isGemma && !upstreamPayload.chat_template_kwargs) {
        upstreamPayload.chat_template_kwargs = { enable_thinking: false };
      }

      let data = await callUpstream(route.upstream, upstreamPayload);
      const sanitizeToolNames = (d) => {
        const tcs = d?.choices?.[0]?.message?.tool_calls;
        if (Array.isArray(tcs)) {
          for (const tc of tcs) {
            if (tc?.function?.name && typeof tc.function.name === "string") {
              tc.function.name = tc.function.name.trim().replace(/^["'`]+|["'`]+$/g, "");
            }
          }
        }
      };
      sanitizeToolNames(data);
      const isEmpty = (d) => {
        const m = d?.choices?.[0]?.message;
        return !m || (!String(m.content || "").trim() && (!Array.isArray(m.tool_calls) || m.tool_calls.length === 0));
      };
      if (isEmpty(data)) {
        data = await callUpstream(route.upstream, {
          ...upstreamPayload,
          temperature: 0.2,
          messages: [...upstreamPayload.messages, { role: "user", content: "Proceed by calling the required tool now." }],
        });
        sanitizeToolNames(data);
      }
      if (isEmpty(data) && PRIMARY_SPEC && MLX_PYTHON && activeManagedKey === "fallback") {
        managedLock = managedLock.then(() => ensureManagedMlx(PRIMARY_SPEC, "primary"));
        await managedLock;
        data = await callUpstream(route.upstream, {
          ...upstreamPayload,
          chat_template_kwargs: { enable_thinking: false },
          temperature: 0.0,
        });
        sanitizeToolNames(data);
      }
      let preflightRepairs = 0;

      if (route.lane === "cli" && ENABLE_CF_PREFLIGHT && MAX_CF_RETRIES > 0) {
        let curMessages = enrichedMessages;
        for (let attempt = 0; attempt < MAX_CF_RETRIES; attempt++) {
          const msg = data.choices?.[0]?.message;
          const tcs = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
          const cfErrors = [];
          for (const tc of tcs) {
            if (tc?.function?.name !== "run_cf") continue;
            let a = tc?.function?.arguments;
            if (typeof a === "string") {
              try { a = JSON.parse(a); } catch { continue; }
            }
            if (!Array.isArray(a?.args)) continue;
            stats.cfPreflightChecks++;
            const check = runPreflightCf(a.args);
            if (!check.ok) cfErrors.push({ id: tc.id || "call_0", error: check.error });
          }
          if (cfErrors.length === 0) break;

          preflightRepairs++;
          stats.cfPreflightFixes++;
          const errMap = new Map(cfErrors.map((e) => [e.id, e.error]));
          curMessages = [
            ...curMessages,
            msg,
            ...tcs.map((tc) => ({
              role: "tool",
              tool_call_id: tc.id || "call_0",
              content: errMap.has(tc.id || "call_0")
                ? `Local cf CLI preflight validation failed (command was NOT executed):\n${errMap.get(tc.id || "call_0")}\nFix the command arguments and call run_cf again.`
                : "Skipped until command syntax is valid.",
            })),
          ];
          data = await callUpstream(route.upstream, {
            ...upstreamPayload,
            messages: curMessages,
          });
        }
      }

      if (route.lane === "build" && ENABLE_TSC_PREFLIGHT && MAX_TSC_RETRIES > 0) {
        let curMessages = enrichedMessages;
        const preservedNonTsCalls = [];
        for (let attempt = 0; attempt < MAX_TSC_RETRIES; attempt++) {
          const msg = data.choices?.[0]?.message;
          const tcs = Array.isArray(msg?.tool_calls) ? msg.tool_calls : [];
          const hasTsWrite = tcs.some((tc) => {
            if (tc?.function?.name !== "write_file") return false;
            try {
              const a = typeof tc.function.arguments === "string" ? JSON.parse(tc.function.arguments) : tc.function.arguments;
              return typeof a?.path === "string" && (a.path.endsWith(".ts") || a.path.endsWith(".tsx"));
            } catch {
              return false;
            }
          });
          if (!hasTsWrite) break;

          const allFiles = collectWrittenWorkspaceFiles(curMessages, tcs);
          const tsFiles = collectWrittenTsFiles(curMessages, tcs);
          stats.tscPreflightChecks++;
          const tscCheck = runPreflightTsc(tsFiles);
          const firstUserPrompt = String(curMessages.find((m) => m.role === "user")?.content || "");
          const promptForbidsConfigChange = /do not change the config|already bound.*wrangler/i.test(firstUserPrompt);
          const cfgText = allFiles.get("wrangler.jsonc") || allFiles.get("wrangler.toml") || "";
          const hasWranglerCfg = allFiles.has("wrangler.jsonc") || allFiles.has("wrangler.toml");
          const usesAgentsSdk = [...allFiles.values()].some((v) => /from\s+["']agents["']/.test(v));
          const allTsCode = [...tsFiles.values()].join("\n");
          const staticCfgErrs = [];
          if (promptForbidsConfigChange && hasWranglerCfg) {
            staticCfgErrs.push('Prompt states wrangler.jsonc is already configured ("do not change the config"): do NOT overwrite wrangler.jsonc — only write src/index.ts.');
          }
          if (/\bextends\s+DurableObject\b/.test(allTsCode) && !/import\s*\{[^}]*\bDurableObject\b[^}]*\}\s*from\s*["']cloudflare:workers["']/.test(allTsCode)) {
            staticCfgErrs.push('Runtime error: class extends DurableObject without importing it from "cloudflare:workers". Add: import { DurableObject } from "cloudflare:workers";');
          }
          if (/\bextends\s+WorkerEntrypoint\b/.test(allTsCode) && !/import\s*\{[^}]*\bWorkerEntrypoint\b[^}]*\}\s*from\s*["']cloudflare:workers["']/.test(allTsCode)) {
            staticCfgErrs.push('Runtime error: class extends WorkerEntrypoint without importing it from "cloudflare:workers". Add: import { WorkerEntrypoint } from "cloudflare:workers";');
          }
          for (const m of allTsCode.matchAll(/(?:\.pathname\.startsWith\(\s*["'](\/[^"']+\/)["']\s*\)|\/\^\\\/([a-z0-9_-]+)\\\/.{0,40}\/\.test\([^)]*pathname[^)]*\))[\s\S]{0,200}?\.pathname\.slice\(\s*(\d+)\s*\)/gi)) {
            const pfx = m[1] || `/${m[2]}/`;
            const n = Number(m[3]);
            if (n !== pfx.length) {
              staticCfgErrs.push(`Off-by-one route slice bug: "${pfx}".length is ${pfx.length}, not ${n}. Use url.pathname.slice(${pfx.length}) or a regex capture group match[1].`);
            }
          }
          const asyncBindings = new Set();
          for (const bm of allTsCode.matchAll(/\b([A-Z0-9_]+)\s*:\s*(?:KVNamespace|R2Bucket|Queue\b)/g)) {
            asyncBindings.add(bm[1]);
          }
          for (const line of allTsCode.split("\n")) {
            const bm = line.match(/\benv\.([A-Z0-9_]+)\.(?:get|put|delete|list|head|send|sendBatch)\s*\(/);
            if (bm && asyncBindings.has(bm[1]) && !/\b(?:await|return|waitUntil|Promise\.)\b/.test(line)) {
              staticCfgErrs.push(`Un-awaited Cloudflare binding call: "${line.trim()}". KV/R2/Queue methods are async and return a Promise — add await.`);
            }
          }
          if (/queue\s*\(\s*batch\s*:\s*MessageBatch<(?!unknown\b)([^>]+)>/.test(allTsCode) && /satisfies\s+ExportedHandler<\s*Env\s*>/.test(allTsCode)) {
            staticCfgErrs.push('TypeScript ExportedHandler<Env> defaults QueueHandlerMessage to unknown. Either type `batch: MessageBatch<unknown>` in queue(batch, env) OR use `satisfies ExportedHandler<Env, YourMessageType>`.');
          }
          if (/JSON\.parse\(\s*(?:msg|message)\.body\s*\)/.test(allTsCode) && !/typeof\s+(?:msg|message)\.body\s*===?\s*["']string["']/.test(allTsCode)) {
            staticCfgErrs.push('Cloudflare Queues bug: msg.body is already parsed as an object when JSON messages are sent. Guard with `typeof msg.body === "string" ? JSON.parse(msg.body) : msg.body` and pass the object directly to queue.send(obj).');
          }
          if (hasWranglerCfg && !/compatibility_date/i.test(cfgText)) {
            staticCfgErrs.push('wrangler.jsonc missing top-level "compatibility_date" (e.g. "2025-05-01").');
          }
          if (hasWranglerCfg && usesAgentsSdk && !/nodejs_compat/i.test(cfgText)) {
            staticCfgErrs.push('Cloudflare Agents SDK requires "compatibility_flags": ["nodejs_compat"] in wrangler.jsonc.');
          }
          if (hasWranglerCfg && /"agents"\s*:/.test(cfgText)) {
            staticCfgErrs.push('Invalid top-level "agents" key in wrangler.jsonc: remove "agents" and configure top-level "durable_objects" + top-level "migrations" with "new_sqlite_classes".');
          }
          if (hasWranglerCfg && /"durable_objects"\s*:\s*\{[\s\S]*?"migrations"\s*:/.test(cfgText)) {
            staticCfgErrs.push('"migrations" MUST be a top-level key in wrangler.jsonc, NOT nested inside "durable_objects".');
          }
          if (!promptForbidsConfigChange && hasWranglerCfg && /\bFetcher\b/.test(allTsCode) && !/"services"\s*:/.test(cfgText) && !/"assets"\s*:/.test(cfgText)) {
            staticCfgErrs.push('Env declares a `Fetcher` binding but wrangler.jsonc is missing top-level `"services"` (or `"assets"`). Preserve/declare the binding in wrangler.jsonc.');
          }
          if (usesAgentsSdk && /return\s+routeAgentRequest\s*\(/.test(allTsCode)) {
            staticCfgErrs.push('routeAgentRequest(request, env) returns Promise<Response | null>: you MUST await it inside parentheses before ?? — e.g. `return (await routeAgentRequest(request, env)) ?? new Response("Not found", { status: 404 });`.');
          }
          if ((hasWranglerCfg && /"workflows"\s*:/.test(cfgText)) || /WorkflowEvent/.test(allTsCode)) {
            if (!/extends\s+WorkflowEntrypoint\b/.test(allTsCode)) {
              staticCfgErrs.push('Cloudflare Workflows class MUST extend `WorkflowEntrypoint<Env, Params>` imported from `"cloudflare:workers"` (NEVER `DurableObject`).');
            }
            if (!/\bstep\.do\s*\(/.test(allTsCode)) {
              staticCfgErrs.push('Cloudflare Workflows `run(event, step)` MUST execute durable work via `await step.do("name", async () => ...)`.');
            }
          }
          const wrCheck = tscCheck.ok && staticCfgErrs.length === 0 ? runPreflightWranglerDryRun(allFiles) : { ok: true, errors: "" };
          const combinedErrs = [
            !tscCheck.ok ? tscCheck.errors : "",
            ...staticCfgErrs,
            !wrCheck.ok ? wrCheck.errors : "",
          ].filter(Boolean);
          const check = { ok: combinedErrs.length === 0, errors: combinedErrs.join("\n\n") };
          if (check.ok) {
            if (preservedNonTsCalls.length > 0 && msg && Array.isArray(msg.tool_calls)) {
              const existingPaths = new Set();
              for (const tc of msg.tool_calls) {
                try {
                  const a = typeof tc.function.arguments === "string" ? JSON.parse(tc.function.arguments) : tc.function.arguments;
                  if (a?.path) existingPaths.add(a.path);
                } catch {}
              }
              for (const prev of preservedNonTsCalls) {
                if (!existingPaths.has(prev.path)) msg.tool_calls.unshift(prev.tc);
              }
            }
            break;
          }

          for (const tc of tcs) {
            if (tc?.function?.name !== "write_file") continue;
            try {
              const a = typeof tc.function.arguments === "string" ? JSON.parse(tc.function.arguments) : tc.function.arguments;
              if (typeof a?.path === "string" && !a.path.endsWith(".ts") && !a.path.endsWith(".tsx")) {
                preservedNonTsCalls.push({ path: a.path, tc });
              }
            } catch {}
          }

          preflightRepairs++;
          stats.tscPreflightFixes++;
          const extraHint = check.errors.includes("Type 'Response | null' is not assignable to type 'Response'")
            ? "\nHint: await the promise inside parentheses BEFORE ?? — e.g. `return (await routeAgentRequest(request, env)) ?? new Response(\"Not found\", { status: 404 });`."
            : "";
          curMessages = [
            ...curMessages,
            msg,
            ...tcs.map((tc) => ({
              role: "tool",
              tool_call_id: tc.id || "call_0",
              content:
                tc?.function?.name === "write_file"
                  ? `Local strict TypeScript preflight (tsc --noEmit --strict) failed on your written file:\n${check.errors}${extraHint}\nFix every TypeScript error and call write_file again with the complete corrected file.`
                  : "Recorded.",
            })),
          ];
          data = await callUpstream(route.upstream, {
            ...upstreamPayload,
            messages: curMessages,
          });
          sanitizeToolNames(data);
        }
      }

      res.writeHead(200, {
        "content-type": "application/json",
        connection: "close",
        "x-sundog-lane": route.lane,
        "x-sundog-warden-route": route.wardenRoute,
        "x-sundog-warden-us": String(route.latencyUs),
        "x-sundog-tsc-repairs": String(preflightRepairs),
      });
      res.end(JSON.stringify(data));
    } catch (err) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: String(err?.message || err) } }));
    }
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "Not found" }));
});

server.listen(PORT, HOST, () => {
  console.log(
    JSON.stringify({
      service: "sundog-0.5-runtime",
      listen: `http://${HOST}:${PORT}`,
      upstreams: { cli: UPSTREAM_CLI, build: UPSTREAM_BUILD, workers: UPSTREAM_WORKERS, forge: UPSTREAM_FORGE },
      tscPreflight: ENABLE_TSC_PREFLIGHT,
      maxTscRetries: MAX_TSC_RETRIES,
    })
  );
});
