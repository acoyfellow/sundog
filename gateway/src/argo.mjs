import { EdgeClassifier } from "../../edge/classifier.mjs";

export const ARGO_SLICES = ["classification", "structured_json", "tool_call", "open_reasoning"];

export const SOTA_PRICING_PER_M = {
  inputUsd: 1.25,
  outputUsd: 10.0,
};

export const OSS_PRICING_PER_M = {
  fastInputUsd: 0.017,
  fastOutputUsd: 0.11,
  strongInputUsd: 0.2,
  strongOutputUsd: 0.6,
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

  const sLen = String(sotaText || "").trim().length;
  const oLen = String(ossText || "").trim().length;
  const requiredConcepts = Array.isArray(spec?.requiredConcepts) ? spec.requiredConcepts : [];
  const oLow = String(ossText || "").toLowerCase();
  const sLow = String(sotaText || "").toLowerCase();
  const sHits = requiredConcepts.filter((c) => sLow.includes(c.toLowerCase())).length;
  const oHits = requiredConcepts.filter((c) => oLow.includes(c.toLowerCase())).length;
  const depthRatio = sLen > 0 ? oLen / sLen : 0;
  const ok = oHits >= Math.max(requiredConcepts.length, sHits) && depthRatio >= 0.72 && oLen >= 700;
  return {
    equivalent: ok,
    reason: ok ? "reasoning_rubric_match" : `reasoning_gap:concepts_${oHits}/${requiredConcepts.length}_depth_${depthRatio.toFixed(2)}`,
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
  if (tier === "strong") {
    return (inTokens / 1e6) * OSS_PRICING_PER_M.strongInputUsd + (outTokens / 1e6) * OSS_PRICING_PER_M.strongOutputUsd;
  }
  return (inTokens / 1e6) * OSS_PRICING_PER_M.fastInputUsd + (outTokens / 1e6) * OSS_PRICING_PER_M.fastOutputUsd;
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
      pairs,
      matches,
      equivalencePct: eqPct,
      ci95LowerPct: ci95Low,
      verdict: ready ? "READY_TO_SWITCH" : "KEEP_ON_SOTA",
      recommendedOssPct,
      activeOssPct,
      sotaAvgMs: pairs > 0 ? Math.round(Number(r.sotaMs || 0) / pairs) : 0,
      ossAvgMs: pairs > 0 ? Math.round(Number(r.ossMs || 0) / pairs) : 0,
      sliceSotaMonthlyUsd: Number(sliceSotaMonthly.toFixed(2)),
      sliceArgoMonthlyUsd: Number(sliceArgoMonthly.toFixed(2)),
    };
  });

  const billCutPct = sotaOnlyMonthlyUsd > 0 ? Number((((sotaOnlyMonthlyUsd - argoMonthlyUsd) / sotaOnlyMonthlyUsd) * 100).toFixed(1)) : 0;
  const switchedSlices = slices.filter((s) => s.verdict === "READY_TO_SWITCH");
  const switchedPairs = switchedSlices.reduce((s, r) => s + r.pairs, 0);
  const switchedMatches = switchedSlices.reduce((s, r) => s + r.matches, 0);

  return {
    monthlyRequests,
    sotaOnlyMonthlyUsd: Number(sotaOnlyMonthlyUsd.toFixed(2)),
    argoMonthlyUsd: Number(argoMonthlyUsd.toFixed(2)),
    monthlySavingsUsd: Number((sotaOnlyMonthlyUsd - argoMonthlyUsd).toFixed(2)),
    billCutPct,
    switchedSliceCount: switchedSlices.length,
    switchedTrafficSharePct: Number(((switchedPairs / totalPairs) * 100).toFixed(1)),
    switchedEquivalencePct: switchedPairs > 0 ? Number(((switchedMatches / switchedPairs) * 100).toFixed(1)) : 0,
    slices,
  };
}
