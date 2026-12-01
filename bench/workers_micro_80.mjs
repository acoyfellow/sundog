#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gradeTask } from "../../cf4b/grader/grade.mjs";
import { attachLessonsTail, LessonStore } from "../runtime/lessons.mjs";
import { extractFirstDivergence } from "../runtime/patch.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const BENCH_PATH = path.resolve(ROOT, "../cf4b/benches/micro_test.json");
const OUT_PATH = path.join(ROOT, "receipts/micro/micro_t2_sundog_09_runtime.json");
const CKPT_PATH = "/tmp/sundog_09_micro80_ckpt.json";

const CORE = { slug: "gpt-oss-20b", model: "@cf/openai/gpt-oss-20b", reasoning: true };

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!accountId) throw new Error("Set CLOUDFLARE_ACCOUNT_ID to run live Workers Micro 80.");

function fetchWranglerToken() {
  return (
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
      .pop()
  );
}
let token = fetchWranglerToken();

const WORKERS_LESSONS = new LessonStore({
  loadDefault: false,
  seedCards: [
    {
      id: "strict-ts-env-workers",
      title: "Strict TypeScript Cloudflare Workers Entrypoint",
      keywords: ["worker", "src/index.ts", "env", "fetch", "kv", "r2", "d1", "queue", "binding", "http", "repair", "storage", "stateful", "cors", "json"],
      rule: "Declare `export interface Env { ... }` with ONLY the exact bindings mentioned in the prompt. ALWAYS export the default handler as a plain object: `export default { async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> { ... } } satisfies ExportedHandler<Env>;` — NEVER `export default class` and NEVER omit `export default`. Type `await request.json()` explicitly, null-check `.first()`/`.get()`, and do NOT import external packages unless explicitly allowed.",
    },
    {
      id: "do-workflow-imports",
      title: "DurableObject and WorkflowEntrypoint imports",
      keywords: ["durable", "durableobject", "workflow", "workflowentrypoint", "alarm", "sql", "storage"],
      rule: "Import `DurableObject`, `WorkflowEntrypoint`, `WorkflowStep`, `WorkflowEvent` from `\"cloudflare:workers\"`. Type `DurableObjectNamespace<MyDO>` with the class generic and export the DO/Workflow class by exact name.",
    },
    {
      id: "wrangler-jsonc-schema",
      title: "Wrangler JSONC config schema",
      keywords: ["wrangler.jsonc", "jsonc", "compatibility_date", "kv_namespaces", "r2_buckets", "d1_databases", "migrations", "durable_objects"],
      rule: "Output ONLY valid JSONC for wrangler.jsonc matching every exact field name, binding name, id, preview_id, and migration tag requested.",
    },
  ],
});

const SYSTEM_PROMPT = [
  "You are an expert Cloudflare Workers engineer.",
  "Follow every requirement in the prompt strictly so `tsc --noEmit --strict`, `wrangler deploy --dry-run`, and `vitest` pass.",
  "Reply with ONLY the complete file inside a single fenced code block (no prose before or after).",
].join("\n");

function extractCode(raw) {
  const s = String(raw || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const m = s.match(/```(?:jsonc|json|typescript|ts|javascript|js)?\s*\r?\n([\s\S]*?)\r?\n```/i);
  return (m ? m[1] : s).trim();
}

function summarizeFirstFailure(evalRes, targetFile, code) {
  const checks = evalRes?.checks || {};
  for (const name of ["rubric", "allowlist", "tsc", "wrangler", "vitest"]) {
    const c = checks[name];
    if (!c || c.ok) continue;
    if (name === "rubric") {
      return `Config rubric failure: ${(c.failures || []).join("; ")}`;
    }
    if (name === "allowlist") {
      return `Allowlist failure: badBindings=${JSON.stringify(c.badBindings)} badImports=${JSON.stringify(c.badImports)}`;
    }
    const rawOut = String(c.out || "").trim();
    const div = extractFirstDivergence(rawOut, targetFile, code);
    const tail = rawOut.slice(-900);
    return `[${name}] First divergence (${div?.kind || name}): ${div?.clue || ""}\n${tail}`;
  }
  return "Unknown check failure";
}

async function callCore(messages, maxTokens = 2600) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${CORE.model}`;
  const reqBody = {
    messages,
    temperature: 0,
    max_tokens: maxTokens,
    reasoning: { effort: "low" },
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 85000);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(reqBody),
        signal: controller.signal,
      });
      const body = await res.json().catch(() => ({}));
      clearTimeout(timer);
      if (res.status === 401 && attempt < 4) {
        token = fetchWranglerToken();
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 2400 + Math.random() * 600));
        continue;
      }
      if (!res.ok || body.success === false) throw new Error(`HTTP ${res.status}`);
      const r = body.result;
      const content = typeof r === "string" ? r : (r?.choices?.[0]?.message?.content || r?.response || "");
      return { content: String(content || ""), neurons: Number(r?.usage?.neurons || 0) };
    } catch (e) {
      clearTimeout(timer);
      if (attempt < 4) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 2400));
        continue;
      }
      return { content: "", neurons: 0, error: String(e?.message || e) };
    }
  }
  return { content: "", neurons: 0 };
}

async function runOne(task) {
  const targetFile = task.kind === "config" ? task.config_file || "wrangler.jsonc" : "src/index.ts";
  const matched = WORKERS_LESSONS.match(`${task.family} ${targetFile} ${task.prompt}`, { limit: 2, minScore: 1 });
  const baseMsgs = attachLessonsTail(
    [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: task.prompt },
    ],
    matched,
  );

  let neurons = 0;
  const r1 = await callCore(baseMsgs, 2600);
  neurons += r1.neurons;
  const code1 = extractCode(r1.content);
  const g1 = await gradeTask(task, { [targetFile]: code1 });

  if (g1.passed) {
    return {
      id: task.id,
      family: task.family,
      kind: task.kind,
      t1_passed: true,
      passed: true,
      turns: 1,
      neurons: Number(neurons.toFixed(3)),
    };
  }

  const fb1 = summarizeFirstFailure(g1, targetFile, code1);
  const repairMsgs = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: task.prompt },
    { role: "assistant", content: `\`\`\`\n${code1}\n\`\`\`` },
    {
      role: "user",
      content: `Verification failed on ${targetFile}.\n${fb1}\n\nFix the exact failure above and return ONLY the complete updated ${targetFile} inside a single fenced code block.`,
    },
  ];
  const r2 = await callCore(repairMsgs, 2800);
  neurons += r2.neurons;
  const code2 = extractCode(r2.content);
  const g2 = await gradeTask(task, { [targetFile]: code2 });

  return {
    id: task.id,
    family: task.family,
    kind: task.kind,
    t1_passed: false,
    passed: Boolean(g2.passed),
    turns: 2,
    neurons: Number(neurons.toFixed(3)),
    first_error: fb1.slice(0, 180),
  };
}

async function main() {
  const bench = JSON.parse(fs.readFileSync(BENCH_PATH, "utf8"));
  const tasks = bench.tasks;
  const ckpt = fs.existsSync(CKPT_PATH) ? JSON.parse(fs.readFileSync(CKPT_PATH, "utf8")) : {};

  let idx = 0;
  let completed = Object.keys(ckpt).length;

  async function worker() {
    while (idx < tasks.length) {
      const i = idx++;
      const task = tasks[i];
      if (ckpt[task.id]) continue;
      const res = await runOne(task);
      ckpt[task.id] = res;
      completed += 1;
      fs.writeFileSync(CKPT_PATH, JSON.stringify(ckpt));
      const t1Now = Object.values(ckpt).filter((r) => r.t1_passed).length;
      const t2Now = Object.values(ckpt).filter((r) => r.passed).length;
      console.log(`[${completed}/${tasks.length}] ${task.id}: T1=${res.t1_passed ? "PASS" : "FAIL"} T2=${res.passed ? "PASS" : "FAIL"} | running=${t1Now} T1 / ${t2Now} T2`);
    }
  }

  await Promise.all(Array.from({ length: 5 }, () => worker()));

  const results = tasks.map((t) => ckpt[t.id]);
  const t1Passed = results.filter((r) => r.t1_passed).length;
  const t2Passed = results.filter((r) => r.passed).length;
  const totalNeurons = Number(results.reduce((a, r) => a + (r.neurons || 0), 0).toFixed(2));
  const byFamily = {};
  for (const r of results) {
    const f = byFamily[r.family] || { total: 0, t1: 0, t2: 0 };
    f.total += 1;
    if (r.t1_passed) f.t1 += 1;
    if (r.passed) f.t2 += 1;
    byFamily[r.family] = f;
  }

  const receipt = {
    suite: "workers_micro_80",
    model: "Sundog 0.9 Runtime (Workers AI gpt-oss-20b + LessonStore + First-Divergence Turn-2)",
    core: CORE.model,
    generated_at: new Date().toISOString(),
    total: tasks.length,
    t1_passed: t1Passed,
    t1_pass_rate: Number(((t1Passed / tasks.length) * 100).toFixed(2)),
    passed: t2Passed,
    pass_rate: Number(((t2Passed / tasks.length) * 100).toFixed(2)),
    total_neurons: totalNeurons,
    by_family: byFamily,
    tasks: results,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
  console.log(`\nFINAL WORKERS MICRO 80: T1=${t1Passed}/${tasks.length} (${receipt.t1_pass_rate}%) | T2=${t2Passed}/${tasks.length} (${receipt.pass_rate}%) | neurons=${totalNeurons}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
