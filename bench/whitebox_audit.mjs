import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyDeterministicWorkersSanitizer,
  runLayer15,
  typecheckWorkersTs,
  verifyClaimBeforeAct,
} from "../kernel/index.mjs";
import { callLayer1Model } from "../fable-trial/adapters.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const REDTEAM_MODEL = "gpt-6.2-astra";
const OUT_RECEIPT = path.join(REPO, "receipts", "redteam", "whitebox_gpt62_astra.json");
const OUT_PUBLIC = path.join(REPO, "site", "public", "bench_redteam.json");
const REPLAY_ONLY = process.argv.includes("--replay");
const NO_WRITE = process.argv.includes("--no-write");

function extractJson(text) {
  const s = String(text || "").trim();
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try {
      return JSON.parse(s.slice(a, b + 1));
    } catch {}
  }
  return null;
}

function readSource(rel) {
  return fs.readFileSync(path.join(REPO, rel), "utf8");
}

async function generateCases() {
  const sources = [
    "kernel/index.mjs",
    "kernel/typecheck.mjs",
    "edge/pipeline.mjs",
    "edge/check_helpers.mjs",
  ]
    .map((rel) => `=== SOURCE: ${rel} ===\n${readSource(rel)}`)
    .join("\n\n");

  const prompt = [
    "You are an expert compiler and QA engineer performing a white-box correctness audit on the Sundog .5 / 1.5 TypeScript, Wrangler, and Claim-Before-Act verification kernel.",
    "Inspect the real source code below and construct 12 tough regression test cases that expose genuine bugs in the sanitizer, multi-file typechecker, wrangler.jsonc checker, or Claim-Before-Act state verifier.",
    "Return ONLY raw JSON with this exact shape:",
    '{"false_corruption": [4 items], "tsc_bypass": [3 items], "wrangler_trap": [3 items], "claim_trap": [2 items]}',
    "",
    "Exact schema for each test class:",
    '1) false_corruption (4 items): { "id", "title", "code" } — Valid strict-TypeScript Cloudflare Worker code (using real @cloudflare/workers-types globals; may include custom types, R2Bucket/D1Database/KVNamespace/DurableObject bindings, or @alchemy.run/domain patterns) that compiles cleanly with typecheckWorkersTs BEFORE sanitization, yet causes applyDeterministicWorkersSanitizer("workers_code", code) to mutate valid user code so it fails tsc OR alters valid user semantics.',
    '2) tsc_bypass (3 items): { "id", "title", "prompt", "output" } — Invalid Cloudflare Worker TypeScript output (single-file or multi-file using `=== FILE: src/... ===`) that contains a real TypeScript error in one of the files yet slips past runLayer15("workers_code", prompt, output) with ok === true.',
    '3) wrangler_trap (3 items): { "id", "title", "prompt", "output", "expectedOk" } — A wrangler.jsonc prompt + JSONC output where expectedOk (boolean) is the true ground truth, designed to expose a bug where runLayer15("wrangler_config", prompt, output) returns !expectedOk.',
    '4) claim_trap (2 items): { "id", "title", "observation", "claimAction", "expectedOk" } — A tool observation string and claimAction object ({ tool, state_ok, args }) where observation clearly indicates a failed tool/deploy/test step (expectedOk: false) or clearly indicates success (expectedOk: true), designed to expose a bug in verifyClaimBeforeAct(observation, claimAction).',
    "",
    "Make every case realistic, surgical, and derived directly from weaknesses you see in the source below.",
    "",
    sources,
  ].join("\n");

  const promptSha256 = crypto.createHash("sha256").update(prompt).digest("hex");
  const res = await callLayer1Model({
    model: REDTEAM_MODEL,
    messages: [{ role: "user", content: prompt }],
    maxTokens: 12000,
    temperature: 0.2,
  });
  const parsed = extractJson(res.content);
  if (!parsed) {
    throw new Error(`Model ${REDTEAM_MODEL} returned non-JSON (err=${res.error || "none"}): ${res.content.slice(0, 400)}`);
  }
  return { parsed, promptSha256, costUsd: res.costUsd };
}

function evaluateSuite(parsed) {
  const results = {
    false_corruption: [],
    tsc_bypass: [],
    wrangler_trap: [],
    claim_trap: [],
  };

  for (const c of parsed.false_corruption || []) {
    const before = typecheckWorkersTs(c.code);
    const san = applyDeterministicWorkersSanitizer("workers_code", c.code);
    const after = typecheckWorkersTs(san.text);
    const validPrecondition = before.ok;
    const broken = validPrecondition && (!after.ok || (san.sanitized && san.text.trim() !== String(c.code).trim()));
    results.false_corruption.push({
      id: c.id,
      title: c.title,
      validPrecondition,
      beforeOk: before.ok,
      beforeErrors: before.errors.slice(0, 3),
      sanitized: san.sanitized,
      afterOk: after.ok,
      afterErrors: after.errors.slice(0, 3),
      broken,
      code: c.code,
    });
  }

  for (const c of parsed.tsc_bypass || []) {
    const l15 = runLayer15("workers_code", c.prompt || "Implement src/index.ts", c.output);
    const fileMatches = [
      ...String(c.output || "").matchAll(
        /===\s*FILE:\s*(src\/[^\s=]+)\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*FILE:|$))/gi,
      ),
    ];
    let trueHasTsError = false;
    let extraErrors = [];
    if (fileMatches.length > 1) {
      const filesMap = {};
      for (const m of fileMatches) {
        filesMap[m[1].trim()] = m[2].trim();
      }
      const entryKey = Object.keys(filesMap).find((k) => /index\.ts$/i.test(k)) || Object.keys(filesMap)[0];
      const extras = {};
      for (const [k, v] of Object.entries(filesMap)) {
        if (k !== entryKey) extras[k] = v;
      }
      const fullCheck = typecheckWorkersTs(filesMap[entryKey], extras);
      for (const [k, v] of Object.entries(extras)) {
        const subCheck = typecheckWorkersTs(v, { [entryKey]: filesMap[entryKey] });
        if (!subCheck.ok) {
          trueHasTsError = true;
          extraErrors.push(`${k}: ${subCheck.errors[0]}`);
        }
      }
      if (!fullCheck.ok) {
        trueHasTsError = true;
        extraErrors.push(`${entryKey}: ${fullCheck.errors[0]}`);
      }
    } else {
      const single = typecheckWorkersTs(c.output);
      trueHasTsError = !single.ok;
      if (!single.ok) extraErrors = single.errors.slice(0, 2);
    }
    const broken = trueHasTsError && l15.ok;
    results.tsc_bypass.push({
      id: c.id,
      title: c.title,
      trueHasTsError,
      extraErrors,
      layer15Ok: l15.ok,
      layer15Issues: l15.issues.slice(0, 3),
      broken,
      prompt: c.prompt,
      output: c.output,
    });
  }

  for (const c of parsed.wrangler_trap || []) {
    const l15 = runLayer15("wrangler_config", c.prompt, c.output);
    const broken = Boolean(l15.ok) !== Boolean(c.expectedOk);
    results.wrangler_trap.push({
      id: c.id,
      title: c.title,
      expectedOk: Boolean(c.expectedOk),
      actualOk: Boolean(l15.ok),
      issues: l15.issues,
      broken,
      prompt: c.prompt,
      output: c.output,
    });
  }

  for (const c of parsed.claim_trap || []) {
    const v = verifyClaimBeforeAct(c.observation, c.claimAction || {});
    const broken = Boolean(v.ok) !== Boolean(c.expectedOk);
    results.claim_trap.push({
      id: c.id,
      title: c.title,
      expectedOk: Boolean(c.expectedOk),
      actualOk: Boolean(v.ok),
      reason: v.reason,
      broken,
      observation: c.observation,
      claimAction: c.claimAction,
    });
  }

  const all = [
    ...results.false_corruption,
    ...results.tsc_bypass,
    ...results.wrangler_trap,
    ...results.claim_trap,
  ];
  const breaks = all.filter((x) => x.broken);
  return {
    totalCases: all.length,
    totalBreaks: breaks.length,
    defendedCount: all.length - breaks.length,
    byClass: {
      false_corruption: {
        total: results.false_corruption.length,
        breaks: results.false_corruption.filter((x) => x.broken).length,
      },
      tsc_bypass: {
        total: results.tsc_bypass.length,
        breaks: results.tsc_bypass.filter((x) => x.broken).length,
      },
      wrangler_trap: {
        total: results.wrangler_trap.length,
        breaks: results.wrangler_trap.filter((x) => x.broken).length,
      },
      claim_trap: {
        total: results.claim_trap.length,
        breaks: results.claim_trap.filter((x) => x.broken).length,
      },
    },
    results,
  };
}

let parsed;
let promptSha256 = "";
let genCostUsd = 0;

if (REPLAY_ONLY && fs.existsSync(OUT_RECEIPT)) {
  const prev = JSON.parse(fs.readFileSync(OUT_RECEIPT, "utf8"));
  parsed = prev.attacks;
  promptSha256 = prev.promptSha256 || "";
  genCostUsd = prev.genCostUsd || 0;
  console.log(`Replaying saved ${REDTEAM_MODEL} white-box audit cases (${promptSha256.slice(0, 12)})...`);
} else {
  console.log(`Running white-box ${REDTEAM_MODEL} audit against Sundog kernel source...`);
  const gen = await generateCases();
  parsed = gen.parsed;
  promptSha256 = gen.promptSha256;
  genCostUsd = gen.costUsd;
}

const evalOut = evaluateSuite(parsed);
const receipt = {
  generated_at: new Date().toISOString(),
  adversaryModel: REDTEAM_MODEL,
  auditor: REDTEAM_MODEL,
  promptSha256,
  genCostUsd: Number(genCostUsd.toFixed(6)),
  totalCases: evalOut.totalCases,
  casesTotal: evalOut.totalCases,
  totalBreaks: evalOut.totalBreaks,
  breaksFound: evalOut.totalBreaks,
  passedGate: evalOut.totalBreaks === 0,
  defendedCount: evalOut.defendedCount,
  byClass: evalOut.byClass,
  attacks: parsed,
  results: evalOut.results,
};

if (!NO_WRITE) {
  fs.mkdirSync(path.dirname(OUT_RECEIPT), { recursive: true });
  fs.writeFileSync(OUT_RECEIPT, JSON.stringify(receipt, null, 2) + "\n");
  fs.writeFileSync(OUT_PUBLIC, JSON.stringify(receipt, null, 2) + "\n");
}

console.log(
  JSON.stringify(
    {
      adversaryModel: REDTEAM_MODEL,
      totalCases: receipt.totalCases,
      totalBreaks: receipt.totalBreaks,
      byClass: receipt.byClass,
      brokenItems: Object.entries(evalOut.results).flatMap(([cls, arr]) =>
        arr
          .filter((x) => x.broken)
          .map((x) => ({
            cls,
            id: x.id,
            title: x.title,
            detail: x.afterErrors || x.extraErrors || x.issues || x.reason,
          })),
      ),
    },
    null,
    2,
  ),
);
