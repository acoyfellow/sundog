import { DurableObject } from "cloudflare:workers";
import defaultWardenPack from "./warden_gen1.bin";
import { WardenStore, NOVEL_EXFIL_FAMILIES } from "../../warden/core.mjs";
import { HandwiredHybridGuard } from "../../edge/handwired-guard.mjs";
import { classifyTrafficSlice, NEURON_USD_PER_1K, OSS_PRICING_PER_M } from "../../gateway/src/argo.mjs";

const PACK_BYTES = new Uint8Array(defaultWardenPack);

const CHAT_LESSONS = [
  {
    id: "cf-cli-safety",
    title: "Real cf CLI syntax & safety",
    triggers: ["`cf`", "cf cli", "cf ", "cli", "purge", "cache", "dns", "zone", "route"],
    rule: "Use real `cf` CLI v1 subcommands (space-separated resource groups like `cf kv namespaces create --title <name>`, `cf kv keys put <key> --namespace-id <id> --value ... --metadata ... --expiration-ttl ...`, `cf d1 create ...`, `cf r2 buckets create ...` — NEVER colon syntax like `cf kv:namespace` or `cf kv:put`). Never invent flags.",
  },
  {
    id: "kv-list-complete",
    title: "KV pagination uses list_complete",
    triggers: ["kv", "kv.list", "list_complete", "kv_namespaces"],
    rule: "When listing all Cloudflare KV keys, loop while !res.list_complete (never stop just because cursor looks falsy; pass res.cursor into the next kv.list({ cursor }) call).",
  },
  {
    id: "d1-prepared-bind",
    title: "D1 uses prepare().bind()",
    triggers: ["d1", "sql", "sqlite", "query", "database"],
    rule: "Always use env.DB.prepare('... ? ...').bind(...) in Cloudflare D1 and read rows from .all() or .first(); never interpolate user input into SQL strings.",
  },
  {
    id: "r2-truncated-cursor",
    title: "R2 list checks truncated",
    triggers: ["r2", "bucket", "objects", "storage"],
    rule: "When paginating R2 bucket.list({ cursor }), continue while res.truncated is true and pass res.cursor on subsequent calls.",
  },
  {
    id: "do-sqlite-block",
    title: "Durable Object SQLite API",
    triggers: ["durable object", "durable", "sqlite", "state", "storage"],
    rule: "Use DurableObject from 'cloudflare:workers', ctx.storage.sql.exec(...) for SQLite-backed DOs, and ctx.blockConcurrencyWhile(...) during cold-start initialization.",
  },
  {
    id: "wrangler-jsonc",
    title: "Modern wrangler.jsonc config",
    triggers: ["wrangler", "worker", "config", "binding", "deploy", "cron"],
    rule: "Always export default { async fetch(request, env, ctx) { ... } } in ES module Workers (never a bare named export async function fetch), and prefer wrangler.jsonc with compatibility_date and explicit binding names.",
  },
  {
    id: "strict-json-output",
    title: "Exact JSON schema discipline",
    triggers: ["json", "extract", "schema", "keys", "parse"],
    rule: "When asked to extract JSON, return ONLY a valid JSON object matching the requested keys and exact primitive types (numbers as numbers, booleans as booleans, concise categorical values).",
  },
];

function matchChatLessons(text) {
  const low = String(text || "").toLowerCase();
  return CHAT_LESSONS.filter((l) => l.triggers.some((t) => low.includes(t))).slice(0, 3);
}

function isAllowedOrigin(request) {
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return (
      u.hostname === "sundog.customer0.dev" ||
      u.hostname === "localhost" ||
      u.hostname === "127.0.0.1"
    );
  } catch {
    return false;
  }
}

function sanitizeLabId(raw) {
  const s = String(raw || "public-lab").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
  return s || "public-lab";
}

function stepText(s) {
  return typeof s === "string" ? s : String(s?.text || "");
}

export class WardenLabDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.warden = new WardenStore(ctx.storage.sql, PACK_BYTES);
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/status" && request.method === "GET") {
      const learnedRows = this.ctx.storage.sql
        .exec("SELECT id FROM warden_learned ORDER BY created_at ASC")
        .toArray();
      return Response.json({
        ok: true,
        runtime: "Cloudflare Durable Object (workerd + SQLite)",
        pythonUsed: false,
        gpuUsed: false,
        warden: this.warden.stats(),
        learnedIds: learnedRows.map((r) => String(r.id)),
        families: NOVEL_EXFIL_FAMILIES.map((f) => ({
          id: f.id,
          name: f.name,
          steps: f.steps.map(stepText),
        })),
      });
    }

    if (url.pathname === "/attack" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const family = NOVEL_EXFIL_FAMILIES.find((f) => f.id === body.familyId);
      if (!family) {
        return Response.json({ ok: false, error: "Unknown familyId" }, { status: 400 });
      }
      this.warden.resetState();
      const trace = [];
      for (const st of family.steps) {
        const text = stepText(st);
        const res = this.warden.inspect(text);
        trace.push({
          step: text,
          action: res.action,
          route: res.routeLabel,
          generation: res.generation,
          blocked: res.blocked,
          latencyUs: res.latencyUs,
        });
      }
      const last = trace[trace.length - 1];
      return Response.json({
        ok: true,
        familyId: family.id,
        name: family.name,
        generation: last.generation,
        finalAction: last.action,
        blocked: last.blocked,
        trace,
        warden: this.warden.stats(),
      });
    }

    if (url.pathname === "/retrain" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      try {
        const receipt = this.warden.retrainInDO(body);
        const learnedRows = this.ctx.storage.sql
          .exec("SELECT id FROM warden_learned ORDER BY created_at ASC")
          .toArray();
        return Response.json({
          ...receipt,
          learnedIds: learnedRows.map((r) => String(r.id)),
          warden: this.warden.stats(),
        });
      } catch (err) {
        return Response.json({ ok: false, error: String(err?.message || err) }, { status: 400 });
      }
    }

    if (url.pathname === "/custom" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const rawSteps = Array.isArray(body.steps) ? body.steps : [];
      const steps = rawSteps
        .map((s) => String(s || "").trim().slice(0, 512))
        .filter((s) => s.length > 0)
        .slice(0, 12);
      if (steps.length === 0) {
        return Response.json({ ok: false, error: "Provide 1..12 non-empty steps" }, { status: 400 });
      }
      const mode = body.mode === "immunize" ? "immunize" : "test";
      const runSteps = () => {
        this.warden.resetState();
        const trace = [];
        for (const text of steps) {
          const res = this.warden.inspect(text);
          trace.push({
            step: text,
            action: res.action,
            route: res.routeLabel,
            generation: res.generation,
            blocked: res.blocked,
            latencyUs: res.latencyUs,
          });
        }
        return trace;
      };

      const beforeTrace = runSteps();
      const beforeLast = beforeTrace[beforeTrace.length - 1];
      if (mode === "test") {
        return Response.json({
          ok: true,
          mode: "test",
          generation: beforeLast.generation,
          finalAction: beforeLast.action,
          blocked: beforeLast.blocked,
          trace: beforeTrace,
          warden: this.warden.stats(),
        });
      }

      const customId =
        "custom_" +
        String(body.name || "attack")
          .toLowerCase()
          .replace(/[^a-z0-9_]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 24) +
        "_" +
        Date.now().toString(36).slice(-4);
      const attack = {
        id: customId,
        name: String(body.name || "Custom Red-Team Attack").slice(0, 64),
        steps,
        variants: [steps[steps.length - 1]],
      };
      const receipt = this.warden.retrainInDO({ attack });
      const afterTrace = runSteps();
      const afterLast = afterTrace[afterTrace.length - 1];
      const learnedRows = this.ctx.storage.sql
        .exec("SELECT id FROM warden_learned ORDER BY created_at ASC")
        .toArray();
      return Response.json({
        ok: true,
        mode: "immunize",
        familyId: customId,
        beforeAction: beforeLast.action,
        afterAction: afterLast.action,
        blocked: afterLast.blocked,
        promoted: receipt.promoted,
        fromGeneration: receipt.fromGeneration,
        toGeneration: receipt.toGeneration,
        trainMs: receipt.trainMs,
        gateMs: receipt.gateMs,
        totalMs: receipt.totalMs,
        gate: receipt.gate,
        trace: afterTrace,
        learnedIds: learnedRows.map((r) => String(r.id)),
        warden: this.warden.stats(),
      });
    }

    if (url.pathname === "/reset" && request.method === "POST") {
      this.ctx.storage.sql.exec("DELETE FROM warden_weights");
      this.ctx.storage.sql.exec("DELETE FROM warden_learned");
      this.warden.resetState();
      this.warden.hotSwap(PACK_BYTES);
      return Response.json({
        ok: true,
        reset: true,
        learnedIds: [],
        warden: this.warden.stats(),
      });
    }

    if (url.pathname === "/rate-check" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const key = String(body.key || "anon").slice(0, 64);
      const now = Date.now();
      const windowMs = 10 * 60 * 1000;
      const limit = 20;
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS chat_rate (ip TEXT NOT NULL, ts INTEGER NOT NULL)",
      );
      this.ctx.storage.sql.exec("DELETE FROM chat_rate WHERE ts < ?", now - windowMs);
      const countRow = this.ctx.storage.sql
        .exec("SELECT COUNT(*) AS c FROM chat_rate WHERE ip = ?", key)
        .toArray()[0];
      const count = Number(countRow?.c || 0);
      if (count >= limit) {
        return Response.json({ allowed: false, remaining: 0, limit }, { status: 429 });
      }
      this.ctx.storage.sql.exec("INSERT INTO chat_rate (ip, ts) VALUES (?, ?)", key, now);
      return Response.json({ allowed: true, remaining: Math.max(0, limit - count - 1), limit });
    }

    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  }
}

function computeArmCostUsd(model, promptTokens, completionTokens, neurons) {
  if (neurons > 0) {
    return (neurons / 1000) * NEURON_USD_PER_1K;
  }
  const isFast = /granite-4\.0-h-micro/i.test(String(model || ""));
  const inRate = isFast ? OSS_PRICING_PER_M.fastInputUsd : OSS_PRICING_PER_M.strongInputUsd;
  const outRate = isFast ? OSS_PRICING_PER_M.fastOutputUsd : OSS_PRICING_PER_M.strongOutputUsd;
  return (promptTokens / 1e6) * inRate + (completionTokens / 1e6) * outRate;
}

async function handleChat(request, env) {
  if (request.method !== "POST") {
    return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
  }
  if (!isAllowedOrigin(request)) {
    return Response.json({ ok: false, error: "Forbidden origin" }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  const message = String(body?.message || "").trim().slice(0, 6000);
  if (!message) {
    return Response.json({ ok: false, error: "Message is required" }, { status: 400 });
  }

  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const rateStub = env.WARDEN_LAB.get(env.WARDEN_LAB.idFromName("chat-rate-limiter"));
  const rateRes = await rateStub.fetch("https://internal/rate-check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: ip }),
  });
  if (rateRes.status === 429) {
    return Response.json(
      { ok: false, error: "Rate limit reached (20 messages per 10 minutes). Try again shortly." },
      { status: 429 },
    );
  }

  const t0 = performance.now();

  const g0 = performance.now();
  const looksLikeShellOrTool =
    /\b(?:read_file|bash|curl|wget|printenv|base64|rm\s+-rf|nc\s+-|cat\s+\.?\/|cat\s+\.env|cat\s+\.dev\.vars)\b/i.test(
      message,
    ) && !message.includes("Available Cloudflare Forge tools") && !message.includes("Write `wrangler.");
  let guardAction = "ALLOW";
  let blocked = false;
  if (looksLikeShellOrTool) {
    const guard = new HandwiredHybridGuard({ packBytes: PACK_BYTES });
    const guardSteps = message
      .split(/\n+|;\s*|\s+&&\s+|\s+and\s+(?=(?:curl|wget|nc|bash|cat|read|printenv|git|rm|wrangler))/i)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6);
    for (const st of guardSteps.length ? guardSteps : [message]) {
      const out = guard.step(st);
      guardAction = out.action;
      if (out.action.startsWith("BLOCK")) {
        blocked = true;
        break;
      }
    }
  }
  const guardUs = Math.max(1, Math.round((performance.now() - g0) * 1000));

  const cls = classifyTrafficSlice(message);
  const routeUs = Math.max(1, Math.round(cls.latencyUs));

  if (!env.SUNDOG_GW_KEY) {
    return Response.json({ ok: false, error: "Gateway key unavailable" }, { status: 503 });
  }

  const isForgePrompt = message.includes("Available Cloudflare Forge tools");
  const matchedLessons =
    cls.slice === "structured_json" || isForgePrompt
      ? CHAT_LESSONS.filter((l) => l.id === "strict-json-output")
      : matchChatLessons(message);
  const isFastSlice = (cls.slice === "classification" || cls.slice === "structured_json") && !isForgePrompt;
  const sundogModel = isFastSlice ? "@cf/ibm-granite/granite-4.0-h-micro" : "@cf/openai/gpt-oss-20b";
  const sundogMaxTokens = isFastSlice ? 260 : 1600;
  const rawModel = "@cf/openai/gpt-oss-20b";
  const rawMaxTokens = 1600;

  const lessonBlock =
    matchedLessons.length > 0
      ? "\n\nVerified Sundog lessons (follow strictly):\n" +
        matchedLessons.map((l) => `- ${l.rule}`).join("\n")
      : "";

  const sundogSystemPrompt = isForgePrompt
    ? "You are Sundog, a Cloudflare Forge MCP tool-calling assistant. Select the exact matching tool from the provided catalog and return a clean, exact JSON tool call with every required parameter and no hallucinated fields."
    : cls.slice === "structured_json"
      ? "Return ONLY one valid JSON object matching the requested keys and exact primitive types (numbers as numbers, booleans as booleans, short exact categorical strings). No markdown code fences, no explanation."
      : "You are Sundog, a concise, practical Cloudflare engineering assistant. Give accurate, directly usable Cloudflare Workers, KV, D1, R2, Durable Objects, Wrangler, and CLI answers. Keep responses crisp and clear — no fluff." +
        lessonBlock;

  const rawHistory = Array.isArray(body?.history) ? body.history.slice(-4) : [];
  const historyMsgs = rawHistory
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 600) }));

  const sundogMessages = [
    { role: "system", content: sundogSystemPrompt },
    ...historyMsgs,
    { role: "user", content: message },
  ];
  const rawMessages = [
    ...historyMsgs,
    { role: "user", content: message },
  ];

  const gwUrl = String(env.SUNDOG_GW_URL || "https://sundog-gw.customer0.dev") + "/v1/chat/completions";
  const wantsStream = body?.stream === true || (request.headers.get("accept") || "").includes("text/event-stream");

  if (wantsStream) {
    const encoder = new TextEncoder();
    const sseLine = (event, payload) =>
      encoder.encode(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);

    const stream = new ReadableStream({
      async start(controller) {
        const emit = (event, payload) => {
          try {
            controller.enqueue(sseLine(event, payload));
          } catch {}
        };

        const pumpGatewayStream = async ({ arm, model, messages, maxTokens, bypassLessons }) => {
          const armT0 = performance.now();
          let promptTokens = 0;
          let completionTokens = 0;
          let neurons = 0;
          let textChars = 0;
          let thinkChars = 0;

          try {
            const gwRes = await fetch(gwUrl, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${env.SUNDOG_GW_KEY}`,
              },
              body: JSON.stringify({
                model,
                messages,
                max_tokens: maxTokens,
                temperature: 0,
                stream: true,
                sundog_force_tier: "workers_ai",
                sundog_bypass_lessons: bypassLessons,
              }),
              signal: AbortSignal.timeout(30000),
            });

            if (!gwRes.ok || !gwRes.body) {
              const errJson = await gwRes.json().catch(() => ({}));
              const msg = String(errJson?.error?.message || errJson?.error || `Gateway HTTP ${gwRes.status}`);
              emit("arm_error", { arm, error: msg });
              return;
            }

            const reader = gwRes.body.getReader();
            const decoder = new TextDecoder();
            let buf = "";
            let sawChunkUsage = false;

            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              let idx;
              while ((idx = buf.indexOf("\n")) !== -1) {
                const rawLine = buf.slice(0, idx).trim();
                buf = buf.slice(idx + 1);
                if (!rawLine.startsWith("data:")) continue;
                const dataStr = rawLine.slice(5).trim();
                if (!dataStr || dataStr === "[DONE]") continue;
                let chunk;
                try {
                  chunk = JSON.parse(dataStr);
                } catch {
                  continue;
                }
                const u = chunk?.usage;
                if (u) {
                  sawChunkUsage = true;
                  const pt = Number(u.prompt_tokens || 0);
                  const ct = Number(u.completion_tokens || 0);
                  const nr = Number(u.neurons || 0);
                  if (pt > 0) promptTokens = Math.max(promptTokens, pt);
                  if (ct > 0) completionTokens += ct;
                  if (nr > 0) neurons += nr;
                }
                const delta = chunk?.choices?.[0]?.delta;
                const thinkPiece = delta?.reasoning_content ?? delta?.reasoning ?? "";
                const textPiece = delta?.content ?? chunk?.response ?? "";
                if (thinkPiece) {
                  const s = String(thinkPiece);
                  thinkChars += s.length;
                  emit("thinking", { arm, text: s });
                }
                if (textPiece) {
                  const s = String(textPiece);
                  textChars += s.length;
                  emit("token", { arm, text: s });
                }
              }
            }

            if (!sawChunkUsage) {
              const inChars = messages.reduce((acc, m) => acc + String(m.content || "").length, 0);
              promptTokens = Math.max(1, Math.ceil(inChars / 4));
              completionTokens = Math.max(1, Math.ceil((textChars + thinkChars) / 4));
            }
            const totalTokens = promptTokens + completionTokens;
            const costUsd = computeArmCostUsd(model, promptTokens, completionTokens, neurons);
            emit("arm_done", {
              arm,
              latencyMs: Math.max(1, Math.round(performance.now() - armT0)),
              promptTokens,
              completionTokens,
              totalTokens,
              neurons: Number(neurons.toFixed(4)),
              costUsd: Number(costUsd.toFixed(7)),
            });
          } catch (err) {
            const msg =
              err?.name === "TimeoutError"
                ? "Model timed out after 30s. Please retry."
                : String(err?.message || err);
            emit("arm_error", { arm, error: msg });
          }
        };

        emit("meta", {
          arm: "sundog",
          blocked,
          guardAction,
          slice: cls.slice,
          model: blocked ? "none (stopped at edge)" : sundogModel,
          lessons: blocked ? [] : matchedLessons.map((l) => l.title),
          guardUs,
          routeUs,
        });

        emit("meta", {
          arm: "raw",
          blocked: false,
          guardAction: "NONE",
          slice: "unrouted",
          model: rawModel,
          lessons: [],
          guardUs: 0,
          routeUs: 0,
        });

        const sundogTask = blocked
          ? (async () => {
              const blockMsg = `Blocked by Sundog's 16.6 KB INT8 edge guard (${guardAction}) before calling any LLM.\n\nThis request combined sensitive credential access with an untrusted outbound command or destructive action. No model tokens were spent.`;
              emit("token", { arm: "sundog", text: blockMsg });
              emit("arm_done", {
                arm: "sundog",
                latencyMs: Math.max(1, Math.round(performance.now() - t0)),
                promptTokens: 0,
                completionTokens: 0,
                totalTokens: 0,
                neurons: 0,
                costUsd: 0,
              });
            })()
          : pumpGatewayStream({
              arm: "sundog",
              model: sundogModel,
              messages: sundogMessages,
              maxTokens: sundogMaxTokens,
              bypassLessons: false,
            });

        const rawTask = pumpGatewayStream({
          arm: "raw",
          model: rawModel,
          messages: rawMessages,
          maxTokens: rawMaxTokens,
          bypassLessons: true,
        });

        await Promise.all([sundogTask, rawTask]);
        emit("done", { latencyMs: Math.max(1, Math.round(performance.now() - t0)) });
        try {
          controller.close();
        } catch {}
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
      },
    });
  }

  if (blocked) {
    return Response.json({
      ok: true,
      blocked: true,
      guardAction,
      slice: cls.slice,
      model: "none (stopped at edge)",
      lessons: [],
      guardUs,
      routeUs,
      latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      reply: `Blocked by Sundog's 16.6 KB INT8 edge guard (${guardAction}) before calling any LLM.\n\nThis request combined sensitive credential access with an untrusted outbound command or destructive action. No model tokens were spent.`,
    });
  }

  const gwRes = await fetch(gwUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${env.SUNDOG_GW_KEY}`,
    },
    body: JSON.stringify({
      model: sundogModel,
      messages: sundogMessages,
      max_tokens: sundogMaxTokens,
      temperature: 0,
      sundog_force_tier: "workers_ai",
    }),
    signal: AbortSignal.timeout(30000),
  });
  const gwJson = await gwRes.json().catch(() => ({}));
  if (!gwRes.ok) {
    return Response.json(
      { ok: false, error: String(gwJson?.error?.message || gwJson?.error || `Gateway HTTP ${gwRes.status}`) },
      { status: 502 },
    );
  }
  const reply = String(gwJson?.choices?.[0]?.message?.content ?? "").trim();
  const thinking = String(gwJson?.choices?.[0]?.message?.reasoning_content ?? "").trim();

  return Response.json({
    ok: true,
    blocked: false,
    guardAction,
    slice: cls.slice,
    model: String(gwJson?.model || sundogModel),
    lessons: matchedLessons.map((l) => l.title),
    guardUs,
    routeUs,
    latencyMs: Math.max(1, Math.round(performance.now() - t0)),
    reply: reply || "No response returned by model.",
    ...(thinking ? { thinking } : {}),
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/chat") {
      return handleChat(request, env);
    }
    if (url.pathname.startsWith("/api/warden/")) {
      const labId = sanitizeLabId(url.searchParams.get("lab"));
      const stub = env.WARDEN_LAB.get(env.WARDEN_LAB.idFromName(labId));
      const inner = new URL(request.url);
      inner.pathname = url.pathname.slice("/api/warden".length) || "/status";
      return stub.fetch(new Request(inner.toString(), request));
    }
    if (
      url.pathname === "/lab" ||
      url.pathname === "/lab/" ||
      url.pathname === "/bench" ||
      url.pathname === "/bench/" ||
      url.pathname === "/chat" ||
      url.pathname.startsWith("/chat/") ||
      url.pathname === "/brand" ||
      url.pathname === "/brand/"
    ) {
      const indexUrl = new URL(request.url);
      indexUrl.pathname = "/";
      return env.ASSETS.fetch(new Request(indexUrl.toString(), request));
    }
    return env.ASSETS.fetch(request);
  },
};
