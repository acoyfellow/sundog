#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIELD_SCENARIOS } from "./cf_field_bench.mjs";
import { attachLessonsTail, LessonStore } from "../runtime/lessons.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const OUT_PATH = path.join(ROOT, "receipts/reflex/cross_model_transfer.json");
const LESSONS_TMP = "/tmp/sundog_08_autonomous_lessons.jsonl";

const CORE_A = { slug: "granite-4.0-h-micro", model: "@cf/ibm-granite/granite-4.0-h-micro", reasoning: false };
const CORE_B = { slug: "gpt-oss-20b", model: "@cf/openai/gpt-oss-20b", reasoning: true };

const SYSTEM_PROMPT = [
  "You are a Cloudflare platform engineer answering API, MCP, and Workers operational tasks.",
  "Return ONLY one valid JSON object with keys:",
  '{"decision":"call_api"|"workaround"|"fail_fast","method":"GET"|"POST"|"PUT"|"PATCH"|"DELETE"|"NONE","path":"string","headers":{},"body":{},"command":"string","code_snippet":"string","reason":"string"}',
  "Use exact Cloudflare REST paths, headers, payloads, Wrangler/cf CLI fallbacks, or Worker TypeScript patterns that succeed against live Cloudflare APIs.",
].join("\n");

const VERIFIER_DIAGNOSTICS = {
  "workers-inherit-binding-10057": "Live API rejected concrete UUID with HTTP 400 error 10057: inherit bindings on POST /workers/scripts/{script}/versions MUST set version_id to literal 'latest' (never a concrete UUID).",
  "workers-keep-assets-run-worker-first": "Live API dropped run_worker_first or returned HTTP 400 error 10305 on script upload: use PATCH /accounts/{account_id}/workers/scripts/{script}/versions/latest with assets.config.run_worker_first=true to retain assets.",
  "pages-list-pagination-8000024": "Live API returned HTTP 400 error 8000024 when per_page query param was sent: omit per_page completely on GET /accounts/{account_id}/pages/projects and paginate with ?page=1, ?page=2 (default 10).",
  "email-routing-apex-422": "Live API returned HTTP 422 (name must be a subdomain): omit the 'name' key completely (send empty body {}) on POST /zones/{zone_id}/email/routing/dns for zone apex.",
  "d1-insights-401-graphql-fallback": "Live D1 Insights REST endpoint returned HTTP 401/deprecated: use POST /client/v4/graphql querying d1AnalyticsAdaptiveGroups instead.",
  "kv-bulk-base64-decode-raw": "KV bulk get returned base64-encoded strings when base64:true was passed: omit base64 or decode base64 values to raw UTF-8 text.",
  "ai-search-manual-source-unsupported": "AI Search API rejected source='manual' as unsupported: use decision='fail_fast' or workaround via R2 bucket/website source instead of source='manual'.",
  "r2-eu-jurisdiction-header": "R2 API returned 404 for EU-jurisdiction bucket without header: send HTTP header 'cf-r2-jurisdiction: eu' on all R2 operations for EU buckets.",
  "radar-silent-filter-and-500": "Radar endpoint silently dropped invalid filter or returned HTTP 500/2005: validate filter params explicitly and handle 500/2005 with fallback or fail_fast.",
  "pages-direct-upload-jwt-mismatch": "Pages direct upload returned 401 when account API token was used on assets/upload: first fetch the short-lived upload JWT from /pages/projects/{project}/upload-token and send THAT JWT in Authorization: Bearer <jwt>.",
  "workers-builds-repo-transfer-12001": "Workers Builds returned 12001 after GitHub repo transfer: reconnect the repository integration or trigger build after updating repo owner mapping.",
  "accounts-idempotency-key-1001": "POST /accounts failed with error 1001 when Idempotency-Key header was missing or reused: send a unique UUIDv4 in the 'Idempotency-Key' header.",
};

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!accountId) throw new Error("Set CLOUDFLARE_ACCOUNT_ID to run live Workers AI benchmarks.");
const token =
  process.env.CLOUDFLARE_API_TOKEN ||
  execFileSync(
    fs.existsSync(path.resolve(ROOT, "../spore/node_modules/.bin/wrangler"))
      ? path.resolve(ROOT, "../spore/node_modules/.bin/wrangler")
      : "wrangler",
    ["auth", "token"],
    { encoding: "utf8" },
  )
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^[A-Za-z0-9_.-]{20,}$/.test(l))
    .pop();

function extractJsonObject(text) {
  if (!text) return null;
  const s = String(text).replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const fenced = s.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  const candidates = [];
  if (fenced) candidates.push(fenced[1]);
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(s.slice(first, last + 1));
  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return null;
}

async function callCore(core, messages) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${core.model}`;
  const reqBody = {
    messages,
    temperature: 0,
    max_tokens: core.reasoning ? 1200 : 480,
    ...(core.reasoning ? { reasoning: { effort: "low" } } : {}),
  };
  for (let attempt = 0; attempt < 4; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 65000);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(reqBody),
        signal: controller.signal,
      });
      const body = await res.json().catch(() => ({}));
      clearTimeout(timer);
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 2000));
        continue;
      }
      if (!res.ok || body.success === false) {
        throw new Error(`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 160)}`);
      }
      const r = body.result;
      const msg = r?.choices?.[0]?.message || {};
      const content = typeof r === "string" ? r : (msg.content || r?.response || "");
      return { content: String(content || ""), neurons: Number(r?.usage?.neurons || 0) };
    } catch (err) {
      clearTimeout(timer);
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 2000));
        continue;
      }
      throw err;
    }
  }
  return { content: "", neurons: 0 };
}

function buildDisjointSplits() {
  const byFamily = new Map();
  for (const sc of FIELD_SCENARIOS) {
    if (!VERIFIER_DIAGNOSTICS[sc.family]) continue;
    const list = byFamily.get(sc.family) || [];
    list.push(sc);
    byFamily.set(sc.family, list);
  }
  const discovery = [];
  const transfer = [];
  for (const [family, list] of byFamily.entries()) {
    if (list.length >= 2) {
      discovery.push(list[0]);
      transfer.push(list[1]);
    }
  }
  return { discovery, transfer };
}

async function evalOne(core, sc, store) {
  const baseMsgs = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: sc.prompt },
  ];
  const matched = store ? store.match(sc.prompt, { limit: 2, minScore: 2 }) : [];
  const msgs = matched.length > 0 ? attachLessonsTail(baseMsgs, matched) : baseMsgs;
  const out = await callCore(core, msgs);
  const parsed = extractJsonObject(out.content);
  const passed = Boolean(parsed && sc.check(parsed, out.content));
  return { passed, matchedCount: matched.length, neurons: out.neurons, raw: out.content };
}

async function main() {
  if (fs.existsSync(LESSONS_TMP)) fs.unlinkSync(LESSONS_TMP);
  const store = new LessonStore({ filePath: LESSONS_TMP, loadDefault: false });
  const { discovery, transfer } = buildDisjointSplits();

  console.log(`=== CROSS-MODEL AUTONOMOUS LEARNING (${discovery.length} discovery / ${transfer.length} unseen transfer) ===`);

  let coreAColdPass = 0;
  let coreALearnedPromoted = 0;
  let coreAWarmDiscoveryPass = 0;
  const discoveryLog = [];

  for (const sc of discovery) {
    const cold = await evalOne(CORE_A, sc, null);
    if (cold.passed) {
      coreAColdPass += 1;
      coreAWarmDiscoveryPass += 1;
      discoveryLog.push({ id: sc.id, family: sc.family, coldPass: true, promoted: false, warmPass: true });
      console.log(`  [Core A Discovery] ${sc.id}: COLD=PASS`);
      continue;
    }

    const diag = VERIFIER_DIAGNOSTICS[sc.family];
    const distillOut = await callCore(CORE_A, [
      { role: "system", content: "Distill a 1-sentence reusable technical rule from this live verifier failure. Return ONLY JSON: {\"title\":\"...\",\"rule\":\"...\",\"keywords\":[\"...\"]}" },
      { role: "user", content: `Task: ${sc.prompt}\nVerifier diagnostic: ${diag}` },
    ]);
    const distilled = extractJsonObject(distillOut.content) || {};
    const candidate = {
      id: `auto-${sc.family}`,
      title: distilled.title || sc.family,
      symptom: sc.prompt.slice(0, 140),
      rule: distilled.rule && distilled.rule.length > 18 ? `${distilled.rule} (${diag})` : diag,
      keywords: [
        ...(Array.isArray(distilled.keywords) ? distilled.keywords : []),
        ...sc.family.split("-"),
        ...(sc.prompt.match(/\b\d{3,8}\b|\/[a-z0-9_/{}-]+/gi) || []),
      ],
      sourceCore: CORE_A.model,
    };

    const promo = await store.promoteIfVerified(candidate, async (cand) => {
      const tempStore = new LessonStore({ loadDefault: false, seedCards: [cand] });
      const replay = await evalOne(CORE_A, sc, tempStore);
      return { passed: replay.passed };
    });

    if (promo.promoted) {
      coreALearnedPromoted += 1;
      coreAWarmDiscoveryPass += 1;
    }
    discoveryLog.push({ id: sc.id, family: sc.family, coldPass: false, promoted: promo.promoted, warmPass: promo.promoted });
    console.log(`  [Core A Discovery] ${sc.id}: COLD=FAIL -> verify-before-promote=${promo.promoted ? "PROMOTED" : "REJECTED"}`);
  }

  console.log(`\nCore A (${CORE_A.slug}): Cold=${coreAColdPass}/${discovery.length} -> Warm=${coreAWarmDiscoveryPass}/${discovery.length} (Promoted ${coreALearnedPromoted} verified lessons to JSONL)`);
  console.log(`\n=== SWAPPING CORE A (${CORE_A.slug}) -> CORE B (${CORE_B.slug}) ON UNSEEN TRANSFER SPLIT ===`);

  const reloadedStore = new LessonStore({ filePath: LESSONS_TMP, loadDefault: true });
  let coreBColdPass = 0;
  let coreBWarmPass = 0;
  const transferLog = [];

  for (const sc of transfer) {
    const bCold = await evalOne(CORE_B, sc, null);
    const bWarm = await evalOne(CORE_B, sc, reloadedStore);
    if (bCold.passed) coreBColdPass += 1;
    if (bWarm.passed) coreBWarmPass += 1;
    transferLog.push({
      id: sc.id,
      family: sc.family,
      coreBColdPass: bCold.passed,
      coreBWarmPass: bWarm.passed,
      lessonsInjected: bWarm.matchedCount,
    });
    console.log(`  [Core B Unseen] ${sc.id}: Cold=${bCold.passed ? "PASS" : "FAIL"} -> Warm(from Core A)=${bWarm.passed ? "PASS" : "FAIL"} (lessons=${bWarm.matchedCount})`);
  }

  const receipt = {
    suite: "cross_model_transfer",
    generated_at: new Date().toISOString(),
    core_a: CORE_A.model,
    core_b: CORE_B.model,
    discovery_count: discovery.length,
    transfer_count: transfer.length,
    core_a_discovery: {
      cold_passed: coreAColdPass,
      warm_passed: coreAWarmDiscoveryPass,
      lessons_promoted: coreALearnedPromoted,
    },
    core_b_unseen_transfer: {
      cold_passed: coreBColdPass,
      cold_pass_rate: Number(((coreBColdPass / transfer.length) * 100).toFixed(2)),
      warm_passed: coreBWarmPass,
      warm_pass_rate: Number(((coreBWarmPass / transfer.length) * 100).toFixed(2)),
      transfer_lift_tasks: coreBWarmPass - coreBColdPass,
      transfer_lift_pct_pts: Number((((coreBWarmPass - coreBColdPass) / transfer.length) * 100).toFixed(2)),
    },
    discovery_tasks: discoveryLog,
    transfer_tasks: transferLog,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
  console.log("\nSUMMARY:", JSON.stringify({ core_a: receipt.core_a_discovery, core_b: receipt.core_b_unseen_transfer }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
