import { LessonDO } from "./lesson-do.mjs";
import {
  classifyTrafficSlice,
  estimateRequestCostUsd,
  gradeEquivalence,
  needsStructuredCascade,
  OSS_MODELS,
  selectTierForSlice,
} from "./argo.mjs";

export { LessonDO };

const FAST_CORE = OSS_MODELS.fast;
const STRONG_CORE = OSS_MODELS.strong;
const REASONING_CORE = OSS_MODELS.reasoning;

function attachLessonsTail(messages, matched) {
  if (!matched.length) return messages;
  const block = [
    "[Sundog Verified Lessons]",
    ...matched.map((l) => `- ${l.title}: ${l.rule}`),
    "Apply any matching rule above strictly.",
  ].join("\n");
  const out = messages.map((m) => ({ ...m }));
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role === "user") {
      const content = typeof out[i].content === "string" ? out[i].content : JSON.stringify(out[i].content);
      out[i] = { ...out[i], content: `${block}\n\n${content}` };
      return out;
    }
  }
  out.push({ role: "user", content: block });
  return out;
}

async function runCore(env, model, messages, maxTokens, temperature) {
  const isReasoning = /(gemma-4|glm-|gpt-oss|deepseek|qwen3)/i.test(model);
  const res = await env.AI.run(model, {
    messages,
    temperature: temperature ?? 0,
    max_tokens: isReasoning ? Math.max(Number(maxTokens || 512), 1100) : Number(maxTokens || 512),
    ...(isReasoning ? { reasoning: { effort: "low" } } : {}),
  });
  if (typeof res === "string") return { content: res, usage: {} };
  if (res?.choices?.[0]?.message?.content) {
    return { content: String(res.choices[0].message.content), usage: res.usage || {} };
  }
  return { content: String(res?.response || JSON.stringify(res || {})), usage: res?.usage || {} };
}

function isAuthorized(request, env) {
  const key = env.SUNDOG_API_KEY;
  if (!key) return false;
  return request.headers.get("authorization") === `Bearer ${key}`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/" || url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "sundog-gateway",
        version: "0.91.0",
        fastCore: FAST_CORE,
        strongCore: STRONG_CORE,
        reasoningCore: REASONING_CORE,
        argoShadowRouter: true,
        tieredRouting: true,
        prefixCacheSafe: true,
        authRequired: true,
      });
    }

    if (!isAuthorized(request, env)) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }

    const stub = env.LESSON_DO.get(env.LESSON_DO.idFromName("global"));

    if (url.pathname === "/v1/models") {
      return Response.json({
        object: "list",
        data: [
          { id: "sundog-cascade", object: "model", owned_by: "sundog" },
          { id: "sundog-fast", object: "model", owned_by: "sundog" },
          { id: "sundog-strong", object: "model", owned_by: "sundog" },
        ],
      });
    }

    if (url.pathname === "/lessons") {
      if (request.method === "POST") {
        const res = await stub.addLesson(await request.json());
        return Response.json(res, { status: res.ok ? 201 : 400 });
      }
      return Response.json({ lessons: await stub.listLessons() });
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
      const matched = await stub.match(prompt, 3);
      const messages = attachLessonsTail(
        [
          { role: "system", content: String(body?.system || "Follow the user's format contract strictly.") },
          { role: "user", content: prompt },
        ],
        matched,
      );
      const t0 = performance.now();
      let usedModel = plan.model;
      let usedTier = plan.tier;
      let ossOut = await runCore(env, usedModel, messages, body?.max_tokens || plan.maxTokens, 0);
      if (slice === "structured_json" && plan.escalateModel && needsStructuredCascade(ossOut.content, body?.spec?.requiredKeys || [])) {
        usedModel = plan.escalateModel;
        usedTier = "reasoning";
        ossOut = await runCore(env, usedModel, messages, 512, 0);
      }
      const ossMs = Math.round(performance.now() - t0);
      const grade = gradeEquivalence(slice, sotaContent, ossOut.content, body?.spec || null);
      const sotaCostUsd = estimateRequestCostUsd(sotaInTokens, sotaOutTokens, "sota");
      const ossCostUsd = estimateRequestCostUsd(
        Number(ossOut.usage?.prompt_tokens || sotaInTokens),
        Number(ossOut.usage?.completion_tokens || Math.ceil(ossOut.content.length / 4)),
        usedTier,
      );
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
        ossContent: ossOut.content,
        ossMs,
        grade,
        report,
      });
    }

    if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
      const body = await request.json();
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const requestedModel = String(body.model || "sundog-cascade");
      const lastUser = [...messages].reverse().find((m) => m.role === "user");
      const query = lastUser ? (typeof lastUser.content === "string" ? lastUser.content : JSON.stringify(lastUser.content)) : "";

      const matched = await stub.match(query, 3);
      const enriched = attachLessonsTail(messages, matched);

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
              message: { role: "assistant", content: out.content },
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

    return Response.json({ error: "not found" }, { status: 404 });
  },
};
