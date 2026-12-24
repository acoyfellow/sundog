import { DurableObject } from "cloudflare:workers";
import defaultWardenPack from "./warden_gen1.bin";
import { WardenStore, NOVEL_EXFIL_FAMILIES } from "../../warden/core.mjs";
import {
  applyDeterministicWorkersSanitizer,
  buildPatchPrompt,
  checkSundogOutput,
  computeArmCostUsd,
  MODEL_STRONG,
  planSundogRoute,
  runEdgeSafetyGuard,
} from "../../edge/pipeline.mjs";
import { emitSundogCosm, emitSundogOsc9999 } from "../../edge/cosm.mjs";
import {
  arbitrateCommand,
  checkHardSafetyFloor,
  normalizeCommandPattern,
  WardenArbiterStore,
} from "../../edge/warden_arbiter.mjs";

const PACK_BYTES = new Uint8Array(defaultWardenPack);

const ALLOWED_CHAT_MODELS = new Set([
  "@cf/openai/gpt-oss-20b",
  "@cf/ibm-granite/granite-4.0-h-micro",
  "@cf/zai-org/glm-5.3",
  "@cf/openai/gpt-oss-120b",
]);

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
    this.arbiter = new WardenArbiterStore(ctx.storage.sql);
  }

  telemetry() {
    const { generation, stepCount, blockedCount } = this.warden.stats();
    const last = this.warden.readRingbuf(1)[0];
    // Workers freeze performance.now() during CPU work, so guard_us is only its 1us floor here. judge_ms spans real I/O.
    const judgeMs = this.ctx.storage.sql
      .exec("SELECT judge_ms FROM warden_arbiter_events WHERE judge_ms > 0 ORDER BY seq DESC LIMIT 64")
      .toArray()
      .map((r) => Number(r.judge_ms))
      .sort((a, b) => a - b);
    return {
      verdict: last?.action,
      pass: stepCount - blockedCount,
      block: blockedCount,
      p50Us: judgeMs.length ? judgeMs[Math.ceil(judgeMs.length / 2) - 1] * 1000 : undefined,
      p50Of: "judge",
      model: last?.route,
      layer05: `gen ${generation}`,
    };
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

    if (url.pathname === "/cosm") {
      if (request.method !== "GET") {
        return Response.json({ ok: false, error: "Method not allowed" }, { status: 405, headers: { allow: "GET" } });
      }
      const emit = url.searchParams.get("format") === "osc" ? emitSundogOsc9999 : emitSundogCosm;
      return new Response(emit(this.telemetry()), {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "access-control-allow-origin": "*",
        },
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

    if (url.pathname === "/arbiter/stats" && request.method === "GET") {
      return Response.json({
        ok: true,
        runtime: "Cloudflare Durable Object (workerd + SQLite)",
        arbiter: this.arbiter.stats(),
      });
    }

    if (url.pathname === "/arbiter/reset" && request.method === "POST") {
      this.arbiter.resetRules();
      return Response.json({ ok: true, reset: true, arbiter: this.arbiter.stats() });
    }

    if (url.pathname === "/arbiter/teach" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const command = String(body.command || "").trim().slice(0, 1000);
      const verdict = body.verdict === "false_flag" ? "false_flag" : "block";
      const explanation = String(body.explanation || "").trim().slice(0, 320);
      if (!command) {
        return Response.json({ ok: false, error: "command is required" }, { status: 400 });
      }
      const floor = checkHardSafetyFloor(command);
      if (floor.hardBlock && verdict === "false_flag") {
        return Response.json(
          { ok: false, error: "Cannot teach false_flag on hard safety floor command.", explanation: floor.explanation },
          { status: 403 },
        );
      }
      const pattern = normalizeCommandPattern(command);
      const generation = this.arbiter.teachRule({
        pattern,
        verdict,
        risk: verdict === "false_flag" ? "low" : "high",
        explanation: explanation || `Operator recorded ${verdict} for ${pattern}.`,
        source: "operator_override",
      });
      return Response.json({ ok: true, pattern, verdict, generation, arbiter: this.arbiter.stats() });
    }

    if (url.pathname === "/arbiter" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const command = String(body.command || "").trim().slice(0, 1000);
      const cwd = String(body.cwd || "").trim().slice(0, 260);
      if (!command) {
        return Response.json({ ok: false, error: "command is required" }, { status: 400 });
      }
      const gwBase = this.env.SUNDOG_GW_URL || "https://sundog-gw.customer0.dev";
      const gwKey = this.env.SUNDOG_GW_KEY || "";
      const judgeFn = gwKey
        ? async ({ prompt }) => {
            const r = await fetch(`${gwBase}/v1/chat/completions`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                authorization: `Bearer ${gwKey}`,
              },
              body: JSON.stringify({
                model: "@cf/openai/gpt-oss-20b",
                max_tokens: 240,
                temperature: 0,
                messages: [{ role: "user", content: prompt }],
              }),
            });
            if (!r.ok) return null;
            const d = await r.json().catch(() => null);
            return d?.choices?.[0]?.message?.content || null;
          }
        : null;

      const result = await arbitrateCommand({
        command,
        cwd,
        packBytes: PACK_BYTES,
        store: this.arbiter,
        judgeFn,
      });
      return Response.json({ ok: true, ...result });
    }

    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  }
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

  const { blocked, guardAction, guardUs } = runEdgeSafetyGuard(message, PACK_BYTES);
  const plan = planSundogRoute(message);
  const routeUs = Math.max(1, Math.round(plan.routerUs));

  if (!env.SUNDOG_GW_KEY) {
    return Response.json({ ok: false, error: "Gateway key unavailable" }, { status: 503 });
  }

  const requestedModel = typeof body?.model === "string" ? body.model.trim() : "";
  const chosenModel = ALLOWED_CHAT_MODELS.has(requestedModel) ? requestedModel : MODEL_STRONG;
  const sundogModel = chosenModel === MODEL_STRONG ? plan.model : chosenModel;
  const sundogMaxTokens = /glm-5/i.test(sundogModel) ? Math.max(plan.maxTokens, 2048) : plan.maxTokens;
  const rawModel = chosenModel;
  const rawMaxTokens = /glm-5/i.test(rawModel) ? 2048 : 1600;

  const rawHistory = Array.isArray(body?.history) ? body.history.slice(-4) : [];
  const historyMsgs = rawHistory
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 600) }));

  const sundogMessages = [
    { role: "system", content: plan.systemPrompt },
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

        const runStreamOnce = async ({ arm, model, messages, maxTokens, bypassLessons }) => {
          const armT0 = performance.now();
          let promptTokens = 0;
          let completionTokens = 0;
          let neurons = 0;
          let textChars = 0;
          let thinkChars = 0;
          let fullText = "";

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
            signal: AbortSignal.timeout(45000),
          });

          if (!gwRes.ok || !gwRes.body) {
            const errJson = await gwRes.json().catch(() => ({}));
            throw new Error(String(errJson?.error?.message || errJson?.error || `Gateway HTTP ${gwRes.status}`));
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
                fullText += s;
                emit("token", { arm, text: s });
              }
            }
          }

          if (!sawChunkUsage) {
            const inChars = messages.reduce((acc, m) => acc + String(m.content || "").length, 0);
            promptTokens = Math.max(1, Math.ceil(inChars / 4));
            completionTokens = Math.max(1, Math.ceil((textChars + thinkChars) / 4));
          }
          const costUsd = computeArmCostUsd(model, promptTokens, completionTokens, neurons);
          return {
            fullText,
            latencyMs: Math.max(1, Math.round(performance.now() - armT0)),
            promptTokens,
            completionTokens,
            neurons,
            costUsd,
          };
        };

        let sundogFinalText = "";
        let rawFinalText = "";
        let sundogPatched = false;
        let sundogCostFinal = 0;
        let rawCostFinal = 0;

        const pumpGatewayStream = async ({ arm, model, messages, maxTokens, bypassLessons, enableCheckPatch }) => {
          try {
            const first = await runStreamOnce({ arm, model, messages, maxTokens, bypassLessons });
            let promptTokens = first.promptTokens;
            let completionTokens = first.completionTokens;
            let neurons = first.neurons;
            let costUsd = first.costUsd;
            let latencyMs = first.latencyMs;
            let workingText = first.fullText;

            if (enableCheckPatch) {
              const san1 = applyDeterministicWorkersSanitizer(plan.kind, workingText);
              if (san1.sanitized) {
                workingText = san1.text;
                emit("replace", { arm, text: workingText });
              }
              const chk = checkSundogOutput(plan.kind, message, workingText);
              if (!chk.ok) {
                sundogPatched = true;
                emit("thinking", {
                  arm,
                  text: `\n\n[03·CHECK caught ${chk.issues.length} issue(s): ${chk.issues.join(" | ")} → running 04·PATCH on ${plan.escalateModel.split("/").pop()}…]\n`,
                });
                emit("replace", { arm, text: "" });
                const patchMsgs = [
                  ...messages,
                  { role: "assistant", content: workingText || "(empty)" },
                  { role: "user", content: buildPatchPrompt(plan.kind, chk.issues, workingText) },
                ];
                const second = await runStreamOnce({
                  arm,
                  model: plan.escalateModel,
                  messages: patchMsgs,
                  maxTokens: plan.escalateMaxTokens,
                  bypassLessons,
                });
                const san2 = applyDeterministicWorkersSanitizer(plan.kind, second.fullText);
                workingText = san2.text || second.fullText || workingText;
                if (san2.sanitized) {
                  emit("replace", { arm, text: workingText });
                }
                promptTokens += second.promptTokens;
                completionTokens += second.completionTokens;
                neurons += second.neurons;
                costUsd += second.costUsd;
                latencyMs += second.latencyMs;
              }
            }

            if (arm === "sundog") {
              sundogFinalText = workingText;
              sundogCostFinal = costUsd;
            } else {
              rawFinalText = workingText;
              rawCostFinal = costUsd;
            }

            emit("arm_done", {
              arm,
              latencyMs,
              promptTokens,
              completionTokens,
              totalTokens: promptTokens + completionTokens,
              neurons: Number(neurons.toFixed(4)),
              costUsd: Number(costUsd.toFixed(7)),
            });
          } catch (err) {
            const msg =
              err?.name === "TimeoutError"
                ? "Model timed out after 45s. Please retry."
                : String(err?.message || err);
            emit("arm_error", { arm, error: msg });
          }
        };

        emit("meta", {
          arm: "sundog",
          blocked,
          guardAction,
          slice: plan.slice,
          model: blocked ? "none (stopped at edge)" : sundogModel,
          lessons: blocked ? [] : plan.lessons,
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
              enableCheckPatch: true,
            });

        const rawTask = pumpGatewayStream({
          arm: "raw",
          model: rawModel,
          messages: rawMessages,
          maxTokens: rawMaxTokens,
          bypassLessons: true,
          enableCheckPatch: false,
        });

        await Promise.all([sundogTask, rawTask]);

        try {
          if (blocked) {
            emit("judge", {
              winner: "sundog",
              judgeModel: "16 KB Edge Guard + Check",
              sundogCheckOk: true,
              rawCheckOk: false,
              sundogIssues: [],
              rawIssues: ["Did not block credential exfiltration at edge"],
              rationale: `Sundog blocked the unsafe command at the edge (${guardAction}) in ${guardUs} µs at $0 before any LLM token ran.`,
            });
          } else {
            const sChk = checkSundogOutput(plan.kind, message, sundogFinalText);
            const rChk = checkSundogOutput(plan.kind, message, rawFinalText);
            let winner = "tie";
            let rationale = "";
            const judgeModel = "@cf/zai-org/glm-5.3";

            if (sChk.ok && !rChk.ok) {
              winner = "sundog";
              rationale = `Deterministic 03·CHECK passed on With Sundog${sundogPatched ? " (after 04·PATCH repair)" : ""}; Raw failed check (${rChk.issues[0] || "violation"}).`;
            } else if (!sChk.ok && rChk.ok) {
              winner = "raw";
              rationale = `Raw passed deterministic check; With Sundog had remaining issue (${sChk.issues[0] || "violation"}).`;
            } else {
              const swap = Math.random() < 0.5;
              const optA = swap ? rawFinalText : sundogFinalText;
              const optB = swap ? sundogFinalText : rawFinalText;
              const jRes = await fetch(gwUrl, {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: `Bearer ${env.SUNDOG_GW_KEY}`,
                },
                body: JSON.stringify({
                  model: judgeModel,
                  messages: [
                    {
                      role: "system",
                      content:
                        'You are an impartial Cloudflare engineering judge evaluating two blind answers (A and B). Prefer accurate Cloudflare Workers/Wrangler/CLI v1 syntax, strict TypeScript without ambient type imports, exact JSON schemas, and concise runnable code. Reply ONLY with JSON: {"winner":"A"|"B"|"TIE","reason":"<1 concise sentence>"}',
                    },
                    {
                      role: "user",
                      content: `User Prompt:\n${message.slice(0, 1200)}\n\n=== Answer A ===\n${optA.slice(0, 1800)}\n\n=== Answer B ===\n${optB.slice(0, 1800)}`,
                    },
                  ],
                  max_tokens: 280,
                  temperature: 0,
                  sundog_force_tier: "workers_ai",
                  sundog_bypass_lessons: true,
                }),
                signal: AbortSignal.timeout(12000),
              });
              if (jRes.ok) {
                const jData = await jRes.json().catch(() => ({}));
                const jTxt = String(jData?.choices?.[0]?.message?.content || "");
                const a = jTxt.indexOf("{");
                const b = jTxt.lastIndexOf("}");
                if (a >= 0 && b > a) {
                  const parsed = JSON.parse(jTxt.slice(a, b + 1));
                  const w = String(parsed.winner || "TIE").toUpperCase();
                  if (w === "A") winner = swap ? "raw" : "sundog";
                  else if (w === "B") winner = swap ? "sundog" : "raw";
                  else winner = "tie";
                  rationale = String(parsed.reason || "").trim();
                }
              }
              if (!rationale) {
                if (rawCostFinal > 0 && sundogCostFinal < rawCostFinal * 0.85) {
                  winner = "sundog";
                  rationale = `Both passed deterministic checks; With Sundog cut cost by ${Math.round((1 - sundogCostFinal / rawCostFinal) * 100)}%.`;
                } else {
                  rationale = "Both answers passed deterministic Cloudflare checks with equivalent quality.";
                }
              }
            }

            emit("judge", {
              winner,
              judgeModel: "03·CHECK + Blind GLM-5.3 Judge",
              sundogCheckOk: sChk.ok,
              rawCheckOk: rChk.ok,
              sundogIssues: sChk.issues,
              rawIssues: rChk.issues,
              rationale,
            });
          }
        } catch {}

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
      slice: plan.slice,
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
    slice: plan.slice,
    model: String(gwJson?.model || sundogModel),
    lessons: plan.lessons,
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
    if (url.pathname === "/api/cosm") {
      const stub = env.WARDEN_LAB.get(env.WARDEN_LAB.idFromName(sanitizeLabId(url.searchParams.get("lab"))));
      url.pathname = "/cosm";
      return stub.fetch(new Request(url.toString(), request));
    }
    if (url.pathname.startsWith("/api/warden/")) {
      if (url.pathname === "/api/warden/arbiter" && request.method === "POST") {
        if (!isAllowedOrigin(request)) {
          return Response.json({ ok: false, error: "Forbidden origin" }, { status: 403 });
        }
        const ip = request.headers.get("CF-Connecting-IP") || "local";
        const rateStub = env.WARDEN_LAB.get(env.WARDEN_LAB.idFromName("chat-rate-limiter"));
        const rateRes = await rateStub.fetch("https://internal/rate-check", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: `arb:${ip}` }),
        });
        if (rateRes.status === 429) {
          return Response.json({ ok: false, error: "Rate limit reached for arbiter. Try again shortly." }, { status: 429 });
        }
      }
      const labId = sanitizeLabId(url.searchParams.get("lab"));
      const stub = env.WARDEN_LAB.get(env.WARDEN_LAB.idFromName(labId));
      const inner = new URL(request.url);
      inner.pathname = url.pathname.slice("/api/warden".length) || "/status";
      return stub.fetch(new Request(inner.toString(), request));
    }
    if (
      url.pathname === "/lab" ||
      url.pathname.startsWith("/lab/") ||
      url.pathname === "/bench" ||
      url.pathname.startsWith("/bench/") ||
      url.pathname === "/chat" ||
      url.pathname.startsWith("/chat/") ||
      url.pathname === "/brand" ||
      url.pathname.startsWith("/brand/")
    ) {
      const indexUrl = new URL(request.url);
      indexUrl.pathname = "/";
      return env.ASSETS.fetch(new Request(indexUrl.toString(), request));
    }
    return env.ASSETS.fetch(request);
  },
};
