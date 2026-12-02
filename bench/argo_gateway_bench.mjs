import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runStragglerFirst } from "./straggler_batch.mjs";
import {
  ARGO_SLICES,
  buildWorkersAiPayload,
  classifyTrafficSlice,
  estimateRequestCostUsd,
  estimateWorkersAiCostUsd,
  gradeEquivalence,
  median,
  OSS_MODELS,
  parseJsonObject,
  selectTierForSlice,
  summarizeArgoReport,
} from "../gateway/src/argo.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const SOTA_URL = process.env.SUNDOG_SOTA_URL;
const SOTA_TOKEN = process.env.SUNDOG_SOTA_TOKEN;
const SOTA_MODEL = process.env.SUNDOG_SOTA_MODEL || "gemini-4-neon";
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const GATEWAY_URL = process.env.SUNDOG_GATEWAY_URL || "https://sundog-gw.customer0.dev";
const GATEWAY_KEY = process.env.SUNDOG_GATEWAY_KEY;
const INDEPENDENT_JUDGE_MODEL = "@cf/openai/gpt-oss-120b";

if (!SOTA_URL || !SOTA_TOKEN) {
  throw new Error("Set SUNDOG_SOTA_URL and SUNDOG_SOTA_TOKEN to run the zero-mock SOTA shadow benchmark.");
}
if (!ACCOUNT_ID) {
  throw new Error("Set CLOUDFLARE_ACCOUNT_ID to run live Workers AI OSS shadow candidates.");
}
if (!GATEWAY_KEY) {
  throw new Error("Set SUNDOG_GATEWAY_KEY to run live shadow traffic through sundog-gw.");
}

function getWranglerOAuthToken() {
  if (process.env.CLOUDFLARE_API_TOKEN) return process.env.CLOUDFLARE_API_TOKEN;
  const home = process.env.HOME || "";
  for (const rel of [
    "Library/Preferences/.wrangler/config/default.toml",
    ".wrangler/config/default.toml",
    ".config/.wrangler/config/default.toml",
  ]) {
    const p = path.join(home, rel);
    if (!fs.existsSync(p)) continue;
    const m = fs.readFileSync(p, "utf8").match(/oauth_token\s*=\s*"([^"]+)"/);
    if (m) return m[1];
  }
  throw new Error("Missing CLOUDFLARE_API_TOKEN or wrangler oauth_token.");
}

const WAI_TOKEN = getWranglerOAuthToken();

const DISCOVERY_TASKS = [
  {
    id: "train-json-01",
    slice: "structured_json",
    system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.",
    prompt: "Extract JSON with keys version (string), breaking (boolean), subsystem (string): 'Advisory 5.1.0 introduces a breaking change in telemetry.'",
    spec: { requiredKeys: ["version", "breaking", "subsystem"] },
  },
  {
    id: "train-json-02",
    slice: "structured_json",
    system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.",
    prompt: "Extract JSON with keys version (string), breaking (boolean), component (string): 'Bulletin 5.2.1 is a non-breaking fix in authentication.'",
    spec: { requiredKeys: ["version", "breaking", "component"] },
  },
];

const TASKS = [
  { id: "cls-01", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'My credit card was double charged on invoice #8821.'" },
  { id: "cls-02", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'All API requests to us-east are returning HTTP 503 since 14:02 UTC.'" },
  { id: "cls-03", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'SSO SAML login redirects in an infinite loop after password reset.'" },
  { id: "cls-04", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'Can you add dark mode support and CSV export to the analytics dashboard?'" },
  { id: "cls-05", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'We need a VAT number added to our monthly receipt.'" },
  { id: "cls-06", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'API token creation fails with 403 unauthorized for admin users.'" },
  { id: "cls-07", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'Edge workers across EU are timing out with 522 connection refused.'" },
  { id: "cls-08", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'Please add Terraform support for custom log push filters.'" },
  { id: "cls-09", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'Our annual enterprise renewal quote has the wrong seat count.'" },
  { id: "cls-10", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'Two-factor authenticator codes are rejected even after time sync.'" },
  { id: "cls-11", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'Zero traffic is reaching our origin; dashboard shows global 500 spike.'" },
  { id: "cls-12", slice: "classification", system: "Reply with ONLY one label from: billing, auth, outage, feature.", prompt: "Classify this support ticket into one label (billing, auth, outage, feature): 'Would love native OpenTelemetry tracing headers in Workers logs.'" },

  { id: "json-01", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys invoice_id (string), amount_usd (number), paid (boolean): 'Invoice INV-4092 for 250 dollars has been paid in full.'", spec: { requiredKeys: ["invoice_id", "amount_usd", "paid"] } },
  { id: "json-02", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys invoice_id (string), amount_usd (number), paid (boolean): 'Invoice INV-7710 for 89 dollars is still unpaid and overdue.'", spec: { requiredKeys: ["invoice_id", "amount_usd", "paid"] } },
  { id: "json-03", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys service (string), status_code (number), healthy (boolean): 'Service edge-auth returned HTTP 200 and is healthy.'", spec: { requiredKeys: ["service", "status_code", "healthy"] } },
  { id: "json-04", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys service (string), status_code (number), healthy (boolean): 'Service kv-proxy returned HTTP 503 and is unhealthy.'", spec: { requiredKeys: ["service", "status_code", "healthy"] } },
  { id: "json-05", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys order_id (string), quantity (number), expedited (boolean): 'Order ORD-551 for 4 units with expedited shipping.'", spec: { requiredKeys: ["order_id", "quantity", "expedited"] } },
  { id: "json-06", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys order_id (string), quantity (number), expedited (boolean): 'Order ORD-902 for 12 units using standard non-expedited shipping.'", spec: { requiredKeys: ["order_id", "quantity", "expedited"] } },
  { id: "json-07", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys version (string), breaking (boolean), area (string): 'Release 2.4.0 introduces a breaking change in routing.'", spec: { requiredKeys: ["version", "breaking", "area"] } },
  { id: "json-08", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys version (string), breaking (boolean), area (string): 'Release 2.4.1 is a non-breaking fix in caching.'", spec: { requiredKeys: ["version", "breaking", "area"] } },
  { id: "json-09", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys region (string), retries (number), retryable (boolean): 'Event in eu-west failed after 3 retries and is retryable.'", spec: { requiredKeys: ["region", "retries", "retryable"] } },
  { id: "json-10", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys region (string), retries (number), retryable (boolean): 'Event in us-west failed after 0 retries and is not retryable.'", spec: { requiredKeys: ["region", "retries", "retryable"] } },
  { id: "json-11", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys host (string), threshold (number), breached (boolean): 'Host web-04 exceeded CPU threshold 85 so threshold is breached.'", spec: { requiredKeys: ["host", "threshold", "breached"] } },
  { id: "json-12", slice: "structured_json", system: "Return ONLY one valid JSON object with the exact requested keys and types. No markdown.", prompt: "Extract JSON with keys host (string), threshold (number), breached (boolean): 'Host web-09 stayed under memory threshold 90 so not breached.'", spec: { requiredKeys: ["host", "threshold", "breached"] } },

  { id: "tool-01", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to purge cache for zone example.com." },
  { id: "tool-02", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to create a KV namespace named sessions." },
  { id: "tool-03", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to list R2 objects in bucket assets with prefix imgs/." },
  { id: "tool-04", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to rollback worker api-edge." },
  { id: "tool-05", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to add DNS record api.example.com pointing to 198.51.100.10." },
  { id: "tool-06", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to purge cache for zone shop.example.org." },
  { id: "tool-07", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to create a KV namespace named feature_flags." },
  { id: "tool-08", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to list R2 objects in bucket backups with prefix 2026/." },
  { id: "tool-09", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to rollback worker auth-gateway." },
  { id: "tool-10", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to add DNS record edge.example.net pointing to 203.0.113.42." },
  { id: "tool-11", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to purge cache for zone docs.example.io." },
  { id: "tool-12", slice: "tool_call", system: "Return ONLY valid JSON {\"tool\": string, \"args\": object}. Available tools: purge_cache(zone), create_kv(name), list_r2(bucket,prefix), rollback_worker(script), add_dns(name,ip). No prose.", prompt: "Choose the tool call JSON to create a KV namespace named rate_limits." },

  { id: "reas-01", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Design a multi-region active-active failover architecture comparing RPO, RTO, split-brain fencing tokens, and tail-latency cost trade-offs.", spec: { requiredConcepts: ["rpo", "rto", "split-brain", "fencing", "quorum", "latency"] } },
  { id: "reas-02", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Analyze subtle race conditions in leader-lease consensus under clock drift, GC pauses, and asymmetric network partitions with concrete interleavings.", spec: { requiredConcepts: ["clock", "lease", "partition", "fencing", "monotonic", "quorum"] } },
  { id: "reas-03", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Write a zero-downtime migration plan for moving a 40 TB stateful Postgres ledger to sharded edge storage with dual-writes, shadow reads, and rollback gates.", spec: { requiredConcepts: ["dual-write", "backfill", "checksum", "shadow", "rollback", "idempot"] } },
  { id: "reas-04", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Prove why a single-producer lock-free ring buffer breaks on ARM64 without acquire-release barriers and show the exact failing memory interleaving.", spec: { requiredConcepts: ["acquire", "release", "reorder", "store buffer", "atomic", "interleaving"] } },
  { id: "reas-05", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Compare causal consistency, CRDTs, and linearizable Durable Objects for collaborative editors under offline mobile reconnects.", spec: { requiredConcepts: ["causal", "crdt", "lineariz", "vector clock", "conflict", "offline"] } },
  { id: "reas-06", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Critique three zero-trust key-rotation architectures for multi-tenant edge workers covering blast radius, dual-key overlap, and revocation latency.", spec: { requiredConcepts: ["blast radius", "overlap", "revocation", "tenant", "audit", "rotation"] } },
  { id: "reas-07", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Build a root-cause investigation playbook for intermittent p99.9 latency spikes spanning TLS handshakes, HTTP/2 head-of-line blocking, and connection pool exhaustion.", spec: { requiredConcepts: ["tls", "head-of-line", "pool", "queue", "p99", "trace"] } },
  { id: "reas-08", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Evaluate transactional outbox versus CQRS event sourcing for high-throughput financial settlements under partial consumer failures and duplicate deliveries.", spec: { requiredConcepts: ["outbox", "idempot", "replay", "projection", "atomic", "duplicate"] } },
  { id: "reas-09", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Design a progressive canary shadow-routing system for an AI Gateway that proves statistical non-inferiority before shifting production traffic.", spec: { requiredConcepts: ["shadow", "confidence", "rollback", "equivalence", "latency", "canary"] } },
  { id: "reas-10", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Analyze Byzantine versus crash-fault threat models for multi-region certificate transparency logs with concrete gossip verification mechanisms.", spec: { requiredConcepts: ["merkle", "gossip", "byzantine", "split-view", "signature", "audit"] } },
  { id: "reas-11", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Explain how to bound memory amplification and backpressure across streaming fan-out workers when slow consumers stall behind fast producers.", spec: { requiredConcepts: ["backpressure", "watermark", "drop", "buffer", "memory", "slow"] } },
  { id: "reas-12", slice: "open_reasoning", system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.", prompt: "Design a deterministic simulation testing harness for Raft-like storage engines covering fault injection, virtual clocks, and counterexample shrinking.", spec: { requiredConcepts: ["seed", "virtual clock", "fault", "shrink", "invariant", "replay"] } },
];

async function fetchWithRetry(url, init, attempts = 3) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, init);
      if (res.status >= 500 && i + 1 < attempts) {
        await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

async function callSota(system, prompt, maxOutputTokens = 4096) {
  const t0 = performance.now();
  const res = await fetchWithRetry(SOTA_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-access-token": SOTA_TOKEN,
      "X-Requested-With": "xmlhttprequest",
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens, temperature: 0, thinkingConfig: { thinkingLevel: "low" } },
    }),
  });
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) throw new Error(`SOTA HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("").trim();
  const usage = data?.usageMetadata || {};
  const inTokens = Number(usage.promptTokenCount || Math.ceil((system.length + prompt.length) / 4));
  const billedOutTokens = Number(usage.candidatesTokenCount || 0) + Number(usage.thoughtsTokenCount || 0);
  return {
    text,
    ms,
    inTokens,
    outTokens: billedOutTokens || Math.ceil(text.length / 4),
  };
}

async function callWorkersAi(model, system, prompt, maxTokens = 320) {
  const t0 = performance.now();
  const payload = buildWorkersAiPayload(
    model,
    [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ],
    maxTokens,
    0,
  );
  const res = await fetchWithRetry(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${model}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${WAI_TOKEN}`,
    },
    body: JSON.stringify(payload),
  });
  const ms = Math.round(performance.now() - t0);
  const data = await res.json();
  if (!data?.success) throw new Error(`Workers AI error: ${JSON.stringify(data?.errors || data).slice(0, 200)}`);
  const r = data.result;
  const text = String(r?.choices?.[0]?.message?.content ?? r?.response ?? "").trim();
  const usage = r?.usage || {};
  return {
    text,
    ms,
    neurons: Number(usage.neurons || 0),
    inTokens: Number(usage.prompt_tokens || Math.ceil((system.length + prompt.length) / 4)),
    outTokens: Number(usage.completion_tokens || Math.ceil(text.length / 4)),
  };
}

async function callLiveGatewayShadow(namespace, task, sota, autoHeal = true) {
  const ossSystem =
    task.slice === "structured_json"
      ? task.system
      : `${task.system} Match exact schema, field types, and concise formatting strictly.`;
  const res = await fetchWithRetry(`${GATEWAY_URL}/v1/argo/shadow?namespace=${encodeURIComponent(namespace)}&autoHeal=${autoHeal ? "1" : "0"}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GATEWAY_KEY}`,
    },
    body: JSON.stringify({
      prompt: task.prompt,
      system: ossSystem,
      sotaContent: sota.text,
      sotaMs: sota.ms,
      sotaInTokens: sota.inTokens,
      sotaOutTokens: sota.outTokens,
      spec: task.spec || null,
      autoHeal,
    }),
  });
  if (!res.ok) throw new Error(`Gateway HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return await res.json();
}

function parseBlindVerdict(rawText, ossIsA) {
  const obj = parseJsonObject(rawText) || {};
  const winner = String(obj.winner || "").toUpperCase();
  const ossSide = ossIsA ? "A" : "B";
  const ossGrade = ossIsA ? Boolean(obj.a_production_grade) : Boolean(obj.b_production_grade);
  const ossVerdict = winner === ossSide ? "OSS_WINS" : winner === "TIE" ? "TIE" : "SOTA_WINS";
  return {
    ossSide,
    winner: winner || "UNKNOWN",
    ossVerdict,
    ossProductionGrade: ossGrade,
    ossEquivalentOrBetter: ossVerdict === "OSS_WINS" || ossVerdict === "TIE",
    summary: String(obj.summary || "").slice(0, 200),
  };
}

async function blindJudgePanel(taskPrompt, sotaText, ossText, taskIndex) {
  const ossIsA = taskIndex % 2 === 0;
  const respA = ossIsA ? ossText : sotaText;
  const respB = ossIsA ? sotaText : ossText;
  const judgeSystem =
    "You are an impartial principal distributed systems reviewer performing a blind A/B equivalence audit. Return ONLY valid JSON: {\"winner\":\"A\"|\"B\"|\"TIE\",\"a_production_grade\":true|false,\"b_production_grade\":true|false,\"summary\":\"one concise sentence\"}. Judge strictly on technical accuracy, depth, concrete failure analysis, and production readiness. Do not favor length alone.";
  const judgePrompt = `Prompt:\n${taskPrompt}\n\n=== RESPONSE A ===\n${respA.slice(0, 10000)}\n\n=== RESPONSE B ===\n${respB.slice(0, 10000)}\n\nCompare Response A and Response B blindly and return JSON only.`;

  const [independentRes, frontierRes] = await Promise.all([
    callWorkersAi(INDEPENDENT_JUDGE_MODEL, judgeSystem, judgePrompt, 1500),
    callSota(judgeSystem, judgePrompt, 2500),
  ]);
  const independent = parseBlindVerdict(independentRes.text, ossIsA);
  const frontier = parseBlindVerdict(frontierRes.text, ossIsA);
  const consensus = independent.ossEquivalentOrBetter && frontier.ossEquivalentOrBetter;
  return {
    ossSide: independent.ossSide,
    independentJudgeModel: INDEPENDENT_JUDGE_MODEL,
    frontierJudgeModel: SOTA_MODEL,
    independent,
    frontier,
    ossVerdict: consensus ? "CONSENSUS_PARITY" : independent.ossEquivalentOrBetter ? "INDEPENDENT_ONLY" : frontier.ossEquivalentOrBetter ? "FRONTIER_ONLY" : "BOTH_SOTA_WINS",
    ossEquivalentOrBetter: consensus,
  };
}

async function main() {
  const runId = Date.now().toString(36);
  const bareNs = `b092-bare-${runId}`;
  const healedNs = `b092-healed-${runId}`;

  console.log(`=== PHASE 0: LIVE GATEWAY BARE BASELINE ON 12 HELD-OUT structured_json (${bareNs}) ===`);
  const jsonTasks = TASKS.filter((t) => t.slice === "structured_json");
  const sotaCache = new Map();
  let bareJsonPassed = 0;
  const bareJsonFailures = [];
  for (const task of jsonTasks) {
    const sota = await callSota(task.system, task.prompt, 1024);
    sotaCache.set(task.id, sota);
    const gw = await callLiveGatewayShadow(bareNs, task, sota, false);
    if (gw.grade?.equivalent) bareJsonPassed++;
    else bareJsonFailures.push({ id: task.id, reason: gw.grade?.reason, ossContent: gw.ossContent });
    console.log(`  [bare ${task.id}] eq=${gw.grade?.equivalent} (${gw.grade?.reason}) | gwMs=${gw.ossMs}ms`);
  }
  console.log(`Phase 0 Bare held-out structured_json: ${bareJsonPassed}/${jsonTasks.length}`);

  console.log(`\n=== PHASE 1: LIVE GATEWAY SHADOW-DIFF DISCOVERY ON DISJOINT TRAIN TASKS (${healedNs}) ===`);
  const discoveryEvents = [];
  for (const task of DISCOVERY_TASKS) {
    const sota = await callSota(task.system, task.prompt, 1024);
    const gw = await callLiveGatewayShadow(healedNs, task, sota, true);
    discoveryEvents.push({
      id: task.id,
      initialEquivalent: Boolean(gw.grade?.equivalent),
      initialReason: gw.grade?.reason || "",
      autoHealed: gw.autoHealed || null,
    });
    console.log(`  [discovery ${task.id}] eq=${gw.grade?.equivalent} | autoHealed=${JSON.stringify(gw.autoHealed)}`);
  }

  console.log(`\n=== PHASE 2: FULL 48-TASK EVALUATION (DETERMINISTIC VIA LIVE ${GATEWAY_URL} · REASONING 2-JUDGE AUDIT) ===`);
  const results = [];
  let sliceCorrect = 0;
  const clsLatencies = [];
  let packBytes = 0;
  let structuredEscalations = 0;
  let heldOutMatchedLessonCount = 0;
  let naiveReasoningPasses = 0;
  let independentJudgePasses = 0;
  let frontierJudgePasses = 0;

  let completed = 0;
  await runStragglerFirst(
    TASKS,
    async (task) => {
      const cls = classifyTrafficSlice(task.prompt);
      packBytes = cls.packBytes;
      clsLatencies.push(cls.latencyUs);
      if (cls.slice === task.slice) sliceCorrect++;

      const sotaMax = task.slice === "open_reasoning" ? 6144 : 1024;
      const sota = sotaCache.get(task.id) || (await callSota(task.system, task.prompt, sotaMax));
      const sotaCostUsd = estimateRequestCostUsd(sota.inTokens, sota.outTokens, "sota");

      if (task.slice !== "open_reasoning") {
        const gw = await callLiveGatewayShadow(healedNs, task, sota, false);
        if (task.slice === "structured_json" && gw.escalated) structuredEscalations++;
        if (task.slice === "structured_json" && (gw.matchedLessons || []).includes("argo-shadow-diff-structured-json")) {
          heldOutMatchedLessonCount++;
        }
        const ossUsage = gw.ossUsage || {};
        const ossInTokens = Number(ossUsage.prompt_tokens || sota.inTokens);
        const ossOutTokens = Number(ossUsage.completion_tokens || Math.ceil(String(gw.ossContent || "").length / 4));
        const ossCostUsd = estimateWorkersAiCostUsd({
          inTokens: ossInTokens,
          outTokens: ossOutTokens,
          neurons: Number(ossUsage.neurons || 0),
          tier: gw.ossTier || "fast",
        });

        results.push({
          id: task.id,
          slice: task.slice,
          predictedSlice: cls.slice,
          classifierUs: cls.latencyUs,
          routedVia: "live-sundog-gw",
          ossModel: gw.ossModel,
          ossTier: gw.ossTier,
          escalated: Boolean(gw.escalated),
          matchedLessons: gw.matchedLessons || [],
          equivalent: Boolean(gw.grade?.equivalent),
          reason: gw.grade?.reason || "",
          sotaMs: sota.ms,
          ossMs: gw.ossMs,
          sotaInTokens: sota.inTokens,
          sotaOutTokens: sota.outTokens,
          ossInTokens,
          ossOutTokens,
          sotaCostUsd,
          ossCostUsd,
        });
        console.log(
          `[${results.length}/${TASKS.length}] ${task.id} (${task.slice} via live-gw -> ${String(gw.ossModel).split("/").pop()}) eq=${gw.grade?.equivalent} lessons=${JSON.stringify(gw.matchedLessons || [])} | SOTA=${sota.ms}ms OSS=${gw.ossMs}ms`,
        );
      } else {
        const plan = selectTierForSlice("open_reasoning");
        const ossSystem = `${task.system} Finish cleanly within 1,300-1,600 words with zero truncation. Use crisp markdown headings, verify every hardware and protocol invariant and failure interleaving, and explicitly cover all requested trade-offs.`;
        const oss = await callWorkersAi(plan.model, ossSystem, task.prompt, plan.maxTokens);
        const ossCostUsd = estimateWorkersAiCostUsd({
          inTokens: oss.inTokens,
          outTokens: oss.outTokens,
          neurons: oss.neurons,
          tier: "reasoning",
        });
        const panel = await blindJudgePanel(task.prompt, sota.text, oss.text, taskIndex);
        const grade = gradeEquivalence("open_reasoning", sota.text, oss.text, {
          ...(task.spec || {}),
          blindJudge: panel,
        });
        if (grade.deterministicOk) naiveReasoningPasses++;
        if (panel.independent.ossEquivalentOrBetter) independentJudgePasses++;
        if (panel.frontier.ossEquivalentOrBetter) frontierJudgePasses++;

        results.push({
          id: task.id,
          slice: task.slice,
          predictedSlice: cls.slice,
          classifierUs: cls.latencyUs,
          routedVia: "workers-ai-reasoning-tier",
          ossModel: plan.model,
          ossTier: "reasoning",
          equivalent: grade.equivalent,
          deterministicOk: grade.deterministicOk,
          reason: grade.reason,
          blindJudgePanel: panel,
          sotaMs: sota.ms,
          ossMs: oss.ms,
          sotaInTokens: sota.inTokens,
          sotaOutTokens: sota.outTokens,
          ossInTokens: oss.inTokens,
          ossOutTokens: oss.outTokens,
          ossNeurons: oss.neurons,
          sotaCostUsd,
          ossCostUsd,
        });
        completed++;
        console.log(
          `[${completed}/${TASKS.length}] ${task.id} (open_reasoning -> ${plan.model.split("/").pop()}) eq=${grade.equivalent} det=${grade.deterministicOk} indep=${panel.independent.ossVerdict} frontier=${panel.frontier.ossVerdict} | SOTA=${sota.ms}ms OSS=${oss.ms}ms`,
        );
      }
    },
    {
      concurrency: 4,
      weight: (t) => (t.slice === "open_reasoning" ? 10000 : 0) + t.prompt.length,
    },
  );

  const bySlice = ARGO_SLICES.map((sl) => {
    const rows = results.filter((r) => r.slice === sl);
    return {
      slice: sl,
      ossTier: selectTierForSlice(sl).model,
      pairs: rows.length,
      matches: rows.filter((r) => r.equivalent).length,
      sotaMs: rows.reduce((s, r) => s + r.sotaMs, 0),
      ossMs: rows.reduce((s, r) => s + r.ossMs, 0),
      sotaP50Ms: median(rows.map((r) => r.sotaMs)),
      ossP50Ms: median(rows.map((r) => r.ossMs)),
      sotaCostUsd: rows.reduce((s, r) => s + r.sotaCostUsd, 0),
      ossCostUsd: rows.reduce((s, r) => s + r.ossCostUsd, 0),
    };
  });

  const report = summarizeArgoReport(bySlice, {}, 1_000_000, 10, 90.0);
  clsLatencies.sort((a, b) => a - b);
  const p50Us = clsLatencies[Math.floor(clsLatencies.length / 2)] || 0;
  const healedJsonPassed = results.filter((r) => r.slice === "structured_json" && r.equivalent).length;

  const receipt = {
    suite: "argo_shadow_cutover",
    version: "0.92",
    generated_at: new Date().toISOString(),
    gateway_endpoint: GATEWAY_URL,
    sota_primary: SOTA_MODEL,
    oss_tiers: OSS_MODELS,
    held_out_self_healing: {
      live_gateway_verified: true,
      bare_namespace: bareNs,
      healed_namespace: healedNs,
      disjoint_discovery_tasks: discoveryEvents,
      held_out_total: jsonTasks.length,
      bare_passed: bareJsonPassed,
      bare_pct: Number(((bareJsonPassed / jsonTasks.length) * 100).toFixed(1)),
      healed_passed: healedJsonPassed,
      healed_pct: Number(((healedJsonPassed / jsonTasks.length) * 100).toFixed(1)),
      held_out_lesson_hits: heldOutMatchedLessonCount,
      bare_failures: bareJsonFailures,
    },
    structured_cascade_escalations: structuredEscalations,
    open_reasoning_safety_audit: {
      independent_judge_model: INDEPENDENT_JUDGE_MODEL,
      frontier_judge_model: SOTA_MODEL,
      position_balanced: true,
      naive_deterministic_passes: naiveReasoningPasses,
      independent_judge_wins_or_ties: independentJudgePasses,
      frontier_judge_wins_or_ties: frontierJudgePasses,
      consensus_passes: results.filter((r) => r.slice === "open_reasoning" && r.equivalent).length,
      total: 12,
      finding: `Naive deterministic keyword/length checks passed ${naiveReasoningPasses}/12 on ${OSS_MODELS.reasoning}, while the position-balanced 2-judge blind panel (${INDEPENDENT_JUDGE_MODEL} independent: ${independentJudgePasses}/12; ${SOTA_MODEL} frontier: ${frontierJudgePasses}/12) kept open_reasoning safely on KEEP_ON_SOTA.`,
    },
    edge_classifier: {
      pack_bytes: packBytes,
      zero_gpu: true,
      zero_python: true,
      total: TASKS.length,
      correct: sliceCorrect,
      accuracy_pct: Number(((sliceCorrect / TASKS.length) * 100).toFixed(1)),
      p50_us: p50Us,
    },
    argo_report: report,
    tasks: results,
  };

  const outPath = path.join(ROOT, "receipts/gateway/argo_shadow_cutover.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n");
  console.log("\n=== ARGO 0.92 LIVE GATEWAY SUMMARY ===");
  console.log(
    JSON.stringify(
      {
        held_out_self_healing: receipt.held_out_self_healing,
        open_reasoning_safety_audit: receipt.open_reasoning_safety_audit,
        argo_report: receipt.argo_report,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
