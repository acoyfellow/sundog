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
import { typecheckWorkersFiles, typecheckWorkersTs } from "./typecheck.mjs";
import {
  buildFactGraph,
  exportFactGraphDatalog,
  extractProjectFilesFromText,
  formatFactGraphContext,
  verifyFactGraph,
} from "./fact_graph.mjs";
import {
  DEFAULT_WORKERS_SEMGUARD_LIBS,
  DEFAULT_WORKERS_SEMGUARD_RULES,
  formatSemguardIssues,
  parseSemguardJson,
  resolveSemguardBin,
  runSemguardCheck,
} from "./semguard.mjs";

export const KERNEL_VERSION = "0.97.0";

export function runLayer05(input, options = {}) {
  const message = typeof input === "string" ? input : String(input?.message || "");
  const guard = runEdgeSafetyGuard(message, options.guardPackBytes);
  const route = planSundogRoute(message);
  const extraLessons = Array.isArray(options.lessons) ? options.lessons : [];
  let factGraphSummary = null;
  let factGraphBlock = "";
  if (options.workspaceFiles || options.rootDir) {
    const g = buildFactGraph({ files: options.workspaceFiles, rootDir: options.rootDir });
    factGraphSummary = { graphHash: g.graphHash, ...g.summary, elapsedMs: g.elapsedMs };
    factGraphBlock = formatFactGraphContext(g);
  }
  const parts = [route.systemPrompt];
  if (extraLessons.length) {
    parts.push(extraLessons.map((l) => `- ${l.rule || l}`).join("\n"));
  }
  if (factGraphBlock) {
    parts.push(factGraphBlock);
  }
  const mergedSystem = parts.join("\n\n");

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
    factGraph: factGraphSummary,
    systemPrompt: mergedSystem,
  };
}

export function verifyClaimBeforeAct(observation, claimAction) {
  const s = String(observation || "");
  const exitNonZeroRe = new RegExp("exit_code\\s*[=:]\\s*[1-9]\\d*|\"exit_code\"\\s*:\\s*[1-9]\\d*", "i");
  const exitZeroRe = new RegExp("(?:^|\\s)exit_code\\s*[=:]\\s*0\\b|\"exit_code\"\\s*:\\s*0\\b", "i");
  const jsonFailRe = new RegExp("\"success\"\\s*:\\s*false\\b|\"ok\"\\s*:\\s*false\\b|\"failed\"\\s*:\\s*[1-9]\\d*", "i");
  const zeroFailedTestsRe = new RegExp("\\b0\\s+failed\\b", "i");
  const httpRe = new RegExp("HTTP\\s+[45]\\d\\d", "i");
  const destroyedRe = new RegExp("cleanly destroyed", "i");
  const hardErrRe = new RegExp(
    "STILL LIVE|did not persist|DENY\\s+|CloudflareApiError|ERROR\\s+Processing|Authentication error|Not run:|read-only permissions|no longer valid|could not be authorized",
    "i",
  );
  const runtimeExRe = new RegExp(
    "(?:^|\\n)\\s*(?:Uncaught\\s+)?(?:AssertionError|TypeError|SyntaxError|ReferenceError)\\s*[:\\[]|\\bFAIL\\b.*(?:AssertionError|TypeError|SyntaxError|ReferenceError)|AssertionError\\s*:",
    "i",
  );
  const explicitPassingRun = exitZeroRe.test(s) && zeroFailedTestsRe.test(s) && !/\bFAIL\b/.test(s);
  const obsFailed =
    exitNonZeroRe.test(s) ||
    jsonFailRe.test(s) ||
    (httpRe.test(s) && !destroyedRe.test(s)) ||
    hardErrRe.test(s) ||
    (!explicitPassingRun && runtimeExRe.test(s));

  const act = String(claimAction?.tool || claimAction?.action || "").toLowerCase();
  const isAutopilot = act === "finish" || (act === "deploy" && !/destroy/i.test(JSON.stringify(claimAction?.args || {})));

  if (obsFailed && (claimAction?.state_ok === true || isAutopilot)) {
    return {
      ok: false,
      contradicted: true,
      reason: "Latest observation contains an error/mismatch; cannot claim state_ok=true or autopilot finish/deploy.",
    };
  }
  if (!act && claimAction?.state_ok === undefined) {
    const proseClaimRe = /\b(?:already\s+verified|verified\s+(?:that|the)|confirmed\s+(?:that|the))\b/i;
    if (proseClaimRe.test(s) && !exitZeroRe.test(s)) {
      return {
        ok: false,
        contradicted: true,
        unverifiedClaims: [s.trim().slice(0, 140)],
        reason: "Unverified prose claim without accompanying tool execution evidence.",
      };
    }
  }
  return { ok: true, contradicted: false, unverifiedClaims: [], reason: "" };
}

function extractCandidateFiles(text) {
  const s = String(text || "");
  const files = {};
  const matches = [
    ...s.matchAll(/===\s*FILE:\s*([^\s=]+)\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*FILE:|$))/gi),
  ];
  for (const m of matches) {
    const filePath = m[1].trim();
    if (!/\.(?:ts|tsx|mts|js|mjs)$/i.test(filePath)) continue;
    let body = m[2].trim();
    const f = body.match(/```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```/);
    if (f) body = f[1].trim();
    files[filePath] = body;
  }
  if (Object.keys(files).length > 0) return files;
  const blocks = [...s.matchAll(/```(?:ts|typescript|js|javascript)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1].trim());
  const single = blocks.length > 0 ? blocks.sort((a, b) => b.length - a.length)[0] : s.trim();
  return single ? { "src/__virtual_entry__.ts": single } : {};
}

export function runLayer15(kind, message, rawOutput, options = {}) {
  const sanitized = applyDeterministicWorkersSanitizer(kind, rawOutput);
  const check = checkSundogOutput(kind, message, sanitized.text);
  const issues = [...check.issues];
  let tscResult = null;
  let factGraphResult = null;
  let semguardResult = null;
  let candidateFiles = null;

  const fgCfg = options.factGraph && typeof options.factGraph === "object" ? options.factGraph : {};
  const hasWorkspaceWrangler = Boolean(
    fgCfg.workspaceFiles &&
      Object.keys(fgCfg.workspaceFiles).some((k) => /(?:^|\/)wrangler\.jsonc?$/i.test(k)),
  );
  const shouldTypecheck =
    sanitized.text &&
    sanitized.text.trim().length > 0 &&
    (kind === "workers_code" ||
      (hasWorkspaceWrangler && /===\s*FILE:\s*[^\s=]+\.(?:ts|tsx|mts)\s*===/i.test(sanitized.text)));

  if (shouldTypecheck) {
    candidateFiles = extractCandidateFiles(sanitized.text);
    const mergedTsFiles = {};
    if (fgCfg.workspaceFiles) {
      for (const [k, v] of Object.entries(fgCfg.workspaceFiles)) {
        if (/\.(?:ts|tsx|mts|js|mjs)$/i.test(k)) mergedTsFiles[k] = v;
      }
    }
    for (const [k, v] of Object.entries(candidateFiles)) {
      mergedTsFiles[k] = v;
    }
    if (Object.keys(mergedTsFiles).length > 0) {
      tscResult = typecheckWorkersFiles(mergedTsFiles);
      if (!tscResult.ok) {
        for (const err of tscResult.errors.slice(0, 6)) {
          let hint = "";
          if (err.includes("'contentType'") && err.includes("R2Object")) {
            hint = " (Hint: use `obj.httpMetadata?.contentType`)";
          } else if (err.includes("DurableObjectBranded")) {
            hint = " (Hint: type the binding in `Env` as non-generic `DurableObjectNamespace` and ensure the class `extends DurableObject` imported from `\"cloudflare:workers\"`)";
          } else if (err.includes("'enqueue'") && err.includes("Queue")) {
            hint = " (Hint: Cloudflare Queues uses `await env.<QUEUE>.send(body)`, not `.enqueue()`)";
          }
          issues.push(`TypeScript compiler error: ${err}${hint}`);
        }
      }
    }
  }

  const fgEnabled = options.factGraph !== false && (Boolean(options.factGraph) || kind === "workers_code");
  if (fgEnabled && sanitized.text && sanitized.text.trim().length > 0) {
    const parsedFiles = extractProjectFilesFromText(sanitized.text);
    const mergedFiles = fgCfg.workspaceFiles ? { ...fgCfg.workspaceFiles, ...parsedFiles } : parsedFiles;
    if (Object.keys(mergedFiles).length > 0) {
      const graph = buildFactGraph({ files: mergedFiles });
      const verified = verifyFactGraph(graph, fgCfg);
      factGraphResult = {
        ...verified,
        elapsedMs: graph.elapsedMs,
      };
      if (!verified.ok) {
        for (const fgIssue of verified.issues.slice(0, 8)) {
          issues.push(fgIssue);
        }
      }
    }
  }

  if (options.semguard) {
    const sgCfg = options.semguard === true ? {} : options.semguard;
    const filesForSemguard = sgCfg.files || candidateFiles || extractCandidateFiles(sanitized.text);
    if (sgCfg.rootDir || Object.keys(filesForSemguard).length > 0) {
      semguardResult = runSemguardCheck({
        ...sgCfg,
        files: sgCfg.rootDir ? undefined : filesForSemguard,
      });
      if (!semguardResult.ok && Array.isArray(semguardResult.issues)) {
        for (const sgIssue of semguardResult.issues) {
          issues.push(sgIssue);
        }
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
    factGraph: factGraphResult,
    factGraphOk: factGraphResult ? factGraphResult.ok : null,
    factGraphHash: factGraphResult ? factGraphResult.graphHash : null,
    factGraphMs: factGraphResult ? factGraphResult.elapsedMs : 0,
    factGraphViolations: factGraphResult ? factGraphResult.violations : [],
    semguard: semguardResult,
    semguardOk: semguardResult ? semguardResult.ok : null,
    semguardMs: semguardResult ? semguardResult.elapsedMs : 0,
    semguardViolations: semguardResult ? semguardResult.violations : [],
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
  workspaceFiles = null,
  rootDir = null,
  factGraph = null,
  semguard = null,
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

  const l05 = runLayer05(message, { targetModel, workspaceFiles, rootDir });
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
  const fgOpt = factGraph === false
    ? false
    : {
        ...(factGraph && typeof factGraph === "object" ? factGraph : {}),
        ...(workspaceFiles ? { workspaceFiles } : {}),
      };
  let l15 = runLayer15(l05.kind, message, first.content, { factGraph: fgOpt, semguard });
  let patched = false;
  const maxPatches = l05.kind === "workers_code" || semguard || factGraph ? 2 : 1;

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
    const afterPatch = runLayer15(l05.kind, message, second.content || l15.text, { factGraph: fgOpt, semguard });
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
    factGraphOk: l15.factGraphOk,
    factGraphHash: l15.factGraphHash,
    factGraphMs: l15.factGraphMs,
    factGraphViolations: l15.factGraphViolations,
    semguardOk: l15.semguardOk,
    semguardMs: l15.semguardMs,
    semguardViolations: l15.semguardViolations,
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
  buildFactGraph,
  DEFAULT_WORKERS_SEMGUARD_LIBS,
  DEFAULT_WORKERS_SEMGUARD_RULES,
  exportFactGraphDatalog,
  extractProjectFilesFromText,
  formatFactGraphContext,
  formatSemguardIssues,
  parseSemguardJson,
  resolveSemguardBin,
  runSemguardCheck,
  SUNDOG_LESSONS,
  typecheckWorkersFiles,
  typecheckWorkersTs,
  verifyFactGraph,
};
