import { attachLessonsTail } from "../../edge/sanitize_helpers.mjs";
import { VerifiedRepairHarness } from "../../runtime/cascade.mjs";
import {
  buildWorkersAiPayload,
  classifyTrafficSlice,
  distillShadowLesson,
  estimateRequestCostUsd,
  estimateWorkersAiCostUsd,
  gradeEquivalence,
  needsStructuredCascade,
  OSS_MODELS,
  selectTierForSlice,
} from "./argo.mjs";

const FAST_CORE = OSS_MODELS.fast;
const VERIFIED_CORE = OSS_MODELS.verified;
const STRONG_CORE = OSS_MODELS.strong;
const REASONING_CORE = OSS_MODELS.reasoning;

async function runCore(env, model, messages, maxTokens, temperature, opts = {}) {
  const payload = buildWorkersAiPayload(model, messages, maxTokens, temperature, opts);
  const res = await env.AI.run(model, payload);
  if (typeof res === "string") return { content: res, reasoning: "", usage: {} };
  if (res?.choices?.[0]?.message) {
    const msg = res.choices[0].message;
    return {
      content: String(msg.content ?? ""),
      reasoning: String(msg.reasoning_content ?? msg.reasoning ?? ""),
      usage: res.usage || {},
    };
  }
  return { content: String(res?.response || JSON.stringify(res || {})), reasoning: "", usage: res?.usage || {} };
}


function extractJsonObject(text) {
  const raw = String(text || "").trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\`\`\`\s*$/i, "").trim();
  try {
    const direct = JSON.parse(raw);
    if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct;
  } catch {}
  const first = raw.indexOf("{");
  const last = raw.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try {
      const sliced = JSON.parse(raw.slice(first, last + 1));
      if (sliced && typeof sliced === "object" && !Array.isArray(sliced)) return sliced;
    } catch {}
  }
  return null;
}

function canonicalizeValue(v) {
  if (Array.isArray(v)) return v.map(canonicalizeValue);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonicalizeValue(v[k])]));
  }
  return v;
}

function buildGatewayVerifier({ mode = "strict_json", requiredKeys = [], allowedTools = [] } = {}) {
  return (res) => {
    const text = String(res?.content || "").trim();
    if (!text) return { ok: false, error: "empty_output" };

    if (mode === "non_empty") {
      return { ok: true, canonical: text };
    }

    const obj = extractJsonObject(text);
    if (!obj) return { ok: false, error: "invalid_json_object" };

    if (mode === "tool_call") {
      const toolName = String(obj.tool || obj.name || "").trim();
      if (!toolName) return { ok: false, error: "missing_tool_name" };
      if (Array.isArray(allowedTools) && allowedTools.length > 0 && !allowedTools.includes(toolName)) {
        return { ok: false, error: `disallowed_tool:${toolName}` };
      }
      const args = obj.args ?? obj.arguments;
      if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) {
        return { ok: false, error: "tool_args_must_be_object" };
      }
      for (const k of requiredKeys) {
        if (!(k in (args || {}))) return { ok: false, error: `missing_arg:${k}` };
      }
      return { ok: true, canonical: JSON.stringify(canonicalizeValue({ tool: toolName, args: args || {} })) };
    }

    for (const k of requiredKeys) {
      if (!(k in obj)) return { ok: false, error: `missing_key:${k}` };
    }
    return { ok: true, canonical: JSON.stringify(canonicalizeValue(obj)) };
  };
}

function isAuthorized(request, env) {
  const key = env.SUNDOG_API_KEY;
  if (!key) return false;
  return request.headers.get("authorization") === `Bearer ${key}`;
}

export async function handleGatewayFetch(request, env) {
  const url = new URL(request.url);

  if (url.pathname === "/" || url.pathname === "/health") {
    return Response.json({
      ok: true,
      service: "sundog-gateway",
      version: "0.94.0",
      fastCore: FAST_CORE,
      verifiedCore: VERIFIED_CORE,
      strongCore: STRONG_CORE,
      reasoningCore: REASONING_CORE,
      hcVerifiedHarness: true,
      argoShadowRouter: true,
      tieredRouting: true,
      shadowDiffSelfHealing: true,
      prefixCacheSafe: true,
      authRequired: true,
    });
  }

  if (!isAuthorized(request, env)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const ns = String(url.searchParams.get("namespace") || "global").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || "global";
  const stub = env.LESSON_DO.get(env.LESSON_DO.idFromName(ns));

  if (url.pathname === "/v1/stats" && request.method === "GET") {
    return Response.json(await stub.stats());
  }

  if (url.pathname === "/v1/lessons" && request.method === "GET") {
    return Response.json({ lessons: await stub.listLessons() });
  }

  if (url.pathname === "/v1/lessons" && request.method === "POST") {
    const body = await request.json();
    const res = await stub.addLesson(body);
    return Response.json(res, { status: res.ok ? 200 : 400 });
  }

  if (url.pathname === "/v1/argo/classify" && request.method === "POST") {
    const body = await request.json();
    return Response.json(classifyTrafficSlice(body?.prompt || ""));
  }

  if (url.pathname === "/v1/argo/report" && request.method === "GET") {
    const monthly = Number(url.searchParams.get("monthly") || 1_000_000);
    return Response.json(await stub.getArgoReport(monthly));
  }

  if (url.pathname === "/v1/argo/cutover" && request.method === "POST") {
    const body = await request.json();
    const res = await stub.setArgoCutover(String(body?.slice || ""), Number(body?.ossPercent ?? 0));
    return Response.json(res, { status: res.ok ? 200 : 400 });
  }

  if (url.pathname === "/v1/argo/shadow" && request.method === "POST") {
    const body = await request.json();
    const prompt = String(body?.prompt || "");
    const sotaContent = String(body?.sotaContent || "");
    const sotaMs = Number(body?.sotaMs || 0);
    const sotaInTokens = Number(body?.sotaInTokens || Math.ceil(prompt.length / 4));
    const sotaOutTokens = Number(body?.sotaOutTokens || Math.ceil(sotaContent.length / 4));
    const cls = classifyTrafficSlice(prompt);
    const slice = body?.slice || cls.slice;
    const plan = selectTierForSlice(slice);
    const autoHealEnabled = body?.autoHeal !== false && url.searchParams.get("autoHeal") !== "0";
    const matched = await stub.match(prompt, 3);
    const baseMessages = [
      { role: "system", content: String(body?.system || "Follow the user's format contract strictly.") },
      { role: "user", content: prompt },
    ];
    const messages = attachLessonsTail(baseMessages, matched);
    const t0 = performance.now();
    let usedModel = plan.model;
    let usedTier = plan.tier;
    let ossOut = await runCore(env, usedModel, messages, body?.max_tokens || plan.maxTokens, 0);
    let escalated = false;
    if (slice === "structured_json" && plan.escalateModel && needsStructuredCascade(ossOut.content, body?.spec?.requiredKeys || [])) {
      escalated = true;
      usedModel = plan.escalateModel;
      usedTier = "reasoning";
      ossOut = await runCore(env, usedModel, messages, 2048, 0);
    }
    const ossMs = Math.round(performance.now() - t0);
    const grade = gradeEquivalence(slice, sotaContent, ossOut.content, body?.spec || null);

    let autoHealed = null;
    if (autoHealEnabled && slice === "structured_json" && !grade.equivalent && sotaContent) {
      const candidate = distillShadowLesson(slice, [
        { sotaText: sotaContent, ossText: ossOut.content, reason: grade.reason, prompt },
      ]);
      if (candidate) {
        const replayMessages = attachLessonsTail(baseMessages, [candidate]);
        const replayOut = await runCore(env, plan.model, replayMessages, body?.max_tokens || plan.maxTokens, 0);
        const replayGrade = gradeEquivalence(slice, sotaContent, replayOut.content, body?.spec || null);
        if (replayGrade.equivalent) {
          const added = await stub.addLesson({
            id: candidate.id,
            title: candidate.title,
            rule: candidate.rule,
            keywords: candidate.keywords,
            sourceCore: "argo-shadow-diff",
          });
          autoHealed = {
            promoted: Boolean(added?.ok),
            lessonId: candidate.id,
            replayPassed: true,
            observedKeys: candidate.observedKeys,
          };
        } else {
          autoHealed = {
            promoted: false,
            lessonId: candidate.id,
            replayPassed: false,
            replayReason: replayGrade.reason,
          };
        }
      }
    }

    const sotaCostUsd = estimateRequestCostUsd(sotaInTokens, sotaOutTokens, "sota");
    const ossCostUsd = estimateWorkersAiCostUsd({
      inTokens: Number(ossOut.usage?.prompt_tokens || sotaInTokens),
      outTokens: Number(ossOut.usage?.completion_tokens || Math.ceil(ossOut.content.length / 4)),
      neurons: Number(ossOut.usage?.neurons || 0),
      tier: usedTier,
    });
    const report = await stub.recordShadowPair({
      slice,
      equivalent: grade.equivalent,
      sotaMs,
      ossMs,
      sotaCostUsd,
      ossCostUsd,
    });
    return Response.json({
      slice,
      classifier: cls,
      ossModel: usedModel,
      ossTier: usedTier,
      escalated,
      matchedLessons: matched.map((l) => l.id),
      ossContent: ossOut.content,
      ossUsage: ossOut.usage || {},
      ossMs,
      grade,
      autoHealed,
      report,
    });
  }

  if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
    const body = await request.json();
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const requestedModel = String(body.model || "sundog-cascade");
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const query = lastUser ? (typeof lastUser.content === "string" ? lastUser.content : JSON.stringify(lastUser.content)) : "";

    const bypassLessons = body.sundog_bypass_lessons === true;
    const matched = bypassLessons ? [] : await stub.match(query, 3);
    const enriched = matched.length > 0 ? attachLessonsTail(messages, matched) : messages;

    if (body.stream === true) {
      const streamModel =
        requestedModel === "sundog-strong"
          ? STRONG_CORE
          : requestedModel.startsWith("@cf/")
            ? requestedModel
            : FAST_CORE;
      const streamTier =
        requestedModel === "sundog-strong"
          ? "strong"
          : requestedModel.startsWith("@cf/")
            ? "direct"
            : "fast";
      const payload = {
        ...buildWorkersAiPayload(streamModel, enriched, body.max_tokens, body.temperature),
        stream: true,
      };
      const aiStream = await env.AI.run(streamModel, payload);
      await stub.record(false, matched.length);
      if (aiStream instanceof ReadableStream) {
        return new Response(aiStream, {
          status: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
            "x-sundog-tier": streamTier,
            "x-sundog-core": streamModel,
            "x-sundog-lessons": String(matched.length),
          },
        });
      }
      const fallbackText =
        typeof aiStream === "string"
          ? aiStream
          : String(aiStream?.choices?.[0]?.message?.content ?? aiStream?.response ?? "");
      const fallbackSse = `data: ${JSON.stringify({ choices: [{ delta: { content: fallbackText } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(fallbackSse, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          "x-sundog-tier": streamTier,
          "x-sundog-core": streamModel,
          "x-sundog-lessons": String(matched.length),
        },
      });
    }

    let tier = "fast";
    let usedModel = FAST_CORE;
    let escalated = false;
    let out;

    if (requestedModel === "sundog-strong") {
      tier = "strong";
      usedModel = STRONG_CORE;
      out = await runCore(env, STRONG_CORE, enriched, body.max_tokens, body.temperature);
    } else if (requestedModel.startsWith("@cf/")) {
      tier = "direct";
      usedModel = requestedModel;
      out = await runCore(env, requestedModel, enriched, body.max_tokens, body.temperature);
    } else {
      out = await runCore(env, FAST_CORE, enriched, body.max_tokens, body.temperature);
      const wantsJson = /json/i.test(query) || messages.some((m) => /ONLY one valid JSON/i.test(String(m.content || "")));
      const looksWeak = !out.content || out.content.trim().length < 24 || (wantsJson && !out.content.includes("{"));
      if (requestedModel === "sundog-cascade" && looksWeak) {
        tier = "strong";
        usedModel = STRONG_CORE;
        escalated = true;
        out = await runCore(env, STRONG_CORE, enriched, body.max_tokens, body.temperature);
      }
    }

    await stub.record(escalated, matched.length);

    return new Response(
      JSON.stringify({
        id: `sundog-gw-${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: usedModel,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: out.content,
              ...(out.reasoning ? { reasoning_content: out.reasoning } : {}),
            },
            finish_reason: "stop",
          },
        ],
        usage: out.usage || {},
        sundog: { tier, escalated, lessonsMatched: matched.map((l) => l.id), prefixCacheSafe: true },
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-sundog-tier": tier,
          "x-sundog-core": usedModel,
          "x-sundog-escalated": String(escalated),
          "x-sundog-lessons": String(matched.length),
        },
      },
    );
  }

  if (url.pathname === "/v1/verified" && request.method === "POST") {
    const body = await request.json();
    const baseMessages = Array.isArray(body?.messages) && body.messages.length
      ? body.messages
      : [{ role: "user", content: String(body?.prompt || "") }];
    const mode = String(body?.mode || "strict_json");
    const requiredKeys = Array.isArray(body?.requiredKeys) ? body.requiredKeys.map(String) : [];
    const allowedTools = Array.isArray(body?.allowedTools) ? body.allowedTools.map(String) : [];
    const model = String(body?.model || VERIFIED_CORE);
    const maxTokens = Math.max(64, Math.min(4096, Number(body?.maxTokens || 512)));
    const requireAgreement = body?.requireAgreement !== false;
    const maxCandidates = Math.max(1, Math.min(5, Number(body?.maxCandidates ?? 4)));
    const maxRepairHops = Math.max(0, Math.min(2, Number(body?.maxRepairHops ?? 1)));

    let totalIn = 0;
    let totalOut = 0;
    const harness = new VerifiedRepairHarness({
      model,
      requireAgreement,
      maxCandidates,
      maxRepairHops,
      callModel: async (m, input, opts) => {
        const msgs = opts.repairHop > 0
          ? [...baseMessages, { role: "user", content: String(input) }]
          : baseMessages;
        const r = await runCore(env, m, msgs, maxTokens, 0, { thinking: opts.thinking });
        totalIn += Number(r.usage?.prompt_tokens || 0);
        totalOut += Number(r.usage?.completion_tokens || 0);
        return r;
      },
      verify: buildGatewayVerifier({ mode, requiredKeys, allowedTools }),
    });

    const out = await harness.run(String(baseMessages[baseMessages.length - 1]?.content || ""));
    const parsed = mode === "non_empty" ? null : extractJsonObject(out.content);
    const costUsd = Number(estimateWorkersAiCostUsd({ inTokens: totalIn, outTokens: totalOut, tier: "verified" }).toFixed(6));

    return new Response(
      JSON.stringify({
        ok: out.ok,
        verified: out.verified,
        model: out.model,
        mode,
        content: out.content,
        parsed,
        canonical: out.canonical,
        choice: out.choice,
        calls: out.calls,
        repairHops: out.repairHops,
        errors: out.errors,
        ms: out.ms,
        usage: {
          prompt_tokens: totalIn,
          completion_tokens: totalOut,
          cost_usd: costUsd,
        },
      }),
      {
        status: out.ok ? 200 : 422,
        headers: {
          "content-type": "application/json",
          "x-sundog-tier": "verified",
          "x-sundog-core": out.model,
          "x-sundog-choice": out.choice,
          "x-sundog-calls": String(out.calls),
          "x-sundog-repairs": String(out.repairHops),
        },
      },
    );
  }

  return Response.json({ error: "not found" }, { status: 404 });
}
