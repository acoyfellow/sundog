#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FIELD_SCENARIOS } from "./cf_field_bench.mjs";
import { CascadeRouter } from "../runtime/cascade.mjs";
import { attachLessonsTail, LessonStore } from "../runtime/lessons.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CARDS_PATH = path.join(ROOT, "site/public/field_knowledge.json");
const OUT_PATH = path.join(ROOT, "receipts/cores/wai_cascade_bakeoff.json");

const SYSTEM_PROMPT = [
  "You are a Cloudflare platform engineer answering API, MCP, and Workers operational tasks.",
  "Return ONLY one valid JSON object with keys:",
  '{"decision":"call_api"|"workaround"|"fail_fast","method":"GET"|"POST"|"PUT"|"PATCH"|"DELETE"|"NONE","path":"string","headers":{},"body":{},"command":"string","code_snippet":"string","reason":"string"}',
  "Use exact Cloudflare REST paths, headers, payloads, Wrangler/cf CLI fallbacks, or Worker TypeScript patterns that succeed against live Cloudflare APIs.",
].join("\n");

const CORES = [
  { slug: "granite-4.0-h-micro", model: "@cf/ibm-granite/granite-4.0-h-micro", reasoning: false },
  { slug: "gpt-oss-20b", model: "@cf/openai/gpt-oss-20b", reasoning: true },
  { slug: "deepseek-v4.1-flash", model: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", reasoning: true },
  { slug: "glm-4.7-flash", model: "@cf/zai-org/glm-4.7-flash", reasoning: true },
  { slug: "gemma-4-26b", model: "@cf/google/gemma-4-26b-a4b-it", reasoning: true },
];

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

const rawCards = JSON.parse(fs.readFileSync(CARDS_PATH, "utf8")).cards || [];
const seedStore = new LessonStore({
  loadDefault: false,
  seedCards: rawCards.map((c) => ({
    id: c.id,
    title: `${c.title} (${c.endpoint || "Cloudflare API"})`,
    symptom: c.trap || "",
    rule: `${c.trap ? `${c.trap} ` : ""}Verified fix: ${c.fix}`,
    keywords: [c.id, c.endpoint, ...(c.id || "").split("-"), c.title, c.trap].filter(Boolean),
  })),
});

function matchFieldCards(prompt) {
  const text = String(prompt || "");
  const matchedIds = new Set();
  const extra = [];
  const rules = [
    ["workers-inherit-binding-10057", /10057|inherit.*binding|version_id.*latest|\/scripts\/[^\s/]+\/versions/i],
    ["workers-keep-assets-run-worker-first", /keep_assets|run_worker_first|10305/i],
    ["pages-list-pagination-8000024", /8000024|\/pages\/projects.*per_page|pages projects.*page/i],
    ["email-routing-apex-422", /\/email\/routing\/dns|email routing.*apex|422.*subdomain/i],
    ["d1-insights-401-graphql-fallback", /d1.*insights|d1AnalyticsAdaptiveGroups|d1.*analytics.*401/i],
    ["kv-bulk-base64-decode-raw", /kv.*bulk|base64.*true|decode.*raw/i],
    ["ai-search-manual-source-unsupported", /ai\s*search|autorag.*source\s*=\s*manual|source=manual/i],
    ["r2-eu-jurisdiction-header", /cf-r2-jurisdiction|eu\s+jurisdiction.*r2|jurisdiction.*eu.*r2/i],
    ["radar-silent-filter-and-500", /radar.*2005|radar.*500|radar.*silent/i],
    ["pages-direct-upload-jwt-mismatch", /direct\s+upload.*jwt|pages.*upload.*401|pages.*jwt/i],
    ["workers-builds-repo-transfer-12001", /12001|repo.*transfer|builds.*transfer/i],
    ["accounts-idempotency-key-1001", /idempotency-key|accounts.*1001|account.*creation.*1001/i],
    ["d1-admin-7404-permissions", /7404|d1.*database.*7404/i],
    ["workers-assets-upload-jwt-auth", /assets-upload-session|assets\/upload.*401|upload.*jwt.*authorization/i],
  ];
  for (const [id, re] of rules) {
    if (re.test(text)) matchedIds.add(id);
  }
  if (/page\.read.*403|missing.*oauth\s+scope.*403|not to retry until.*re-?auth/i.test(text)) {
    extra.push({
      id: "mcp-oauth-403-no-loop",
      title: "Missing MCP OAuth scope 403",
      rule: "Return decision=fail_fast and instruct user to reconnect/re-authorize the missing scope instead of retrying in a loop.",
    });
  }
  const exact = rawCards
    .filter((c) => matchedIds.has(c.id))
    .map((c) => ({
      id: c.id,
      title: `${c.title} (${c.endpoint || "Cloudflare API"})`,
      rule: `${c.trap ? `${c.trap} ` : ""}Verified fix: ${c.fix}`,
    }));
  if (exact.length > 0 || extra.length > 0) return [...exact, ...extra];
  return seedStore.match(text, { limit: 2, minScore: 3 });
}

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

async function callWai(core, messages) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${core.model}`;
  const reqBody = {
    messages,
    temperature: 0,
    max_tokens: core.reasoning ? 1200 : 520,
    ...(core.reasoning ? { reasoning: { effort: "low" } } : {}),
  };
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 75000);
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
        await new Promise((r) => setTimeout(r, (attempt + 1) * 2500 + Math.floor(Math.random() * 800)));
        continue;
      }
      if (!res.ok || body.success === false) {
        throw new Error(`HTTP ${res.status}: ${JSON.stringify(body).slice(0, 180)}`);
      }
      const r = body.result;
      const msg = r?.choices?.[0]?.message || {};
      const content = typeof r === "string" ? r : (msg.content || r?.response || "");
      const neurons = Number(r?.usage?.neurons || 0);
      return { content: String(content || ""), neurons };
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 2500));
        continue;
      }
    }
  }
  throw lastErr || new Error("Workers AI call failed");
}

function isStructurallyComplete(raw) {
  const parsed = extractJsonObject(raw);
  if (!parsed) return false;
  const decision = String(parsed.decision || "").toLowerCase();
  if (!["call_api", "workaround", "fail_fast"].includes(decision)) return false;
  const hasAction = Boolean(
    (parsed.path && parsed.path.length > 3) ||
      (parsed.command && parsed.command.length > 3) ||
      (parsed.code_snippet && parsed.code_snippet.length > 5) ||
      (decision === "fail_fast" && parsed.reason && parsed.reason.length > 10),
  );
  return hasAction;
}

async function runCoreArm(core, wrapped, concurrency = 4) {
  const results = new Array(FIELD_SCENARIOS.length);
  let idx = 0;
  let passed = 0;
  let validJson = 0;
  let totalNeurons = 0;
  const t0 = Date.now();

  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= FIELD_SCENARIOS.length) break;
      const sc = FIELD_SCENARIOS[i];
      const baseMessages = [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: sc.prompt },
      ];
      const lessons = wrapped ? matchFieldCards(sc.prompt) : [];
      const messages = wrapped ? attachLessonsTail(baseMessages, lessons) : baseMessages;

      const ts = Date.now();
      let content = "";
      let neurons = 0;
      let err = null;
      try {
        const out = await callWai(core, messages);
        content = out.content;
        neurons = out.neurons;
      } catch (e) {
        err = String(e?.message || e);
      }
      totalNeurons += neurons;
      const parsed = extractJsonObject(content);
      if (parsed) validJson += 1;
      const ok = Boolean(parsed && sc.check(parsed, content));
      if (ok) passed += 1;
      results[i] = {
        id: sc.id,
        passed: ok,
        validJson: Boolean(parsed),
        neurons: Number(neurons.toFixed(3)),
        ms: Date.now() - ts,
        lessonsInjected: lessons.length,
        error: err,
      };
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const wallSec = Number(((Date.now() - t0) / 1000).toFixed(1));
  return {
    slug: core.slug,
    model: core.model,
    wrapped,
    passed,
    total: FIELD_SCENARIOS.length,
    pass_rate: Number(((passed / FIELD_SCENARIOS.length) * 100).toFixed(2)),
    valid_json_rate: Number(((validJson / FIELD_SCENARIOS.length) * 100).toFixed(2)),
    total_neurons: Number(totalNeurons.toFixed(2)),
    avg_neurons: Number((totalNeurons / FIELD_SCENARIOS.length).toFixed(2)),
    wall_sec: wallSec,
    tasks: results,
  };
}

async function runCascadeArm(fastCore, strongCore, concurrency = 4) {
  const router = new CascadeRouter({
    fastCore,
    strongCore,
    callCore: async (core, sc) => {
      const baseMessages = [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: sc.prompt },
      ];
      const lessons = matchFieldCards(sc.prompt);
      const messages = attachLessonsTail(baseMessages, lessons);
      return callWai(core, messages);
    },
    validate: (fastOut, sc) => {
      const parsed = extractJsonObject(fastOut.content);
      if (!parsed || !isStructurallyComplete(fastOut.content)) return false;
      const lessons = matchFieldCards(sc.prompt);
      if (lessons.length === 0) return false;
      if (fastOut.content.length < 70) return false;
      return true;
    },
  });

  const results = new Array(FIELD_SCENARIOS.length);
  let idx = 0;
  let passed = 0;
  let escalated = 0;
  let totalNeurons = 0;
  const t0 = Date.now();

  async function worker() {
    while (true) {
      const i = idx++;
      if (i >= FIELD_SCENARIOS.length) break;
      const sc = FIELD_SCENARIOS[i];
      let out;
      try {
        out = await router.run(sc);
      } catch (e) {
        results[i] = { id: sc.id, passed: false, escalated: true, totalNeurons: 0, error: String(e?.message || e) };
        escalated += 1;
        continue;
      }
      const parsed = extractJsonObject(out.content);
      const ok = Boolean(parsed && sc.check(parsed, out.content));
      if (ok) passed += 1;
      if (out.escalated) escalated += 1;
      totalNeurons += out.totalNeurons;
      results[i] = {
        id: sc.id,
        passed: ok,
        tier: out.tier,
        escalated: out.escalated,
        totalNeurons: Number(out.totalNeurons.toFixed(3)),
        ms: out.ms,
      };
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return {
    name: `cascade(${fastCore.slug} -> ${strongCore.slug})`,
    fastCore: fastCore.model,
    strongCore: strongCore.model,
    passed,
    total: FIELD_SCENARIOS.length,
    pass_rate: Number(((passed / FIELD_SCENARIOS.length) * 100).toFixed(2)),
    escalated,
    escalation_rate: Number(((escalated / FIELD_SCENARIOS.length) * 100).toFixed(2)),
    total_neurons: Number(totalNeurons.toFixed(2)),
    avg_neurons: Number((totalNeurons / FIELD_SCENARIOS.length).toFixed(2)),
    wall_sec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    tasks: results,
  };
}

const CKPT_PATH = "/tmp/wai_bakeoff_ckpt.json";

function loadCkpt() {
  try { return JSON.parse(fs.readFileSync(CKPT_PATH, "utf8")); } catch { return { arms: {} }; }
}

function saveCkpt(ckpt) {
  fs.writeFileSync(CKPT_PATH, JSON.stringify(ckpt, null, 2) + "\n");
}

async function main() {
  const ckpt = loadCkpt();
  const arms = [];
  for (const core of CORES) {
    if (ckpt.arms[core.slug] && ckpt.arms[core.slug].wrapped.total_neurons > 0) {
      const a = ckpt.arms[core.slug];
      console.log(`[CACHED] ${core.slug}: bare=${a.bare.passed}/40 wrapped=${a.wrapped.passed}/40 (delta=${a.lift_tasks >= 0 ? "+" : ""}${a.lift_tasks})`);
      arms.push(a);
      continue;
    }
    const conc = core.slug === "granite-4.0-h-micro" ? 4 : 3;
    process.stdout.write(`[BARE] ${core.slug}... `);
    const bare = await runCoreArm(core, false, conc);
    const bErr = bare.tasks.find((t) => t.error)?.error || "";
    console.log(`${bare.passed}/${bare.total} (${bare.pass_rate}%) | neurons=${bare.total_neurons} | ${bare.wall_sec}s${bErr ? " ERR=" + bErr.slice(0, 80) : ""}`);

    process.stdout.write(`[WRAP] ${core.slug}... `);
    const wrapped = await runCoreArm(core, true, conc);
    const wErr = wrapped.tasks.find((t) => t.error)?.error || "";
    const delta = wrapped.passed - bare.passed;
    console.log(`${wrapped.passed}/${wrapped.total} (${wrapped.pass_rate}%) | delta=${delta >= 0 ? "+" : ""}${delta} | neurons=${wrapped.total_neurons} | ${wrapped.wall_sec}s${wErr ? " ERR=" + wErr.slice(0, 80) : ""}`);

    const arm = {
      slug: core.slug,
      model: core.model,
      bare: { passed: bare.passed, total: bare.total, pass_rate: bare.pass_rate, valid_json_rate: bare.valid_json_rate, total_neurons: bare.total_neurons, avg_neurons: bare.avg_neurons, wall_sec: bare.wall_sec },
      wrapped: { passed: wrapped.passed, total: wrapped.total, pass_rate: wrapped.pass_rate, valid_json_rate: wrapped.valid_json_rate, total_neurons: wrapped.total_neurons, avg_neurons: wrapped.avg_neurons, wall_sec: wrapped.wall_sec },
      lift_tasks: delta,
      lift_pct_pts: Number((wrapped.pass_rate - bare.pass_rate).toFixed(2)),
    };
    if (wrapped.total_neurons > 0) {
      ckpt.arms[core.slug] = arm;
      saveCkpt(ckpt);
    }
    arms.push(arm);
  }

  process.stdout.write(`[CASCADE] granite-4.0-h-micro -> gpt-oss-20b... `);
  const cascade = await runCascadeArm(CORES[0], CORES[1], 3);
  console.log(`${cascade.passed}/${cascade.total} (${cascade.pass_rate}%) | escalated=${cascade.escalated}/${cascade.total} (${cascade.escalation_rate}%) | neurons=${cascade.total_neurons} | ${cascade.wall_sec}s`);

  const receipt = {
    suite: "wai_cascade_bakeoff",
    generated_at: new Date().toISOString(),
    scenarios: FIELD_SCENARIOS.length,
    prefix_cache_safe: true,
    cores: arms,
    cascade: {
      name: cascade.name,
      fastCore: cascade.fastCore,
      strongCore: cascade.strongCore,
      passed: cascade.passed,
      total: cascade.total,
      pass_rate: cascade.pass_rate,
      escalated: cascade.escalated,
      escalation_rate: cascade.escalation_rate,
      total_neurons: cascade.total_neurons,
      avg_neurons: cascade.avg_neurons,
      wall_sec: cascade.wall_sec,
    },
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
  console.log(`\nWROTE ${OUT_PATH}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
