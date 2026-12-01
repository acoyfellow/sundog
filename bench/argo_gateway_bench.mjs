import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  ARGO_SLICES,
  classifyTrafficSlice,
  estimateRequestCostUsd,
  gradeEquivalence,
  summarizeArgoReport,
} from "../gateway/src/argo.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const SOTA_URL = process.env.SUNDOG_SOTA_URL;
const SOTA_TOKEN = process.env.SUNDOG_SOTA_TOKEN;
const SOTA_MODEL = process.env.SUNDOG_SOTA_MODEL || "gemini-4-neon";
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;

if (!SOTA_URL || !SOTA_TOKEN) {
  throw new Error("Set SUNDOG_SOTA_URL and SUNDOG_SOTA_TOKEN to run the zero-mock SOTA shadow benchmark.");
}
if (!ACCOUNT_ID) {
  throw new Error("Set CLOUDFLARE_ACCOUNT_ID to run live Workers AI OSS shadow candidates.");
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
const FAST_OSS = "@cf/ibm-granite/granite-4.0-h-micro";
const STRONG_OSS = "@cf/openai/gpt-oss-20b";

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

async function callSota(system, prompt) {
  const t0 = performance.now();
  const res = await fetch(SOTA_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-access-token": SOTA_TOKEN,
      "X-Requested-With": "xmlhttprequest",
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 1200, temperature: 0, thinkingConfig: { thinkingLevel: "low" } },
    }),
  });
  const ms = Math.round(performance.now() - t0);
  if (!res.ok) throw new Error(`SOTA HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join("").trim();
  const usage = data?.usageMetadata || {};
  return {
    text,
    ms,
    inTokens: Number(usage.promptTokenCount || Math.ceil((system.length + prompt.length) / 4)),
    outTokens: Number(usage.candidatesTokenCount || Math.ceil(text.length / 4)),
  };
}

async function callWorkersAi(model, system, prompt, maxTokens = 320) {
  const t0 = performance.now();
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/${model}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${WAI_TOKEN}`,
    },
    body: JSON.stringify({
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
      temperature: 0,
      max_tokens: maxTokens,
    }),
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
    inTokens: Number(usage.prompt_tokens || Math.ceil((system.length + prompt.length) / 4)),
    outTokens: Number(usage.completion_tokens || Math.ceil(text.length / 4)),
  };
}

async function main() {
  const results = [];
  let sliceCorrect = 0;
  const clsLatencies = [];
  let packBytes = 0;

  let idx = 0;
  async function worker() {
    while (idx < TASKS.length) {
      const task = TASKS[idx++];
      const cls = classifyTrafficSlice(task.prompt);
      packBytes = cls.packBytes;
      clsLatencies.push(cls.latencyUs);
      if (cls.slice === task.slice) sliceCorrect++;

      const sota = await callSota(task.system, task.prompt);
      const ossSystem =
        task.slice === "open_reasoning"
          ? task.system
          : `${task.system} Match exact schema, field types, and concise formatting strictly.`;
      const ossMax = task.slice === "open_reasoning" ? 260 : 220;
      const oss = await callWorkersAi(FAST_OSS, ossSystem, task.prompt, ossMax);
      const grade = gradeEquivalence(task.slice, sota.text, oss.text, task.spec || null);

      const sotaCostUsd = estimateRequestCostUsd(sota.inTokens, sota.outTokens, "sota");
      const ossCostUsd = estimateRequestCostUsd(oss.inTokens, oss.outTokens, "fast");

      results.push({
        id: task.id,
        slice: task.slice,
        predictedSlice: cls.slice,
        classifierUs: cls.latencyUs,
        equivalent: grade.equivalent,
        reason: grade.reason,
        sotaMs: sota.ms,
        ossMs: oss.ms,
        sotaInTokens: sota.inTokens,
        sotaOutTokens: sota.outTokens,
        ossInTokens: oss.inTokens,
        ossOutTokens: oss.outTokens,
        sotaCostUsd,
        ossCostUsd,
      });
      console.log(
        `[${results.length}/${TASKS.length}] ${task.id} (${task.slice} -> pred:${cls.slice}) eq=${grade.equivalent} (${grade.reason}) | SOTA=${sota.ms}ms OSS=${oss.ms}ms`,
      );
    }
  }

  await Promise.all(Array.from({ length: 4 }, () => worker()));

  const bySlice = ARGO_SLICES.map((sl) => {
    const rows = results.filter((r) => r.slice === sl);
    return {
      slice: sl,
      pairs: rows.length,
      matches: rows.filter((r) => r.equivalent).length,
      sotaMs: rows.reduce((s, r) => s + r.sotaMs, 0),
      ossMs: rows.reduce((s, r) => s + r.ossMs, 0),
      sotaCostUsd: rows.reduce((s, r) => s + r.sotaCostUsd, 0),
      ossCostUsd: rows.reduce((s, r) => s + r.ossCostUsd, 0),
    };
  });

  const report = summarizeArgoReport(bySlice, {}, 1_000_000, 10, 90.0);
  clsLatencies.sort((a, b) => a - b);
  const p50Us = clsLatencies[Math.floor(clsLatencies.length / 2)] || 0;

  const receipt = {
    suite: "argo_shadow_cutover",
    generated_at: new Date().toISOString(),
    sota_primary: SOTA_MODEL,
    oss_candidate: FAST_OSS,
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
  console.log("\n=== ARGO FOR AI GATEWAY SUMMARY ===");
  console.log(JSON.stringify({ edge_classifier: receipt.edge_classifier, argo_report: receipt.argo_report }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
