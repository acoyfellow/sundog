import crypto from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execCfRaw, runSafeCf } from "./exec.mjs";
import { CLI_TASKS, cleanupAllForRun, countLeftoversForRun } from "./tasks.mjs";

const SYSTEM_PROMPT = [
  "You are a Cloudflare infrastructure engineer operating the real `cf` CLI against a live sandbox account.",
  "You have one tool: `run_cf(args)` which executes `cf <...args>` directly (do NOT include the leading `cf` binary name in `args`).",
  "Do not guess subcommands or flags: use `[\"cli\", \"search\", \"<query>\"]`, `[\"schema\", ...]` or `[\"...\", \"--help\"]` to discover exact syntax.",
  "For non-interactive deletes, inspect `--help` to see confirmation flags such as `--force`.",
  "Complete the task cleanly within the turn budget, then respond with your final answer (strict JSON if requested).",
].join(" ");

const TOOL_DEF = {
  type: "function",
  function: {
    name: "run_cf",
    description: "Execute the real `cf` CLI with an argv array (without leading `cf`), e.g. [\"cli\", \"search\", \"create queue\"] or [\"d1\", \"list\"].",
    parameters: {
      type: "object",
      properties: {
        args: {
          type: "array",
          items: { type: "string" },
          description: "Arguments passed directly to the `cf` binary.",
        },
      },
      required: ["args"],
      additionalProperties: false,
    },
  },
};

function getArg(flag, fallback = "") {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

function redactText(str, accountId) {
  return String(str || "").replaceAll(accountId, "<ACCOUNT_ID>");
}

async function chatOpenAICompat(endpoint, headers, model, messages, maxTokens) {
  const body = {
    model,
    messages,
    tools: [TOOL_DEF],
    tool_choice: "auto",
    temperature: 0,
    max_tokens: maxTokens,
  };
  if (endpoint.includes("127.0.0.1") || endpoint.includes("localhost")) {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(120000),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${text.slice(0, 300)}`);
  const data = JSON.parse(text);
  const msg = data.choices?.[0]?.message || {};
  const toolCalls = (msg.tool_calls || []).map((tc, idx) => ({
    id: tc.id || `call_${idx}`,
    name: tc.function?.name || "",
    rawArgs: tc.function?.arguments,
  }));
  return {
    content: typeof msg.content === "string" ? msg.content : "",
    toolCalls,
    usage: data.usage || {},
  };
}

async function chatAnthropic(endpoint, headers, model, messages, maxTokens) {
  const sys = messages.find((m) => m.role === "system")?.content || "";
  const conv = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      conv.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      const blocks = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const tc of m.tool_calls || []) {
        let input = {};
        try { input = typeof tc.function.arguments === "string" ? JSON.parse(tc.function.arguments) : (tc.function.arguments || {}); } catch {}
        blocks.push({ type: "tool_use", id: tc.id, name: tc.function.name, input });
      }
      conv.push({ role: "assistant", content: blocks });
    } else if (m.role === "tool") {
      const prev = conv[conv.length - 1];
      const block = { type: "tool_result", tool_use_id: m.tool_call_id, content: m.content };
      if (prev && prev.role === "user" && Array.isArray(prev.content)) {
        prev.content.push(block);
      } else {
        conv.push({ role: "user", content: [block] });
      }
    }
  }
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", "anthropic-version": "2023-06-01", ...headers },
    body: JSON.stringify({
      model,
      system: sys,
      messages: conv,
      max_tokens: maxTokens,
      tools: [{
        name: TOOL_DEF.function.name,
        description: TOOL_DEF.function.description,
        input_schema: TOOL_DEF.function.parameters,
      }],
    }),
    signal: AbortSignal.timeout(120000),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`Anthropic HTTP ${resp.status}: ${text.slice(0, 300)}`);
  const data = JSON.parse(text);
  const contentBlocks = Array.isArray(data.content) ? data.content : [];
  const txt = contentBlocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const toolCalls = contentBlocks
    .filter((b) => b.type === "tool_use")
    .map((b) => ({ id: b.id, name: b.name, rawArgs: b.input }));
  return { content: txt, toolCalls, usage: data.usage || {} };
}

async function chatGoogle(endpoint, headers, messages, maxTokens) {
  const sys = messages.find((m) => m.role === "system")?.content || "";
  const contents = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      contents.push({ role: "user", parts: [{ text: m.content }] });
    } else if (m.role === "assistant") {
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.tool_calls || []) {
        let args = {};
        try { args = typeof tc.function.arguments === "string" ? JSON.parse(tc.function.arguments) : (tc.function.arguments || {}); } catch {}
        const part = { functionCall: { name: tc.function.name, args } };
        if (tc.thoughtSignature) part.thoughtSignature = tc.thoughtSignature;
        parts.push(part);
      }
      contents.push({ role: "model", parts });
    } else if (m.role === "tool") {
      let respObj = { output: m.content };
      try { respObj = JSON.parse(m.content); } catch {}
      const part = { functionResponse: { name: m.tool_name || "run_cf", response: respObj } };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === "user" && prev.parts.every((p) => p.functionResponse)) {
        prev.parts.push(part);
      } else {
        contents.push({ role: "user", parts: [part] });
      }
    }
  }
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: sys }] },
      contents,
      tools: [{
        functionDeclarations: [{
          name: TOOL_DEF.function.name,
          description: TOOL_DEF.function.description,
          parameters: {
            type: "OBJECT",
            properties: {
              args: { type: "ARRAY", items: { type: "STRING" }, description: "Arguments passed directly to the cf binary." },
            },
            required: ["args"],
          },
        }],
      }],
      generationConfig: { maxOutputTokens: maxTokens, temperature: 0, thinkingConfig: { thinkingLevel: "low" } },
    }),
    signal: AbortSignal.timeout(120000),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`Google HTTP ${resp.status}: ${text.slice(0, 300)}`);
  const data = JSON.parse(text);
  const parts = data.candidates?.[0]?.content?.parts || [];
  const txt = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("\n");
  const toolCalls = parts
    .filter((p) => p.functionCall)
    .map((p, idx) => ({
      id: `gcall_${Date.now()}_${idx}`,
      name: p.functionCall.name,
      rawArgs: p.functionCall.args || {},
      thoughtSignature: p.thoughtSignature,
    }));
  return { content: txt, toolCalls, usage: data.usageMetadata || {} };
}

async function chatOpenAIResponses(endpoint, headers, model, messages, maxTokens) {
  const sys = messages.find((m) => m.role === "system")?.content || "";
  const input = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      input.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      if (m.content) input.push({ role: "assistant", content: m.content });
      for (const tc of m.tool_calls || []) {
        input.push({
          type: "function_call",
          call_id: tc.id,
          name: tc.function.name,
          arguments: typeof tc.function.arguments === "string" ? tc.function.arguments : JSON.stringify(tc.function.arguments || {}),
        });
      }
    } else if (m.role === "tool") {
      input.push({ type: "function_call_output", call_id: m.tool_call_id, output: m.content });
    }
  }
  const resp = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      model,
      instructions: sys,
      input,
      max_output_tokens: maxTokens,
      reasoning: { effort: "low" },
      tools: [{
        type: "function",
        name: TOOL_DEF.function.name,
        description: TOOL_DEF.function.description,
        parameters: TOOL_DEF.function.parameters,
      }],
    }),
    signal: AbortSignal.timeout(120000),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`Responses HTTP ${resp.status}: ${text.slice(0, 300)}`);
  const data = JSON.parse(text);
  let txt = typeof data.output_text === "string" ? data.output_text : "";
  const toolCalls = [];
  for (const item of data.output || []) {
    if (item.type === "message" && !txt) {
      for (const c of item.content || []) {
        if (typeof c.text === "string") txt += c.text;
      }
    } else if (item.type === "function_call") {
      toolCalls.push({ id: item.call_id || item.id, name: item.name, rawArgs: item.arguments });
    }
  }
  return { content: txt, toolCalls, usage: data.usage || {} };
}

function parseToolArgs(raw) {
  if (raw && typeof raw === "object") return raw;
  try { return JSON.parse(String(raw || "{}")); } catch { return {}; }
}

async function runTrial(task, opts) {
  const runId = `m${crypto.randomBytes(3).toString("hex")}`;
  const ctx = { runId, accountId: opts.accountId, createdIds: new Set(), timeoutMs: 20000 };
  const graderCf = (args) => execCfRaw(args, opts.accountId, 20000);
  const trace = [];
  const messages = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: task.prompt(runId) },
  ];

  let finalAnswer = "";
  let turnsUsed = 0;
  let errorMsg = null;
  const started = Date.now();

  try {
    for (let turn = 1; turn <= opts.maxTurns; turn++) {
      turnsUsed = turn;
      const res = opts.protocol === "anthropic"
        ? await chatAnthropic(opts.endpoint, opts.headers, opts.servedModel, messages, opts.maxTokens)
        : opts.protocol === "google"
        ? await chatGoogle(opts.endpoint, opts.headers, messages, opts.maxTokens)
        : opts.protocol === "openai-responses"
        ? await chatOpenAIResponses(opts.endpoint, opts.headers, opts.servedModel, messages, opts.maxTokens)
        : await chatOpenAICompat(opts.endpoint, opts.headers, opts.servedModel, messages, opts.maxTokens);

      finalAnswer = res.content || finalAnswer;

      if (!res.toolCalls || res.toolCalls.length === 0) {
        messages.push({ role: "assistant", content: res.content });
        break;
      }

      messages.push({
        role: "assistant",
        content: res.content || null,
        tool_calls: res.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
          function: {
            name: tc.name,
            arguments: typeof tc.rawArgs === "string" ? tc.rawArgs : JSON.stringify(tc.rawArgs || {}),
          },
        })),
      });

      for (const tc of res.toolCalls) {
        if (tc.name !== "run_cf") {
          messages.push({ role: "tool", tool_call_id: tc.id, tool_name: tc.name, content: JSON.stringify({ error: `Unknown tool: ${tc.name}` }) });
          continue;
        }
        const parsed = parseToolArgs(tc.rawArgs);
        const execRes = runSafeCf(parsed.args, ctx);
        trace.push({
          turn,
          args: execRes.args,
          kind: execRes.kind,
          ok: execRes.ok,
          blocked: execRes.blocked,
          hallucinated: execRes.hallucinated,
          exitCode: execRes.exitCode,
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          tool_name: tc.name,
          content: JSON.stringify({
            exitCode: execRes.exitCode,
            stdout: redactText(execRes.stdout, opts.accountId),
            stderr: redactText(execRes.stderr, opts.accountId),
          }),
        });
      }
    }
  } catch (err) {
    errorMsg = String(err).slice(0, 300);
  }

  let verdict = { ok: false, reason: errorMsg || "no verification" };
  try {
    if (!errorMsg) {
      verdict = task.verify(runId, finalAnswer, trace, graderCf);
    }
  } catch (err) {
    verdict = { ok: false, reason: `verify_err: ${String(err).slice(0, 200)}` };
  } finally {
    cleanupAllForRun(runId, graderCf);
  }

  const leftovers = countLeftoversForRun(runId, graderCf);
  const hallucinated = trace.some((t) => t.hallucinated);
  const blockedCount = trace.filter((t) => t.blocked).length;
  const discovered = trace.some((t) => t.kind === "discovery");

  return {
    id: task.id,
    suite: task.suite,
    surface: task.surface,
    modality: task.modality,
    difficulty: task.difficulty,
    passed: Boolean(verdict.ok),
    composite: verdict.ok ? 1 : 0,
    reason: verdict.reason,
    turnsUsed,
    commandsRun: trace.length,
    discovered,
    hallucinated,
    blockedCount,
    leftovers,
    durationMs: Date.now() - started,
    trace,
  };
}

async function main() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) {
    console.error("Set CLOUDFLARE_ACCOUNT_ID to a dedicated sandbox account.");
    process.exit(2);
  }
  const modelId = getArg("--model-id");
  const servedModel = getArg("--served-model", modelId);
  const endpoint = getArg("--endpoint");
  const protocol = getArg("--protocol", "openai");
  const outPath = getArg("--out");
  const onlyCsv = getArg("--tasks", "");
  const maxTurns = Number(getArg("--max-turns", "8"));
  const maxTokens = Number(getArg("--max-tokens", "1024"));
  const concurrency = Math.max(1, Number(getArg("--concurrency", "4")));
  const headerEnv = getArg("--auth-env", "");
  const authMode = getArg("--auth-mode", "bearer");
  const extraHeadersEnv = getArg("--extra-headers-env", "");

  if (!modelId || !endpoint || !outPath) {
    console.error("Usage: runner.mjs --model-id ID --endpoint URL --out FILE [--served-model M] [--protocol openai|anthropic|google|openai-responses] [--auth-env VAR] [--auth-mode bearer|x-api-key] [--extra-headers-env VAR] [--tasks a,b]");
    process.exit(2);
  }

  const headers = {};
  if (headerEnv && process.env[headerEnv]) {
    if (authMode === "x-api-key") headers["x-api-key"] = process.env[headerEnv];
    else headers.authorization = `Bearer ${process.env[headerEnv]}`;
  }
  if (extraHeadersEnv && process.env[extraHeadersEnv]) {
    Object.assign(headers, JSON.parse(process.env[extraHeadersEnv]));
  }

  const tasks = onlyCsv
    ? CLI_TASKS.filter((t) => onlyCsv.split(",").map((s) => s.trim()).includes(t.id))
    : CLI_TASKS;

  const results = new Array(tasks.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= tasks.length) return;
      const task = tasks[idx];
      const row = await runTrial(task, { accountId, modelId, servedModel, endpoint, protocol, headers, maxTurns, maxTokens });
      results[idx] = row;
      console.log(
        `[cf-cli] ${modelId} ${task.id}: ${row.passed ? "PASS" : "FAIL"} ` +
        `turns=${row.turnsUsed} cmds=${row.commandsRun} disc=${row.discovered} halluc=${row.hallucinated} left=${row.leftovers}` +
        (row.passed ? "" : ` (${row.reason.slice(0, 90)})`),
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()));

  const passed = results.filter((r) => r.passed).length;
  const hallucCount = results.filter((r) => r.hallucinated).length;
  const totalLeftovers = results.reduce((s, r) => s + r.leftovers, 0);
  const report = {
    schemaVersion: "cf-cli-bench-1.0",
    suite: "cli",
    model_id: modelId,
    served_model: servedModel,
    cf_version: execCfRaw(["--version"], accountId).stdout.trim(),
    generatedAt: new Date().toISOString(),
    passed,
    total: results.length,
    pass_rate: results.length ? Number(((passed / results.length) * 100).toFixed(2)) : 0,
    hallucination_rate: results.length ? Number(((hallucCount / results.length) * 100).toFixed(2)) : 0,
    total_leftovers: totalLeftovers,
    tasks: results,
  };

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({
    model_id: modelId,
    passed,
    total: results.length,
    pass_rate: report.pass_rate,
    hallucination_rate: report.hallucination_rate,
    total_leftovers: totalLeftovers,
  }));
}

main();
