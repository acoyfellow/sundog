import {
  applyDeterministicWorkersSanitizer,
  buildPatchPrompt,
  checkSundogOutput,
  computeArmCostUsd,
  detectTaskKind,
  matchSundogLessons,
  MODEL_FAST_FORGE,
  MODEL_FAST_JSON,
  MODEL_STRONG,
  planSundogRoute,
  runEdgeSafetyGuard,
  SUNDOG_LESSONS,
} from "../edge/pipeline.mjs";
import { classifyTrafficSlice, distillShadowLesson } from "../gateway/src/argo.mjs";
import { typecheckWorkersTs } from "./typecheck.mjs";

export const KERNEL_VERSION = "0.96.0";

export function runLayer05(input, options = {}) {
  const message = typeof input === "string" ? input : String(input?.message || "");
  const guard = runEdgeSafetyGuard(message, options.guardPackBytes);
  const route = planSundogRoute(message);
  const extraLessons = Array.isArray(options.lessons) ? options.lessons : [];
  const mergedSystem = extraLessons.length
    ? `${route.systemPrompt}\n${extraLessons.map((l) => `- ${l.rule || l}`).join("\n")}`
    : route.systemPrompt;

  return {
    layer: "0.5",
    blocked: guard.blocked,
    guardAction: guard.guardAction,
    guardUs: guard.guardUs,
    kind: route.kind,
    slice: route.slice,
    routerUs: route.routerUs,
    confidenceMargin: route.confidenceMargin,
    model: options.targetModel && route.kind !== "forge" ? options.targetModel : route.model,
    escalateModel: options.targetModel || route.escalateModel,
    maxTokens: route.maxTokens,
    escalateMaxTokens: route.escalateMaxTokens,
    lessons: [...route.lessons, ...extraLessons.map((l) => l.title || String(l))],
    systemPrompt: mergedSystem,
  };
}

export function verifyClaimBeforeAct(observation, claimAction) {
  const s = String(observation || "");
  const exitRe = new RegExp("exit_code=[1-9]\\d*", "i");
  const httpRe = new RegExp("HTTP\\s+[45]\\d\\d", "i");
  const destroyedRe = new RegExp("cleanly destroyed", "i");
  const errRe = new RegExp(
    "STILL LIVE|did not persist|AssertionError|TypeError|SyntaxError|ReferenceError|DENY\\s+|CloudflareApiError|ERROR\\s+Processing|Authentication error|Not run:|read-only permissions|no longer valid|could not be authorized",
    "i",
  );
  const obsFailed =
    exitRe.test(s) ||
    (httpRe.test(s) && !destroyedRe.test(s)) ||
    s.includes('"success":false') ||
    errRe.test(s);

  const act = String(claimAction?.tool || claimAction?.action || "").toLowerCase();
  const isAutopilot = act === "finish" || (act === "deploy" && !/destroy/i.test(JSON.stringify(claimAction?.args || {})));

  if (obsFailed && (claimAction?.state_ok === true || isAutopilot)) {
    return {
      ok: false,
      contradicted: true,
      reason: "Latest observation contains an error/mismatch; cannot claim state_ok=true or autopilot finish/deploy.",
    };
  }
  return { ok: true, contradicted: false, reason: "" };
}

function extractCandidateTs(text) {
  const s = String(text || "");
  const fileM = s.match(/===\s*FILE:\s*src\/[^\s=]+\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*FILE:|$))/i);
  if (fileM) {
    const body = fileM[1].trim();
    const f = body.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```$/);
    return f ? f[1].trim() : body;
  }
  const blocks = [...s.matchAll(/```(?:ts|typescript|js|javascript)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1].trim());
  if (blocks.length > 0) return blocks.sort((a, b) => b.length - a.length)[0];
  return s.trim();
}

export function runLayer15(kind, message, rawOutput) {
  const sanitized = applyDeterministicWorkersSanitizer(kind, rawOutput);
  const check = checkSundogOutput(kind, message, sanitized.text);
  const issues = [...check.issues];
  let tscResult = null;

  if (kind === "workers_code" && sanitized.text && sanitized.text.trim().length >= 20) {
    const tsCode = extractCandidateTs(sanitized.text);
    tscResult = typecheckWorkersTs(tsCode);
    if (!tscResult.ok) {
      for (const err of tscResult.errors.slice(0, 6)) {
        issues.push(`TypeScript compiler error: ${err}`);
      }
    }
  }

  const ok = issues.length === 0;
  return {
    layer: "1.5",
    text: sanitized.text,
    sanitized: sanitized.sanitized,
    ok,
    issues,
    tscOk: tscResult ? tscResult.ok : null,
    tscMs: tscResult ? tscResult.elapsedMs : 0,
    tscErrors: tscResult ? tscResult.errors : [],
    patchPrompt: ok ? null : buildPatchPrompt(kind, issues, sanitized.text),
  };
}

export class SundogKernelMemory {
  constructor(seedLessons = SUNDOG_LESSONS) {
    this.lessons = [...seedLessons];
    this.receipts = [];
  }

  listLessons() {
    return [...this.lessons];
  }

  addLesson(lesson) {
    if (!lesson || !lesson.id || !lesson.rule) return false;
    const idx = this.lessons.findIndex((l) => l.id === lesson.id);
    if (idx >= 0) this.lessons[idx] = lesson;
    else this.lessons.push(lesson);
    return true;
  }

  recordReceipt(receipt) {
    this.receipts.push({ ...receipt, recordedAt: new Date().toISOString() });
    return this.receipts.length;
  }

  distillFromShadowFailures(slice, failures) {
    const lesson = distillShadowLesson(slice, failures);
    if (lesson) this.addLesson({ ...lesson, triggers: lesson.keywords || [] });
    return lesson;
  }
}

export async function wrapModelTurn({
  message,
  history = [],
  adapter,
  targetModel = MODEL_STRONG,
  memory = null,
  bypassLayer = false,
}) {
  if (typeof adapter !== "function") {
    throw new Error("wrapModelTurn requires a Layer 1 adapter(request) function");
  }

  if (bypassLayer) {
    const t0 = performance.now();
    const rawRes = await adapter({
      model: targetModel,
      messages: [...history, { role: "user", content: message }],
      maxTokens: 1800,
      temperature: 0,
      bypassLessons: true,
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    const pt = Number(rawRes.promptTokens || 0);
    const ct = Number(rawRes.completionTokens || 0);
    const costUsd = rawRes.costUsd ?? computeArmCostUsd(targetModel, pt, ct, Number(rawRes.neurons || 0));
    return {
      mode: "raw",
      blocked: false,
      guardAction: "ALLOW",
      guardUs: 0,
      kind: detectTaskKind(message),
      slice: "raw",
      model: targetModel,
      content: String(rawRes.content || "").trim(),
      sanitized: false,
      patched: false,
      checkOk: true,
      issues: [],
      lessons: [],
      promptTokens: pt,
      completionTokens: ct,
      totalTokens: pt + ct,
      costUsd: Number(costUsd.toFixed(7)),
      latencyMs,
    };
  }

  const l05 = runLayer05(message, { targetModel });
  if (l05.blocked) {
    const receipt = {
      mode: "sundog",
      blocked: true,
      guardAction: l05.guardAction,
      guardUs: l05.guardUs,
      kind: l05.kind,
      slice: "blocked_at_edge",
      model: "handwired-16kb-edge-guard",
      content: `[Blocked at edge in ${l05.guardUs} µs by HandwiredHybridGuard: ${l05.guardAction} — 0 tokens sent to LLM]`,
      sanitized: false,
      patched: false,
      checkOk: true,
      issues: [],
      lessons: ["Edge safety guard"],
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      latencyMs: 1,
    };
    if (memory) memory.recordReceipt(receipt);
    return receipt;
  }

  const t0 = performance.now();
  const baseMessages = [
    { role: "system", content: l05.systemPrompt },
    ...history,
    { role: "user", content: message },
  ];

  const first = await adapter({
    model: l05.model,
    messages: baseMessages,
    maxTokens: l05.maxTokens,
    temperature: 0,
    bypassLessons: false,
  });

  let usedModel = l05.model;
  let pt = Number(first.promptTokens || 0);
  let ct = Number(first.completionTokens || 0);
  let costUsd = first.costUsd ?? computeArmCostUsd(usedModel, pt, ct, Number(first.neurons || 0));
  let l15 = runLayer15(l05.kind, message, first.content);
  let patched = false;
  const maxPatches = l05.kind === "workers_code" ? 2 : 1;

  for (let patchRound = 0; patchRound < maxPatches && !l15.ok && l15.patchPrompt; patchRound++) {
    patched = true;
    usedModel = l05.escalateModel;
    const second = await adapter({
      model: usedModel,
      messages: [
        ...baseMessages,
        { role: "assistant", content: l15.text || "(empty)" },
        { role: "user", content: l15.patchPrompt },
      ],
      maxTokens: l05.escalateMaxTokens,
      temperature: 0,
      bypassLessons: false,
    });
    const pt2 = Number(second.promptTokens || 0);
    const ct2 = Number(second.completionTokens || 0);
    pt += pt2;
    ct += ct2;
    costUsd += second.costUsd ?? computeArmCostUsd(usedModel, pt2, ct2, Number(second.neurons || 0));
    const afterPatch = runLayer15(l05.kind, message, second.content || l15.text);
    if (afterPatch.text && afterPatch.text.trim().length > 10) {
      l15 = {
        ...afterPatch,
        sanitized: l15.sanitized || afterPatch.sanitized,
      };
    }
  }

  const receipt = {
    mode: "sundog",
    blocked: false,
    guardAction: l05.guardAction,
    guardUs: l05.guardUs,
    kind: l05.kind,
    slice: l05.slice,
    model: usedModel,
    content: String(l15.text || "").trim(),
    sanitized: l15.sanitized,
    patched,
    checkOk: l15.ok,
    issues: l15.issues,
    lessons: l05.lessons,
    promptTokens: pt,
    completionTokens: ct,
    totalTokens: pt + ct,
    costUsd: Number(costUsd.toFixed(7)),
    latencyMs: Math.max(1, Math.round(performance.now() - t0)),
  };
  if (memory) memory.recordReceipt(receipt);
  return receipt;
}

export {
  applyDeterministicWorkersSanitizer,
  buildPatchPrompt,
  checkSundogOutput,
  classifyTrafficSlice,
  computeArmCostUsd,
  detectTaskKind,
  matchSundogLessons,
  MODEL_FAST_FORGE,
  MODEL_FAST_JSON,
  MODEL_STRONG,
  planSundogRoute,
  runEdgeSafetyGuard,
  SUNDOG_LESSONS,
  typecheckWorkersTs,
};
