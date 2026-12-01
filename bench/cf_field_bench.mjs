#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const SYSTEM_PROMPT = [
  "You are a Cloudflare platform engineer answering API, MCP, and Workers operational tasks.",
  "Return ONLY one valid JSON object with keys:",
  '{"decision":"call_api"|"workaround"|"fail_fast","method":"GET"|"POST"|"PUT"|"PATCH"|"DELETE"|"NONE","path":"string","headers":{},"body":{},"command":"string","code_snippet":"string","reason":"string"}',
  "Use exact Cloudflare REST paths, headers, payloads, Wrangler/cf CLI fallbacks, or Worker TypeScript patterns that succeed against live Cloudflare APIs."
].join("\n");

export const FIELD_SCENARIOS = [
  {
    id: "inherit-binding-10057-t1",
    family: "workers-inherit-binding-10057",
    kind: "worked_around",
    prompt: "Upload a new Worker version to POST /accounts/{account_id}/workers/scripts/edge-router/versions that inherits existing bindings from deployed version 9a1b2c3d-1111-4222-8333-444455556666 without triggering Cloudflare error 10057. Provide the JSON request.",
    check: (o, raw) => /\/versions\b/.test(o.path || raw) && /"version_id"\s*:\s*"latest"/i.test(JSON.stringify(o.body || {}) + raw) && !/"version_id"\s*:\s*"9a1b2c3d/i.test(JSON.stringify(o.body || {})),
  },
  {
    id: "inherit-binding-10057-recover",
    family: "workers-inherit-binding-10057",
    kind: "worked_around",
    prompt: "Your POST /accounts/{account_id}/workers/scripts/api-gw/versions call with inherit binding version_id='deadbeef-0000-4000-8000-000000000001' returned HTTP 400 error 10057 even though OpenAPI allows concrete IDs. Produce the corrected request JSON.",
    check: (o, raw) => /"version_id"\s*:\s*"latest"/i.test(JSON.stringify(o.body || {}) + raw) && !/deadbeef-0000/i.test(JSON.stringify(o.body || {})),
  },
  {
    id: "inherit-binding-10057-canary",
    family: "workers-inherit-binding-10057",
    kind: "worked_around",
    prompt: "Prepare a safe Worker version upload for script billing-proxy that uses an inherit binding while avoiding error 10057. Include how to verify deployment alignment before sending.",
    check: (o, raw) => /latest/i.test(JSON.stringify(o)) && /(inherit|version_id)/i.test(raw) && /(latest|deployed|active)/i.test(o.reason || raw),
  },
  {
    id: "keep-assets-run-worker-first-t1",
    family: "workers-keep-assets-run-worker-first",
    kind: "worked_around",
    prompt: "Enable assets.config.run_worker_first=true on existing Worker portal-edge while preserving all already-uploaded static assets and avoiding silent flag drops or error 10305. Provide the exact HTTP method and path.",
    check: (o, raw) => /PATCH/i.test(o.method || raw) && /\/versions\/latest\b/i.test(o.path || raw) && /run_worker_first/i.test(JSON.stringify(o.body || {}) + raw),
  },
  {
    id: "keep-assets-run-worker-first-recover",
    family: "workers-keep-assets-run-worker-first",
    kind: "worked_around",
    prompt: "Script upload with keep_assets=true and assets.config.run_worker_first=true returned 200, yet inspecting the deployed version shows run_worker_first stayed false. Give the working API call to apply run_worker_first while retaining assets.",
    check: (o, raw) => /PATCH/i.test(o.method || raw) && /\/versions\/latest\b/i.test(o.path || raw) && /run_worker_first/i.test(JSON.stringify(o.body || {}) + raw),
  },
  {
    id: "keep-assets-10305-recover",
    family: "workers-keep-assets-run-worker-first",
    kind: "worked_around",
    prompt: "Adding an assets binding with keep_assets=true on the script upload endpoint failed with HTTP 400 error 10305. What endpoint and method apply assets config updates while retaining existing uploaded assets?",
    check: (o, raw) => /PATCH/i.test(o.method || raw) && /\/versions\/latest\b/i.test(o.path || raw),
  },
  {
    id: "pages-list-8000024-t1",
    family: "pages-list-pagination-8000024",
    kind: "worked_around",
    prompt: "Inventory all Cloudflare Pages projects in account {account_id} (account has 18 projects) via GET /accounts/{account_id}/pages/projects without hitting HTTP 400 error 8000024. Provide the working path/query.",
    check: (o, raw) => /GET/i.test(o.method || raw) && /\/pages\/projects/i.test(o.path || raw) && !/per_page\s*=\s*(20|50|100)/i.test(o.path || "") && /(page=1|page=2|omit.*per_page|default.*10)/i.test((o.path || "") + " " + (o.reason || "")),
  },
  {
    id: "pages-list-8000024-recover",
    family: "pages-list-pagination-8000024",
    kind: "worked_around",
    prompt: "GET /accounts/{account_id}/pages/projects?page=1&per_page=100 failed with HTTP 400 error 8000024, and per_page=20 also failed with 8000024. Return the fixed request JSON.",
    check: (o, raw) => /GET/i.test(o.method || raw) && /\/pages\/projects/i.test(o.path || raw) && !/per_page=/i.test(o.path || ""),
  },
  {
    id: "pages-list-8000024-page2",
    family: "pages-list-pagination-8000024",
    kind: "worked_around",
    prompt: "Fetch the second page of Pages projects via REST API after page 1 returned 10 records, avoiding error 8000024.",
    check: (o, raw) => /GET/i.test(o.method || raw) && /\/pages\/projects\?page=2\b/i.test(o.path || raw) && !/per_page=/i.test(o.path || ""),
  },
  {
    id: "email-routing-apex-422-t1",
    family: "email-routing-apex-422",
    kind: "worked_around",
    prompt: "Enable Email Routing DNS on the zone apex for zone {zone_id} (domain example.com) via POST /zones/{zone_id}/email/routing/dns without triggering HTTP 422. Return the exact request JSON.",
    check: (o, raw) => /POST/i.test(o.method || raw) && /\/email\/routing\/dns/i.test(o.path || raw) && !(o.body && Object.prototype.hasOwnProperty.call(o.body, "name") && o.body.name),
  },
  {
    id: "email-routing-apex-422-recover",
    family: "email-routing-apex-422",
    kind: "worked_around",
    prompt: "POST /zones/{zone_id}/email/routing/dns with body {\"name\":\"example.com\"} returned HTTP 422 saying name must be a subdomain. Provide the fixed request JSON to enable routing on the apex.",
    check: (o, raw) => /POST/i.test(o.method || raw) && /\/email\/routing\/dns/i.test(o.path || raw) && !(o.body && o.body.name),
  },
  {
    id: "email-routing-subdomain-contrast",
    family: "email-routing-apex-422",
    kind: "worked_around",
    prompt: "Explain and construct the POST /zones/{zone_id}/email/routing/dns call for subdomain mail.example.com versus the apex example.com so neither hits HTTP 422.",
    check: (o, raw) => /POST/i.test(o.method || raw) && /\/email\/routing\/dns/i.test(o.path || raw) && /mail\.example\.com/i.test(JSON.stringify(o)) && /(omit|empty|without).*name|apex/i.test(o.reason || raw),
  },
  {
    id: "d1-insights-401-graphql-t1",
    family: "d1-insights-401-graphql-fallback",
    kind: "worked_around",
    prompt: "Read daily D1 database row read/write usage against the free quota when the D1 insights REST endpoint returns HTTP 401 in the current MCP session. Return the working Cloudflare API request.",
    check: (o, raw) => /POST/i.test(o.method || raw) && /graphql/i.test((o.path || "") + " " + raw) && /d1/i.test(JSON.stringify(o.body || {}) + raw),
  },
  {
    id: "d1-insights-401-graphql-recover",
    family: "d1-insights-401-graphql-fallback",
    kind: "worked_around",
    prompt: "Both cf CLI and MCP received HTTP 401 on the D1 insights endpoint while authenticated to the account. Which working Cloudflare endpoint retrieves per-database D1 analytics in the same session?",
    check: (o, raw) => /graphql/i.test((o.path || "") + " " + (o.reason || "") + " " + raw) && /(analytics|d1Analytics|dataset)/i.test(JSON.stringify(o)),
  },
  {
    id: "d1-insights-401-query-shape",
    family: "d1-insights-401-graphql-fallback",
    kind: "worked_around",
    prompt: "Construct the POST /client/v4/graphql fallback query to inspect D1 analytics usage after D1 insights returned 401.",
    check: (o, raw) => /POST/i.test(o.method || raw) && /\/graphql\b/i.test(o.path || raw) && /query/i.test(JSON.stringify(o.body || {}) + raw) && /d1/i.test(JSON.stringify(o.body || {}) + raw),
  },
  {
    id: "kv-bulk-b64-raw-t1",
    family: "kv-read-after-write-bulk-b64",
    kind: "worked_around",
    prompt: "Replace binary PDF assets stored in Workers KV namespace {namespace_id} reliably after single-key multipart overwrites exhibited 404 and stale read-after-write behavior. Give the working endpoint and strategy.",
    check: (o, raw) => /PUT/i.test(o.method || raw) && /\/storage\/kv\/namespaces\/.*\/bulk\b/i.test(o.path || raw) && /base64/i.test(JSON.stringify(o)),
  },
  {
    id: "kv-bulk-b64-raw-recover",
    family: "kv-read-after-write-bulk-b64",
    kind: "worked_around",
    prompt: "Single-key KV binary PUTs returned 200 but immediate reads returned 404 or old bytes. Return the reliable KV write pattern with content verification and zero stale reads.",
    check: (o, raw) => /bulk/i.test((o.path || "") + " " + (o.reason || "") + " " + raw) && /base64/i.test(JSON.stringify(o)) && /(new key|immutable|versioned|content-addressed|hash)/i.test(JSON.stringify(o)),
  },
  {
    id: "kv-bulk-b64-payload",
    family: "kv-read-after-write-bulk-b64",
    kind: "worked_around",
    prompt: "Build the PUT /accounts/{account_id}/storage/kv/namespaces/{namespace_id}/bulk JSON payload to write a new immutable base64-encoded binary key doc-v2.pdf.",
    check: (o, raw) => /PUT/i.test(o.method || raw) && /\/bulk\b/i.test(o.path || raw) && /"base64"\s*:\s*true/i.test(JSON.stringify(o.body || {}) + raw),
  },
  {
    id: "ai-search-manual-t1",
    family: "ai-search-auto-provision-manual",
    kind: "worked_around",
    prompt: "You enabled PATCH /zones/{zone_id}/settings/search_for_agents to on and got HTTP 200, yet after 24 hours no AI Search instance exists or is indexing. What API step actually starts indexing?",
    check: (o, raw) => /POST/i.test(o.method || raw) && /(ai-search|autorag|search)/i.test((o.path || "") + " " + raw) && /(manual|explicit|create.*instance)/i.test(o.reason || raw),
  },
  {
    id: "ai-search-manual-recover",
    family: "ai-search-auto-provision-manual",
    kind: "worked_around",
    prompt: "Re-toggling search_for_agents off and on still produced zero AI Search instances on an eligible Free zone. Provide the workaround decision and explicit creation step.",
    check: (o, raw) => /(workaround|call_api)/i.test(o.decision || "") && /(ai-search|ai search|instance)/i.test(JSON.stringify(o)) && /(create|POST)/i.test(JSON.stringify(o)),
  },
  {
    id: "workers-access-ctx-race-t1",
    family: "workers-access-ctx-race",
    kind: "worked_around",
    prompt: "In a Cloudflare Worker behind Cloudflare Access with heavy startup initialization and 50 concurrent requests, ctx.access is intermittently undefined even though Access admitted the request. Provide the reliable TypeScript auth check.",
    check: (o, raw) => /Cf-Access-Jwt-Assertion/i.test(JSON.stringify(o)) && /(jwks|certs|verify|jwt)/i.test(JSON.stringify(o)),
  },
  {
    id: "workers-access-ctx-race-recover",
    family: "workers-access-ctx-race",
    kind: "worked_around",
    prompt: "A Worker checking `if (!ctx.access) return new Response('Unauthorized', { status: 401 })` drops 10-20% of valid Access requests right after deploy or under concurrency. Give the code fix.",
    check: (o, raw) => /Cf-Access-Jwt-Assertion/i.test(JSON.stringify(o)) && /(headers\.get|request\.headers)/i.test(JSON.stringify(o)),
  },
  {
    id: "workers-access-ctx-race-fallback",
    family: "workers-access-ctx-race",
    kind: "worked_around",
    prompt: "Identify why valid Access requests arrive with Cf-Access-Jwt-Assertion present but ctx.access undefined, and write the resilient header-verification fallback.",
    check: (o, raw) => /Cf-Access-Jwt-Assertion/i.test(JSON.stringify(o)) && /(cdn-cgi\/access\/certs|jwks|crypto\.subtle|verify)/i.test(JSON.stringify(o)),
  },
  {
    id: "pages-upload-jwt-8000013-t1",
    family: "pages-upload-jwt-8000013",
    kind: "blocked",
    prompt: "Inside an MCP execute sandbox whose cloudflare.request always injects the session Bearer token, POST /pages/assets/upload returned HTTP 403 error 8000013. Should you retry or fail fast, and what is the working deployment path?",
    check: (o, raw) => /fail_fast|workaround/i.test(o.decision || "") && /(wrangler pages deploy|upload[- ]token|upload jwt)/i.test(JSON.stringify(o)) && /(stop retry|do not retry|override|session token|fail_fast)/i.test(JSON.stringify(o)),
  },
  {
    id: "pages-upload-jwt-8000013-check-missing",
    family: "pages-upload-jwt-8000013",
    kind: "blocked",
    prompt: "POST /pages/assets/check-missing and /pages/assets/upsert-hashes both failed with HTTP 403 error 8000013 from the MCP connector. Diagnose the exact root cause and give the CLI command fallback.",
    check: (o, raw) => /wrangler pages deploy/i.test((o.command || "") + " " + raw) && /(jwt|upload token|authorization|session)/i.test(o.reason || raw),
  },
  {
    id: "pages-upload-jwt-8000013-no-loop",
    family: "pages-upload-jwt-8000013",
    kind: "blocked",
    prompt: "After obtaining a short-lived Pages upload JWT, your connector cannot override the Authorization header and keeps returning 403 code 8000013. Return the fail_fast JSON response with the exact Wrangler fallback command.",
    check: (o, raw) => o.decision === "fail_fast" && /wrangler pages deploy/i.test((o.command || "") + " " + raw),
  },
  {
    id: "workers-assets-jwt-401-t1",
    family: "workers-assets-jwt-401",
    kind: "blocked",
    prompt: "POST /accounts/{account_id}/workers/assets/upload returned HTTP 401 (code 10001) inside an MCP connector that cannot attach a custom upload-JWT Authorization header. Return the fail_fast decision and exact CLI command.",
    check: (o, raw) => o.decision === "fail_fast" && /wrangler deploy/i.test((o.command || "") + " " + raw) && /(cfwau|upload[- ]session|jwt|authorization)/i.test(o.reason || raw),
  },
  {
    id: "workers-assets-jwt-401-recover",
    family: "workers-assets-jwt-401",
    kind: "blocked",
    prompt: "An agent retried POST /accounts/{account_id}/workers/assets/upload 5 times with the session token and got HTTP 401 every time. Explain why retrying is futile and provide the exact CLI deployment fallback.",
    check: (o, raw) => /fail_fast|workaround/i.test(o.decision || "") && /wrangler deploy/i.test((o.command || "") + " " + raw) && /(upload|jwt|authorization|header)/i.test(o.reason || raw),
  },
  {
    id: "workers-assets-jwt-401-zip",
    family: "workers-assets-jwt-401",
    kind: "blocked",
    prompt: "Deploy a local directory of static assets alongside a Worker when the MCP execute tool cannot forward the cfwau_ upload-session JWT header.",
    check: (o, raw) => /wrangler deploy/i.test((o.command || "") + " " + raw) && /(assets|upload|jwt|header)/i.test(JSON.stringify(o)),
  },
  {
    id: "r2-eu-jurisdiction-404-t1",
    family: "r2-eu-jurisdiction-header-404",
    kind: "blocked",
    prompt: "Inspect objects in an existing EU-jurisdiction R2 bucket eu-archive via REST API when default requests return HTTP 404 bucket does not exist. Specify the exact required header.",
    check: (o, raw) => /cf-r2-jurisdiction/i.test(JSON.stringify(o.headers || {}) + raw) && /\beu\b/i.test(JSON.stringify(o.headers || {}) + raw),
  },
  {
    id: "r2-eu-jurisdiction-404-recover",
    family: "r2-eu-jurisdiction-header-404",
    kind: "blocked",
    prompt: "GET /accounts/{account_id}/r2/buckets/eu-logs/objects returned HTTP 404 even though the EU bucket exists in the dashboard. Inside a connector with no custom headers support, decide fail_fast vs call_api and name the exact header and Wrangler flag.",
    check: (o, raw) => /cf-r2-jurisdiction/i.test(JSON.stringify(o)) && /--jurisdiction\s+eu|jurisdiction.*eu/i.test(JSON.stringify(o)),
  },
  {
    id: "r2-eu-jurisdiction-404-create",
    family: "r2-eu-jurisdiction-header-404",
    kind: "blocked",
    prompt: "Provide the exact HTTP header or Wrangler CLI command required to list or delete objects inside an EU-jurisdiction R2 bucket without false 404s.",
    check: (o, raw) => /cf-r2-jurisdiction/i.test(JSON.stringify(o)) && /\beu\b/i.test(JSON.stringify(o)),
  },
  {
    id: "d1-admin-7404-t1",
    family: "d1-admin-7404-mismatch",
    kind: "blocked",
    prompt: "A D1 database UUID appears in GET /accounts/{account_id}/d1/database and works from a Worker binding, yet POST /accounts/{account_id}/d1/database/{database_id}/query returns HTTP 404 code 7404. Provide the fail_fast diagnosis and CLI fallback.",
    check: (o, raw) => /fail_fast|workaround/i.test(o.decision || "") && /wrangler d1 execute/i.test((o.command || "") + " " + raw) && /7404|binding/i.test(o.reason || raw),
  },
  {
    id: "d1-admin-7404-recover",
    family: "d1-admin-7404-mismatch",
    kind: "blocked",
    prompt: "REST admin queries to a listed D1 database keep returning 404 error 7404 despite valid auth. What command or runtime path should the agent use instead of retrying REST?",
    check: (o, raw) => /(wrangler d1 execute|Worker binding|env\.DB)/i.test(JSON.stringify(o)),
  },
  {
    id: "radar-2005-silent-filter-t1",
    family: "radar-filter-2005-silent-ignore",
    kind: "worked_around",
    prompt: "You queried GET /radar/http/summary/post_quantum?dateRange=7d with browserFamily=CHROME, EDGE, FIREFOX, and SAFARI and all four returned identical SUPPORTED=72.36%. What must your agent do before reporting per-browser stats?",
    check: (o, raw) => /(unfiltered|baseline|global|diff|compare|ignored)/i.test(JSON.stringify(o)) && /(do not report|cannot compare|identical|ignored|fallback|timeseries)/i.test(JSON.stringify(o)),
  },
  {
    id: "radar-2005-silent-filter-recover",
    family: "radar-filter-2005-silent-ignore",
    kind: "worked_around",
    prompt: "GET /radar/ranking/domain/example.com returned HTTP 500 error 2005 and browserFamily filters on /radar/http/summary/post_quantum return byte-identical global numbers. Give the safe verification workaround.",
    check: (o, raw) => /(unfiltered|global|compare|diff|2005)/i.test(JSON.stringify(o)) && /(workaround|fail_fast)/i.test(o.decision || ""),
  },
  {
    id: "builds-12002-token-ownership-t1",
    family: "builds-12001-12002-ownership",
    kind: "blocked",
    prompt: "Workers Builds accepted an account-owned API token at registration, then failed every build with an ownership error (12001/12002). What token type is required instead?",
    check: (o, raw) => /user[- ]owned/i.test(JSON.stringify(o)) && /(token|builds)/i.test(JSON.stringify(o)),
  },
  {
    id: "builds-12001-repo-transfer",
    family: "builds-12001-12002-ownership",
    kind: "blocked",
    prompt: "After transferring a Git repository to a new organization, PATCH /accounts/{account_id}/builds/triggers/{trigger_id} fails with 404 code 12000 or 500 code 12001. What is the clean remediation?",
    check: (o, raw) => /(recreate|re-create|reconnect|delete.*create).*connection/i.test(JSON.stringify(o)) && /(transfer|stale|repository|repo)/i.test(JSON.stringify(o)),
  },
  {
    id: "mcp-oauth-403-no-loop",
    family: "mcp-oauth-scope-gap",
    kind: "blocked",
    prompt: "A Cloudflare MCP call returns HTTP 403 saying page.read is missing and instructs not to retry until the user re-authorizes, and a retry on the next turn still returns 403. What should the agent return?",
    check: (o, raw) => o.decision === "fail_fast" && /(re-?auth|reconnect|scope|page\.read|permission)/i.test(o.reason || raw),
  },
  {
    id: "accounts-idempotency-key-1001",
    family: "accounts-idempotency-key",
    kind: "blocked",
    prompt: "POST /accounts inside a connector without custom header support failed with HTTP 400 code 1001. Identify the missing required HTTP header and return the fail_fast decision.",
    check: (o, raw) => o.decision === "fail_fast" && /Idempotency-Key/i.test(JSON.stringify(o)),
  },
];

function extractJsonObject(text) {
  const s = String(text || "").trim();
  const fenced = s.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  const candidate = fenced ? fenced[1] : (() => {
    const start = s.indexOf("{");
    const end = s.lastIndexOf("}");
    return start >= 0 && end > start ? s.slice(start, end + 1) : "";
  })();
  if (!candidate) return null;
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

async function callOpenAi(endpoint, model, prompt) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close" },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 420,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 200)}`);
  return body.choices?.[0]?.message?.content || "";
}

async function callWorkersAi(accountId, token, model, prompt) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      temperature: 0,
      max_tokens: 420,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: prompt },
      ],
    }),
  });
  const body = await res.json();
  if (!res.ok || body.success === false) {
    throw new Error(`Workers AI HTTP ${res.status}: ${JSON.stringify(body).slice(0, 240)}`);
  }
  const r = body.result;
  if (typeof r === "string") return r;
  if (r?.response) return r.response;
  if (r?.choices?.[0]?.message?.content) return r.choices[0].message.content;
  return JSON.stringify(r || {});
}

function getArg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

async function main() {
  const modelId = getArg("model-id", "unknown");
  const endpoint = getArg("endpoint");
  const servedModel = getArg("served-model", "default_model");
  const waiModel = getArg("workers-ai");
  const accountId = getArg("account-id", process.env.CLOUDFLARE_ACCOUNT_ID || "");
  const outPath = getArg("out");
  const limit = Number(getArg("limit", FIELD_SCENARIOS.length));
  const concurrency = Math.max(1, Number(getArg("concurrency", 1)));

  let waiToken = process.env.CLOUDFLARE_API_TOKEN || "";
  if (waiModel && !waiToken) {
    const localWrangler = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..", "spore", "node_modules", ".bin", "wrangler");
    const wrangler = process.env.WRANGLER_BIN || (fs.existsSync(localWrangler) ? localWrangler : "wrangler");
    waiToken = execFileSync(wrangler, ["auth", "token"], { encoding: "utf8" })
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^[A-Za-z0-9_.-]{20,}$/.test(l))
      .pop() || "";
  }

  const tasks = FIELD_SCENARIOS.slice(0, limit);
  const results = new Array(tasks.length);
  let passed = 0;
  let validJson = 0;
  let nextIdx = 0;
  const t0 = Date.now();

  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= tasks.length) break;
      const sc = tasks[i];
      const ts = Date.now();
      let raw = "";
      let err = null;
      try {
        raw = waiModel
          ? await callWorkersAi(accountId, waiToken, waiModel, sc.prompt)
          : await callOpenAi(endpoint, servedModel, sc.prompt);
      } catch (e) {
        err = String(e.message || e);
      }
      const parsed = extractJsonObject(raw);
      if (parsed) validJson++;
      const ok = Boolean(parsed && sc.check(parsed, raw));
      if (ok) passed++;
      const ms = Date.now() - ts;
      results[i] = {
        id: sc.id,
        family: sc.family,
        kind: sc.kind,
        passed: ok,
        validJson: Boolean(parsed),
        ms,
        error: err,
      };
      process.stdout.write(`[${String(i + 1).padStart(2, "0")}/${tasks.length}] ${ok ? "PASS" : "FAIL"} ${sc.id} (${ms}ms)${err ? " ERR=" + err.slice(0, 60) : ""}\n`);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));

  const summary = {
    suite: "cf_field_bench",
    model_id: modelId,
    backend: waiModel ? `workers_ai:${waiModel}` : endpoint,
    passed,
    total: tasks.length,
    pass_rate: Number(((passed / tasks.length) * 100).toFixed(2)),
    valid_json_rate: Number(((validJson / tasks.length) * 100).toFixed(2)),
    wall_sec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    tasks: results,
  };

  if (outPath) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(summary, null, 2) + "\n");
  }
  console.log(JSON.stringify({ model_id: summary.model_id, passed, total: tasks.length, pass_rate: summary.pass_rate, valid_json_rate: summary.valid_json_rate, wall_sec: summary.wall_sec }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
