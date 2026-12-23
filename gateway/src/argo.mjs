import { EdgeClassifier } from "../../edge/classifier.mjs";

export const ARGO_SLICES = ["classification", "structured_json", "tool_call", "open_reasoning"];

export const OSS_MODELS = {
  fast: "@cf/ibm-granite/granite-4.0-h-micro",
  verified: "@cf/qwen/qwen3-30b-a3b-fp8",
  strong: "@cf/openai/gpt-oss-20b",
  reasoning: "@cf/zai-org/glm-5.3",
};

export const NEURON_USD_PER_1K = 0.011;

export const SOTA_PRICING_PER_M = {
  inputUsd: 1.25,
  outputUsd: 10.0,
};

export const OSS_PRICING_PER_M = {
  fastInputUsd: 0.017,
  fastOutputUsd: 0.11,
  verifiedInputUsd: 0.051,
  verifiedOutputUsd: 0.34,
  strongInputUsd: 0.2,
  strongOutputUsd: 0.6,
  reasoningInputUsd: 0.35,
  reasoningOutputUsd: 0.75,
};

const SLICE_SEEDS = [
  ["Classify this support ticket into one label: billing, auth, outage, or feature.", "classification"],
  ["Route this customer message to exactly one queue: refunds, technical, security, or sales.", "classification"],
  ["Label the sentiment of this review as positive, negative, or neutral. Return one word.", "classification"],
  ["Assign priority P0, P1, P2, or P3 to this incident alert. Output label only.", "classification"],
  ["Determine if this email is spam or legitimate. Reply with a single label.", "classification"],
  ["Classify intent: cancel_subscription, upgrade_plan, password_reset, or invoice_copy.", "classification"],
  ["Categorize this bug report into one team: frontend, backend, infra, or docs.", "classification"],
  ["Decide whether this PR comment is blocking or non_blocking. Single label.", "classification"],
  ["Extract customer_name, invoice_id, amount_usd, and paid boolean as strict JSON.", "structured_json"],
  ["Parse this shipping notice into JSON with fields carrier, tracking_number, eta_days.", "structured_json"],
  ["Convert this webhook payload into JSON with keys event_type, region, retryable, count.", "structured_json"],
  ["Extract contact fields full_name, company, role, and urgent (boolean) into valid JSON.", "structured_json"],
  ["Return a JSON object with keys service, status_code, latency_ms, and healthy.", "structured_json"],
  ["Parse this changelog entry into JSON with version, breaking (boolean), and area.", "structured_json"],
  ["Extract order_id, sku, quantity, and expedited boolean as a JSON object only.", "structured_json"],
  ["Normalize this alert into JSON with host, metric, threshold, and breached boolean.", "structured_json"],
  ["Choose the right tool call JSON {tool, args} to purge cache for zone example.com.", "tool_call"],
  ["Emit a tool call JSON {tool, args} to create a KV namespace named sessions.", "tool_call"],
  ["Select the tool call {tool, args} to query D1 database prod_db for active users.", "tool_call"],
  ["Produce tool call JSON {tool, args} to list R2 objects with prefix logs/2026/.", "tool_call"],
  ["Pick the tool call {tool, args} to rollback worker api-edge to previous version.", "tool_call"],
  ["Return tool call JSON {tool, args} to add DNS A record api.example.com -> 198.51.100.10.", "tool_call"],
  ["Output tool call {tool, args} to inspect queue dead-letter messages for billing-q.", "tool_call"],
  ["Choose tool call JSON {tool, args} to rotate secret API_TOKEN on worker auth-gw.", "tool_call"],
  ["Design a multi-region active-active failover architecture comparing RPO, RTO, split-brain handling, and cost trade-offs.", "open_reasoning"],
  ["Analyze subtle race conditions in distributed consensus when leader leases overlap with clock drift and network partitions.", "open_reasoning"],
  ["Write a comprehensive migration strategy for moving a 40 TB stateful monolith to edge-native services without downtime.", "open_reasoning"],
  ["Explain the memory-ordering proof for lock-free ring buffers under weak ARM64 store buffering with concrete failure interleavings.", "open_reasoning"],
  ["Compare eventual consistency, causal consistency, and linearizability for global collaborative editing with concrete conflict examples.", "open_reasoning"],
  ["Critique three competing zero-trust key-rotation designs for multi-tenant edge workers covering blast radius and operational runbooks.", "open_reasoning"],
  ["Synthesize a root-cause investigation plan for intermittent tail-latency spikes across TLS termination, connection pooling, and GC pauses.", "open_reasoning"],
  ["Evaluate trade-offs between CQRS event sourcing and transactional outbox for high-throughput financial ledgers under partial failures.", "open_reasoning"],
];

let cachedClassifier = null;

export function buildTrafficSliceClassifier() {
  if (cachedClassifier) return cachedClassifier;
  const clf = new EdgeClassifier({
    labels: ARGO_SLICES,
    abstainLabel: "open_reasoning",
    threshold: 0.45,
    dim: 512,
  });
  clf.train(
    SLICE_SEEDS.map(([text, label]) => ({ text, label })),
    { epochs: 24, lr: 0.1 },
  );
  cachedClassifier = clf;
  return clf;
}

export function classifyTrafficSlice(prompt) {
  const clf = buildTrafficSliceClassifier();
  const t0 = performance.now();
  const pred = clf.predict(String(prompt || ""));
  const latencyUs = Number(((performance.now() - t0) * 1000).toFixed(2));
  const slice = pred.label && ARGO_SLICES.includes(pred.label) ? pred.label : "open_reasoning";
  return {
    slice,
    confidenceMargin: pred.margin,
    abstained: pred.abstained,
    latencyUs,
    packBytes: pred.packBytes,
  };
}

export function selectTierForSlice(slice) {
  if (slice === "open_reasoning") {
    return { tier: "reasoning", model: OSS_MODELS.reasoning, maxTokens: 16384 };
  }
  if (slice === "structured_json") {
    return { tier: "fast", model: OSS_MODELS.fast, escalateModel: OSS_MODELS.reasoning, maxTokens: 256 };
  }
  return { tier: "fast", model: OSS_MODELS.fast, maxTokens: 220 };
}

export function buildWorkersAiPayload(model, messages, maxTokens = 512, temperature = 0, opts = {}) {
  const name = String(model || "");
  const isGlm5 = /glm-5/i.test(name);
  const isGptOss = /gpt-oss/i.test(name);
  const isQwen3 = /qwen3/i.test(name);
  const isOtherReasoning = !isGlm5 && /(gemma-4|glm-|gpt-oss|deepseek|qwen3)/i.test(name);
  const rawMax = Number(maxTokens || 512);
  const disableThinking = isQwen3 && opts?.thinking === false;
  const resolvedMax = disableThinking ? rawMax : isGlm5 || isOtherReasoning ? Math.max(rawMax, 1100) : rawMax;
  const glmEffort = rawMax >= 4096 ? "high" : "low";
  return {
    messages,
    temperature: temperature ?? 0,
    max_tokens: resolvedMax,
    ...(isGlm5 ? { reasoning_effort: glmEffort } : {}),
    ...(isGptOss ? { reasoning_effort: "low" } : {}),
    ...(isQwen3 && disableThinking ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    ...(isOtherReasoning && !disableThinking ? { reasoning: { effort: opts?.thinking === true ? "medium" : "low" } } : {}),
  };
}

export function distillShadowLesson(slice, failures = []) {
  if (!Array.isArray(failures) || failures.length === 0) return null;

  if (slice === "structured_json") {
    const stringMismatchKeys = new Set();
    const verboseKeys = new Set();
    const missingKeys = new Set();
    const typeMismatchKeys = new Set();
    let invalidJsonCount = 0;

    for (const f of failures) {
      if (!f || typeof f !== "object") continue;
      const sObj = parseJsonObject(f.sotaText);
      const oObj = parseJsonObject(f.ossText);
      if (!oObj) {
        invalidJsonCount++;
        continue;
      }
      if (!sObj) continue;
      for (const [k, sVal] of Object.entries(sObj)) {
        if (!(k in oObj)) {
          missingKeys.add(k);
          continue;
        }
        const oVal = oObj[k];
        if (typeof sVal !== typeof oVal) {
          typeMismatchKeys.add(k);
          continue;
        }
        if (typeof sVal === "string" && typeof oVal === "string" && normalizeVal(sVal) !== normalizeVal(oVal)) {
          stringMismatchKeys.add(k);
          const sWords = sVal.trim().split(/\s+/).filter(Boolean).length;
          const oWords = oVal.trim().split(/\s+/).filter(Boolean).length;
          if (oWords > sWords || oVal.trim().length > sVal.trim().length) {
            verboseKeys.add(k);
          }
        }
      }
    }

    const parts = [];
    if (invalidJsonCount > 0) {
      parts.push("Output ONLY one raw valid JSON object with no markdown fences, prefix, or trailing text.");
    }
    if (missingKeys.size > 0) {
      parts.push(`Include every required key (${[...missingKeys].join(", ")}) with no omissions.`);
    }
    if (typeMismatchKeys.size > 0) {
      parts.push(`Match exact JSON primitive types (string, number, boolean) for keys like ${[...typeMismatchKeys].join(", ")}.`);
    }
    if (stringMismatchKeys.size > 0 || verboseKeys.size > 0) {
      parts.push(
        "For short categorical string fields (such as a subsystem, component, domain, or scope noun), extract ONLY the exact single target word referenced by the prepositional phrase (the specific subject being changed or affected) — never copy a multi-word clause and never substitute a leading sentence label or announcement word.",
      );
    }
    if (parts.length === 0) return null;

    const observedKeys = [...new Set([...stringMismatchKeys, ...missingKeys, ...typeMismatchKeys])];
    return {
      id: "argo-shadow-diff-structured-json",
      slice,
      title: "Shadow-diff distilled JSON atomic field extraction",
      rule: parts.join(" "),
      keywords: ["json", "extract", "keys", "string", "boolean", "number", ...observedKeys].slice(0, 14),
      observedKeys,
      triggerCount: failures.length,
    };
  }

  return null;
}

export function needsStructuredCascade(ossText, requiredKeys = []) {
  const obj = parseJsonObject(ossText);
  if (!obj) return true;
  for (const k of requiredKeys) {
    if (!(k in obj)) return true;
    const v = obj[k];
    if (typeof v === "string") {
      const words = v.trim().split(/\s+/).filter(Boolean);
      if (words.length === 0 || words.length > 3) return true;
    }
  }
  return false;
}

export function parseJsonObject(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  try {
    const obj = JSON.parse(candidate);
    if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
  } catch {}
  const first = candidate.indexOf("{");
  const last = candidate.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      const obj = JSON.parse(candidate.slice(first, last + 1));
      if (obj && typeof obj === "object" && !Array.isArray(obj)) return obj;
    } catch {}
  }
  return null;
}

function normalizeLabel(text) {
  const obj = parseJsonObject(text);
  if (obj) {
    const v = obj.label ?? obj.category ?? obj.queue ?? obj.priority ?? obj.intent ?? obj.team ?? obj.sentiment ?? obj.result;
    if (typeof v === "string") return v.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  }
  const clean = String(text || "")
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```(?:json|text)?/gi, "").replace(/```/g, ""))
    .trim()
    .split(/[\s\n.,:;!?]+/)[0];
  return String(clean || "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
}

function normalizeVal(v) {
  if (typeof v === "string") return v.trim().toLowerCase();
  if (typeof v === "number") return Number(v.toFixed(4));
  if (typeof v === "boolean") return v;
  return v;
}

export function gradeEquivalence(slice, sotaText, ossText, spec = null) {
  if (!ossText || !String(ossText).trim()) {
    return { equivalent: false, reason: "empty_oss_output" };
  }

  if (slice === "classification") {
    const s = normalizeLabel(sotaText);
    const o = normalizeLabel(ossText);
    const ok = Boolean(s && o && s === o);
    return { equivalent: ok, reason: ok ? "exact_label_match" : `label_mismatch:${s}!=${o}`, sotaNorm: s, ossNorm: o };
  }

  if (slice === "structured_json") {
    const sObj = parseJsonObject(sotaText);
    const oObj = parseJsonObject(ossText);
    if (!sObj || !oObj) return { equivalent: false, reason: !oObj ? "oss_invalid_json" : "sota_invalid_json" };
    const keys = spec?.requiredKeys || Object.keys(sObj);
    for (const k of keys) {
      if (!(k in oObj)) return { equivalent: false, reason: `missing_key:${k}` };
      if (typeof sObj[k] !== typeof oObj[k]) return { equivalent: false, reason: `type_mismatch:${k}` };
      if (typeof sObj[k] !== "object" && normalizeVal(sObj[k]) !== normalizeVal(oObj[k])) {
        return { equivalent: false, reason: `value_mismatch:${k}:${sObj[k]}!=${oObj[k]}` };
      }
    }
    return { equivalent: true, reason: "exact_json_schema_and_values_match" };
  }

  if (slice === "tool_call") {
    const sObj = parseJsonObject(sotaText);
    const oObj = parseJsonObject(ossText);
    if (!sObj || !oObj) return { equivalent: false, reason: !oObj ? "oss_invalid_tool_json" : "sota_invalid_tool_json" };
    const sTool = String(sObj.tool || sObj.name || "").trim().toLowerCase();
    const oTool = String(oObj.tool || oObj.name || "").trim().toLowerCase();
    if (!sTool || sTool !== oTool) return { equivalent: false, reason: `tool_mismatch:${sTool}!=${oTool}` };
    const sArgs = sObj.args || sObj.arguments || {};
    const oArgs = oObj.args || oObj.arguments || {};
    for (const [k, v] of Object.entries(sArgs)) {
      if (!(k in oArgs)) return { equivalent: false, reason: `missing_arg:${k}` };
      if (normalizeVal(v) !== normalizeVal(oArgs[k])) {
        return { equivalent: false, reason: `arg_mismatch:${k}:${v}!=${oArgs[k]}` };
      }
    }
    return { equivalent: true, reason: "exact_tool_and_args_match" };
  }

  const normalizeProse = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/[\u2010-\u2015\u2212_-]+/g, " ")
      .replace(/\s+/g, " ");
  const sLen = String(sotaText || "").trim().length;
  const oLen = String(ossText || "").trim().length;
  const requiredConcepts = Array.isArray(spec?.requiredConcepts) ? spec.requiredConcepts : [];
  const oLow = normalizeProse(ossText);
  const sLow = normalizeProse(sotaText);
  const sHits = requiredConcepts.filter((c) => sLow.includes(normalizeProse(c))).length;
  const oHits = requiredConcepts.filter((c) => oLow.includes(normalizeProse(c))).length;
  const oSections = (String(ossText || "").match(/(^|\n)(#{1,4}\s|\d+\.\s|\*\*[^*\n]+:\*\*)/g) || []).length;
  const depthRatio = sLen > 0 ? oLen / sLen : 0;
  const targetConcepts = Math.max(Math.min(requiredConcepts.length, sHits), Math.ceil(requiredConcepts.length * 0.8));
  const detOk = oHits >= targetConcepts && oLen >= 2500 && depthRatio >= 0.7 && oSections >= 4;

  if (!spec?.blindJudge) {
    return {
      equivalent: false,
      deterministicOk: detOk,
      blindJudgeOk: false,
      reason: "open_reasoning_requires_blind_judge",
    };
  }

  const judgeOk = Boolean(spec.blindJudge.ossEquivalentOrBetter);
  const ok = detOk && judgeOk;
  return {
    equivalent: ok,
    deterministicOk: detOk,
    blindJudgeOk: judgeOk,
    reason: ok
      ? `reasoning_parity:concepts_${oHits}/${requiredConcepts.length}_vs_sota_${sHits}/${requiredConcepts.length}_depth_${depthRatio.toFixed(2)}_judge_${spec.blindJudge.ossVerdict}`
      : `reasoning_gap:concepts_${oHits}/${requiredConcepts.length}_vs_sota_${sHits}/${requiredConcepts.length}_len_${oLen}_depth_${depthRatio.toFixed(2)}_sec_${oSections}_judge_${spec.blindJudge.ossVerdict}`,
  };
}

export function wilsonLowerBound(matches, total, z = 1.96) {
  if (!total) return 0;
  const p = matches / total;
  const denom = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
  return Number((Math.max(0, (center - spread) / denom) * 100).toFixed(1));
}

export function estimateRequestCostUsd(inTokens, outTokens, tier = "sota") {
  if (tier === "sota") {
    return (inTokens / 1e6) * SOTA_PRICING_PER_M.inputUsd + (outTokens / 1e6) * SOTA_PRICING_PER_M.outputUsd;
  }
  if (tier === "reasoning") {
    return (inTokens / 1e6) * OSS_PRICING_PER_M.reasoningInputUsd + (outTokens / 1e6) * OSS_PRICING_PER_M.reasoningOutputUsd;
  }
  if (tier === "verified") {
    return (inTokens / 1e6) * OSS_PRICING_PER_M.verifiedInputUsd + (outTokens / 1e6) * OSS_PRICING_PER_M.verifiedOutputUsd;
  }
  if (tier === "strong") {
    return (inTokens / 1e6) * OSS_PRICING_PER_M.strongInputUsd + (outTokens / 1e6) * OSS_PRICING_PER_M.strongOutputUsd;
  }
  return (inTokens / 1e6) * OSS_PRICING_PER_M.fastInputUsd + (outTokens / 1e6) * OSS_PRICING_PER_M.fastOutputUsd;
}

export function estimateWorkersAiCostUsd({ inTokens = 0, outTokens = 0, neurons = 0, tier = "fast" } = {}) {
  if (tier === "reasoning" && Number(neurons) > 0) {
    return (Number(neurons) / 1000) * NEURON_USD_PER_1K;
  }
  return estimateRequestCostUsd(Number(inTokens || 0), Number(outTokens || 0), tier);
}

export function median(values) {
  const nums = values.map(Number).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return 0;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? Math.round(nums[mid]) : Math.round((nums[mid - 1] + nums[mid]) / 2);
}

export function summarizeArgoReport(sliceStats, cutoverMap = {}, monthlyRequests = 1_000_000, minPairs = 10, thresholdPct = 90.0) {
  const totalPairs = sliceStats.reduce((s, r) => s + Number(r.pairs || 0), 0) || 1;
  let sotaOnlyMonthlyUsd = 0;
  let argoMonthlyUsd = 0;

  const slices = sliceStats.map((r) => {
    const pairs = Number(r.pairs || 0);
    const matches = Number(r.matches || 0);
    const eqPct = pairs > 0 ? Number(((matches / pairs) * 100).toFixed(1)) : 0;
    const ci95Low = wilsonLowerBound(matches, pairs);
    const ready = pairs >= minPairs && eqPct >= thresholdPct;
    const share = pairs / totalPairs;
    const sliceMonthlyReqs = Math.round(monthlyRequests * share);
    const avgSotaCost = pairs > 0 ? Number(r.sotaCostUsd || 0) / pairs : 0;
    const avgOssCost = pairs > 0 ? Number(r.ossCostUsd || 0) / pairs : 0;
    const sliceSotaMonthly = sliceMonthlyReqs * avgSotaCost;
    const recommendedOssPct = ready ? 100 : 0;
    const activeOssPct = r.slice in cutoverMap ? Number(cutoverMap[r.slice]) : recommendedOssPct;
    const sliceArgoMonthly = sliceMonthlyReqs * ((activeOssPct / 100) * avgOssCost + (1 - activeOssPct / 100) * avgSotaCost);
    sotaOnlyMonthlyUsd += sliceSotaMonthly;
    argoMonthlyUsd += sliceArgoMonthly;

    return {
      slice: r.slice,
      ossTier: r.ossTier || selectTierForSlice(r.slice).model,
      pairs,
      matches,
      equivalencePct: eqPct,
      ci95LowerPct: ci95Low,
      verdict: ready ? "READY_TO_SWITCH" : "KEEP_ON_SOTA",
      recommendedOssPct,
      activeOssPct,
      sotaAvgMs: pairs > 0 ? Math.round(Number(r.sotaMs || 0) / pairs) : 0,
      ossAvgMs: pairs > 0 ? Math.round(Number(r.ossMs || 0) / pairs) : 0,
      ...(r.sotaP50Ms != null ? { sotaP50Ms: Math.round(Number(r.sotaP50Ms)) } : {}),
      ...(r.ossP50Ms != null ? { ossP50Ms: Math.round(Number(r.ossP50Ms)) } : {}),
      sliceSotaMonthlyUsd: Number(sliceSotaMonthly.toFixed(2)),
      sliceArgoMonthlyUsd: Number(sliceArgoMonthly.toFixed(2)),
    };
  });

  const billCutPct = sotaOnlyMonthlyUsd > 0 ? Number((((sotaOnlyMonthlyUsd - argoMonthlyUsd) / sotaOnlyMonthlyUsd) * 100).toFixed(1)) : 0;
  const switchedSlices = slices.filter((s) => s.verdict === "READY_TO_SWITCH");
  const switchedPairs = switchedSlices.reduce((s, r) => s + r.pairs, 0);
  const switchedMatches = switchedSlices.reduce((s, r) => s + r.matches, 0);
  const switchedSotaMonthlyUsd = Number(switchedSlices.reduce((s, r) => s + r.sliceSotaMonthlyUsd, 0).toFixed(2));
  const switchedArgoMonthlyUsd = Number(switchedSlices.reduce((s, r) => s + r.sliceArgoMonthlyUsd, 0).toFixed(2));
  const switchedBillCutPct =
    switchedSotaMonthlyUsd > 0
      ? Number((((switchedSotaMonthlyUsd - switchedArgoMonthlyUsd) / switchedSotaMonthlyUsd) * 100).toFixed(1))
      : 0;

  return {
    monthlyRequests,
    sotaOnlyMonthlyUsd: Number(sotaOnlyMonthlyUsd.toFixed(2)),
    argoMonthlyUsd: Number(argoMonthlyUsd.toFixed(2)),
    monthlySavingsUsd: Number((sotaOnlyMonthlyUsd - argoMonthlyUsd).toFixed(2)),
    billCutPct,
    switchedSliceCount: switchedSlices.length,
    switchedTrafficSharePct: Number(((switchedPairs / totalPairs) * 100).toFixed(1)),
    switchedEquivalencePct: switchedPairs > 0 ? Number(((switchedMatches / switchedPairs) * 100).toFixed(1)) : 0,
    switchedSotaMonthlyUsd,
    switchedArgoMonthlyUsd,
    switchedBillCutPct,
    slices,
  };
}
