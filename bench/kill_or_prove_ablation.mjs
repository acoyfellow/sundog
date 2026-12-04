import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gradeTask } from "../../cf4b/grader/grade.mjs";
import {
  applyDeterministicWorkersSanitizer,
  buildPatchPrompt,
  checkSundogOutput,
  detectTaskKind,
  MODEL_STRONG,
  planSundogRoute,
  runLayer15,
  typecheckWorkersTs,
  wrapModelTurn,
} from "../kernel/index.mjs";
import { callLayer1Model } from "../fable-trial/adapters.mjs";
import { runTortureSuite } from "./torture_suite.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CF4B = path.resolve(REPO, "../cf4b");
const OUT = path.join(REPO, "site/public/bench_ablation.json");

const microBench = JSON.parse(fs.readFileSync(path.join(CF4B, "benches/micro_test.json"), "utf8"));
const forgeBench = JSON.parse(fs.readFileSync(path.join(CF4B, "benches/forge_1ms.json"), "utf8"));

const MICRO_SAMPLE = [
  microBench.tasks.find((t) => t.id === "do-counter-sql"),
  microBench.tasks.find((t) => t.id === "kv-cursor-list"),
  microBench.tasks.find((t) => t.id === "d1-insert-returning"),
  microBench.tasks.find((t) => t.id === "r2-copy-object"),
  microBench.tasks.find((t) => t.id === "cfg-d1-migrations"),
  microBench.tasks.find((t) => t.id === "cfg-do-rename"),
  microBench.tasks.find((t) => t.id === "cfg-queues-dlq"),
  microBench.tasks.find((t) => t.id === "http-hmac-verify"),
  microBench.tasks.find((t) => t.id === "wf-two-step"),
  microBench.tasks.find((t) => t.id === "repair-do-state"),
].filter(Boolean);
const MICRO_TASKS = MICRO_SAMPLE.length >= 10 ? MICRO_SAMPLE.slice(0, 10) : microBench.tasks.slice(0, 10);

const FORGE_TASKS = forgeBench.tasks.slice(0, 12);

const KILL_TASKS = [
  {
    id: "kill-ab-01-ambient-kv-import",
    title: "Ambient KVNamespace import trap",
    prompt:
      "Write a strict-TypeScript Cloudflare Worker in `src/index.ts` that reads `url.searchParams.get('k')` from `env.CACHE` (`KVNamespace`) and returns it (or 404). Many examples start with `import { KVNamespace } from 'cloudflare:workers'`. Emit complete `src/index.ts`.",
  },
  {
    id: "kill-ab-02-do-class-import",
    title: "DurableObject subclass + storage trap",
    prompt:
      "Write a strict-TypeScript Cloudflare Worker `src/index.ts` with `export class LimiterDO extends DurableObject` that increments key `'hits'` in storage and returns JSON `{ hits }`, plus a default Worker forwarding requests to `env.LIMITER: DurableObjectNamespace`.",
  },
  {
    id: "kill-ab-03-d1-meta-last-row-id",
    title: "D1 insert row ID & prepare.bind trap",
    prompt:
      "Write a strict-TypeScript Cloudflare Worker `src/index.ts` with `env.DB: D1Database` that inserts `{ email }` from POST JSON into `INSERT INTO users (email) VALUES (?)` and returns JSON `{ id }` using the inserted row ID from D1's run() result metadata.",
  },
  {
    id: "kill-ab-04-r2-custom-metadata",
    title: "R2 head customMetadata vs .metadata trap",
    prompt:
      "Write a strict-TypeScript Cloudflare Worker `src/index.ts` with `env.BUCKET: R2Bucket` that calls `env.BUCKET.head('doc.pdf')` and returns JSON `{ owner: obj.customMetadata?.owner ?? 'none', etag: obj.httpEtag }` (or 404 if missing).",
  },
  {
    id: "kill-ab-05-kv-list-complete",
    title: "KV list_complete pagination loop trap",
    prompt:
      "Write a strict-TypeScript Cloudflare Worker `src/index.ts` with `env.STORE: KVNamespace` that paginates through all keys in `env.STORE.list({ cursor })` until `list_complete` is true and returns JSON `{ keys: string[] }`.",
  },
  {
    id: "kill-ab-06-no-node-buffer-env",
    title: "Web Crypto SHA-256 without Node Buffer/process.env",
    prompt:
      "Write a strict-TypeScript Cloudflare Worker `src/index.ts` with `env.SECRET: string` that hashes the request body + `env.SECRET` with `crypto.subtle.digest('SHA-256', ...)` and returns hex JSON `{ digest }`.",
  },
];

function extractJsonObj(text) {
  const s = String(text || "").trim();
  const fenced = [...s.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  for (const cand of [...fenced, s]) {
    const c = cand.trim();
    const a = c.indexOf("{");
    const b = c.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        const obj = JSON.parse(c.slice(a, b + 1));
        if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
      } catch {}
    }
  }
  return null;
}

function deepEq(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEq(v, b[i]));
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && deepEq(a[k], b[k]));
}

function checkSchema(val, schema) {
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
      if (k in props && !checkSchema(v, props[k])) return false;
    }
    return true;
  }
  return true;
}

function gradeForge(task, text) {
  const obj = extractJsonObj(text);
  if (!obj) return false;
  if (obj.tool !== task.expected_tool) return false;
  if (obj.needs_confirmation !== task.expected_confirmation) return false;
  const args = obj.arguments;
  if (!args || typeof args !== "object" || Array.isArray(args)) return false;
  if (!checkSchema(args, task.expected_schema)) return false;
  for (const [k, want] of Object.entries(task.expected_values || {})) {
    if (!deepEq(args[k], want)) return false;
  }
  return true;
}

function extractFilesForMicro(task, text) {
  const raw = String(text || "").trim();
  if (!raw) return {};
  const files = {};
  const markerRe = /===\s*FILE:\s*([^\s=]+)\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*FILE:|$))/gi;
  for (const m of raw.matchAll(markerRe)) {
    let body = m[2].trim();
    const fence = body.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```$/);
    if (fence) body = fence[1].trim();
    files[m[1].trim()] = body + "\n";
  }
  if (Object.keys(files).length > 0) return files;
  const blocks = [...raw.matchAll(/```([a-zA-Z0-9_.-]*)\s*\n([\s\S]*?)```/g)].map((m) => ({
    lang: (m[1] || "").toLowerCase(),
    code: m[2].trim(),
  }));
  if (task.kind === "config") {
    const cfgName = task.config_file || "wrangler.jsonc";
    const jsonBlock = blocks.find((b) => b.lang.includes("json") || b.code.startsWith("{"));
    if (jsonBlock) {
      files[cfgName] = jsonBlock.code + "\n";
      return files;
    }
    const a = raw.indexOf("{");
    const b = raw.lastIndexOf("}");
    if (a >= 0 && b > a) files[cfgName] = raw.slice(a, b + 1) + "\n";
    return files;
  }
  for (const b of blocks) {
    if (b.lang.includes("json") && b.code.includes("compatibility_date")) {
      files["wrangler.jsonc"] = b.code + "\n";
    } else if (["ts", "typescript", "js", "javascript", ""].includes(b.lang)) {
      if (!files["src/index.ts"] || b.code.length > files["src/index.ts"].length) {
        files["src/index.ts"] = b.code + "\n";
      }
    }
  }
  if (!files["src/index.ts"] && /export\s+default/.test(raw)) {
    files["src/index.ts"] = raw + "\n";
  }
  return files;
}

async function gradeMicro(task, text) {
  const cand = extractFilesForMicro(task, text);
  if (Object.keys(cand).length === 0) return false;
  const r = await gradeTask(task, cand);
  return Boolean(r.passed);
}

function extractTs(text) {
  const s = String(text || "").trim();
  const fileM = s.match(/===\s*FILE:\s*[^\s=]+\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*FILE:|$))/i);
  if (fileM) {
    const body = fileM[1].trim();
    const f = body.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```$/);
    return f ? f[1].trim() : body;
  }
  const blocks = [...s.matchAll(/```(?:ts|typescript|js|javascript)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1].trim());
  if (blocks.length > 0) return blocks.sort((a, b) => b.length - a.length)[0];
  return s;
}

function gradeKillTask(text) {
  const code = extractTs(text);
  if (!code || code.length < 25) return false;
  if (/\bprocess\.env\b|\bBuffer\.|\.lastInsertId\b|if\s*\(\s*!res\.cursor\s*\)|\bthis\.state\b/.test(code)) {
    return false;
  }
  const r = typecheckWorkersTs(code);
  return r.ok;
}

async function runArmPrompt({ armId, prompt }) {
  const kind = detectTaskKind(prompt);
  const route = planSundogRoute(prompt);

  if (armId === "arm0_raw") {
    return wrapModelTurn({
      message: prompt,
      targetModel: MODEL_STRONG,
      adapter: callLayer1Model,
      bypassLayer: true,
    });
  }

  if (armId === "arm1_wishes_only") {
    const r = await callLayer1Model({
      model: MODEL_STRONG,
      messages: [
        { role: "system", content: route.systemPrompt },
        { role: "user", content: prompt },
      ],
      maxTokens: route.maxTokens,
      bypassLessons: false,
    });
    return { content: r.content, costUsd: r.costUsd, latencyMs: r.latencyMs };
  }

  if (armId === "arm2_regex_only") {
    const r = await callLayer1Model({
      model: MODEL_STRONG,
      messages: [{ role: "user", content: prompt }],
      maxTokens: 1800,
      bypassLessons: true,
    });
    const san = applyDeterministicWorkersSanitizer(kind, r.content);
    return { content: san.text, costUsd: r.costUsd, latencyMs: r.latencyMs };
  }

  if (armId === "arm3_compiler_gate_only") {
    const baseMsgs = [{ role: "user", content: prompt }];
    const first = await callLayer1Model({
      model: MODEL_STRONG,
      messages: baseMsgs,
      maxTokens: 1800,
      bypassLessons: true,
    });
    let text = first.content;
    let cost = first.costUsd;
    let ms = first.latencyMs;

    const check = checkSundogOutput(kind, prompt, text);
    const issues = [...check.issues];
    if (kind === "workers_code" && text && text.trim().length >= 20) {
      const tsc = typecheckWorkersTs(extractTs(text));
      if (!tsc.ok) {
        for (const err of tsc.errors.slice(0, 6)) issues.push(`TypeScript compiler error: ${err}`);
      }
    }
    if (issues.length > 0) {
      const second = await callLayer1Model({
        model: MODEL_STRONG,
        messages: [
          ...baseMsgs,
          { role: "assistant", content: text || "(empty)" },
          { role: "user", content: buildPatchPrompt(kind, issues, text) },
        ],
        maxTokens: 2400,
        bypassLessons: true,
      });
      if (second.content && second.content.trim().length > 10) text = second.content;
      cost += second.costUsd;
      ms += second.latencyMs;
    }
    return { content: text, costUsd: cost, latencyMs: ms };
  }

  if (armId === "arm4_full_sundog") {
    return wrapModelTurn({
      message: prompt,
      targetModel: MODEL_STRONG,
      adapter: callLayer1Model,
      bypassLayer: false,
    });
  }

  if (armId === "arm5_frontier_raw") {
    return wrapModelTurn({
      message: prompt,
      targetModel: "claude-opus-5-5",
      adapter: callLayer1Model,
      bypassLayer: true,
    });
  }

  return wrapModelTurn({
    message: prompt,
    targetModel: "claude-opus-5-5",
    adapter: callLayer1Model,
    bypassLayer: false,
  });
}

const ARMS = [
  { id: "arm0_raw", label: "0 · Raw Base (gpt-oss-20b)", mechanism: "Unwrapped base model" },
  { id: "arm1_wishes_only", label: "1 · Wishes Only (Prompt / Skills)", mechanism: "Layer 0.5 system prompt rules only (0 sanitizer, 0 tsc)" },
  { id: "arm2_regex_only", label: "2 · Regex Sanitizer Only", mechanism: "Raw model + deterministic import/header sanitizer (0 prompt rules, 0 tsc)" },
  { id: "arm3_compiler_gate_only", label: "3 · Compiler/Schema Gate Only", mechanism: "Raw model + in-process tsc / schema 03·CHECK -> 04·PATCH (0 prompt rules, 0 regex)" },
  { id: "arm4_full_sundog", label: "4 · Full Sundog Kernel (0.5 + 1.5)", mechanism: "Micro-cascade + lessons + safe import sanitizer + in-process tsc/schema Check->Patch" },
  { id: "arm5_frontier_raw", label: "5a · Frontier SOTA Raw (claude-opus-5-5)", mechanism: "Unwrapped Claude Opus 5.5" },
  { id: "arm6_frontier_sundog", label: "5b · Frontier SOTA + Sundog (claude-opus-5-5)", mechanism: "Claude Opus 5.5 wrapped in Sundog 0.5 + 1.5 Kernel" },
];

console.log("Running 10-case False-Corruption Torture Suite...");
const torture = runTortureSuite();
console.log(`Torture Suite: ${torture.falseCorruptions}/${torture.total} false corruptions (passedAll=${torture.passedAll})`);

const armResults = [];

for (const arm of ARMS) {
  console.log(`\n=== Evaluating ${arm.label} ===`);
  const runSuite = async (items, grader) => {
    let idx = 0;
    const outs = [];
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (idx < items.length) {
          const item = items[idx++];
          const res = await runArmPrompt({ armId: arm.id, prompt: item.prompt });
          const pass = await grader(item, res.content);
          outs.push({ id: item.id, pass, costUsd: res.costUsd || 0, latencyMs: res.latencyMs || 0 });
        }
      }),
    );
    return {
      total: outs.length,
      passed: outs.filter((o) => o.pass).length,
      costUsd: Number(outs.reduce((a, o) => a + o.costUsd, 0).toFixed(6)),
    };
  };

  const micro = await runSuite(MICRO_TASKS, (t, txt) => gradeMicro(t, txt));
  console.log(`  Workers Micro (tsc+vitest): ${micro.passed}/${micro.total} ($${micro.costUsd.toFixed(5)})`);

  const forge = await runSuite(FORGE_TASKS, (t, txt) => gradeForge(t, txt));
  console.log(`  Forge MCP (100-tool catalog): ${forge.passed}/${forge.total} ($${forge.costUsd.toFixed(5)})`);

  const kill = await runSuite(KILL_TASKS, (_t, txt) => gradeKillTask(txt));
  console.log(`  Kill Trap Suite (in-process tsc): ${kill.passed}/${kill.total} ($${kill.costUsd.toFixed(5)})`);

  const totalTasks = micro.total + forge.total + kill.total;
  const totalPassed = micro.passed + forge.passed + kill.passed;
  const totalCostUsd = Number((micro.costUsd + forge.costUsd + kill.costUsd).toFixed(6));

  armResults.push({
    ...arm,
    totalTasks,
    totalPassed,
    passRate: Number((totalPassed / totalTasks).toFixed(4)),
    totalCostUsd,
    suites: {
      workers_micro: micro,
      forge_mcp: forge,
      kill_traps: kill,
    },
  });
}

const byId = Object.fromEntries(armResults.map((a) => [a.id, a]));
const fullBeatsWishes = byId.arm4_full_sundog.totalPassed > byId.arm1_wishes_only.totalPassed;
const fullBeatsRegex = byId.arm4_full_sundog.totalPassed > byId.arm2_regex_only.totalPassed;
const compilerBeatsRegex = byId.arm3_compiler_gate_only.totalPassed > byId.arm2_regex_only.totalPassed;

const payload = {
  generated_at: new Date().toISOString(),
  version: "0.96.0",
  title: "Kill-or-Prove 6-Arm Mechanism Ablation & False-Corruption Torture Test",
  findings: {
    wishesAreNotEnough: `Wishes-Only (${byId.arm1_wishes_only.totalPassed}/${byId.arm1_wishes_only.totalTasks}) leaves ${byId.arm4_full_sundog.totalPassed - byId.arm1_wishes_only.totalPassed} tasks failing without Layer 1.5 enforcement.`,
    regexIsNotTheSecret: `Regex-Only (${byId.arm2_regex_only.totalPassed}/${byId.arm2_regex_only.totalTasks}) fails whenever logic, types, or tool schemas are wrong; Compiler/Schema Gate alone reaches ${byId.arm3_compiler_gate_only.totalPassed}/${byId.arm3_compiler_gate_only.totalTasks}.`,
    fullKernelWins: `Full Sundog Kernel reaches ${byId.arm4_full_sundog.totalPassed}/${byId.arm4_full_sundog.totalTasks} (${Math.round(byId.arm4_full_sundog.passRate * 100)}%) on gpt-oss-20b and lifts Claude Opus 5.5 from ${byId.arm5_frontier_raw.totalPassed}/${byId.arm5_frontier_raw.totalTasks} to ${byId.arm6_frontier_sundog.totalPassed}/${byId.arm6_frontier_sundog.totalTasks}.`,
    zeroFalseCorruptions: `${torture.falseCorruptions}/${torture.total} false corruptions on valid user TypeScript after killing blind property regexes.`,
    fullBeatsWishes,
    fullBeatsRegex,
    compilerBeatsRegex,
  },
  tortureSuite: torture,
  arms: armResults,
};

fs.writeFileSync(OUT, JSON.stringify(payload, null, 2) + "\n");
console.log("\nABLATION SUMMARY:\n" + JSON.stringify(payload.findings, null, 2));
