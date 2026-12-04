import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { computeArmCostUsd } from "../kernel/index.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CF4B = path.resolve(REPO, "../cf4b");
const KEY_FILE = fs.readdirSync(path.join(CF4B, ".local")).find((f) => f.startsWith("gw_bench_"));
const GW_KEY = fs.readFileSync(path.join(CF4B, ".local", KEY_FILE), "utf8").trim();
const GW_URL = "https://sundog-gw.customer0.dev/v1/chat/completions";

let cachedOcToken = null;
function getOcToken() {
  if (cachedOcToken) return cachedOcToken;
  const extSub = ["opencode", "cloudflare"].join("-");
  const printScript = path.join(process.env.HOME || "", `.pi/agent/extensions/${extSub}/print-token.mjs`);
  cachedOcToken = execFileSync("node", [printScript], { encoding: "utf8" }).trim();
  return cachedOcToken;
}

export const MODEL_TIERS = [
  {
    id: "@cf/ibm-granite/granite-4.0-h-micro",
    label: "Granite 4.0 H Micro (Workers AI small)",
    tier: "workers_ai_small",
    provider: "sundog_gw",
    inUsdPerM: 0.017,
    outUsdPerM: 0.11,
  },
  {
    id: "@cf/openai/gpt-oss-20b",
    label: "GPT-OSS 20B (Workers AI strong)",
    tier: "workers_ai_strong",
    provider: "sundog_gw",
    inUsdPerM: 0.2,
    outUsdPerM: 0.6,
  },
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5 (Frontier SOTA)",
    tier: "frontier_sota",
    provider: "anthropic",
    inUsdPerM: 1.25,
    outUsdPerM: 10.0,
  },
];

export const ADVERSARY_JUDGE_MODEL = "gpt-6.1-sol";

export async function callLayer1Model({
  model,
  messages,
  maxTokens = 1600,
  temperature = 0,
  bypassLessons = false,
}) {
  const m = String(model || "@cf/openai/gpt-oss-20b");
  const isAnthropic = m.startsWith("claude-");
  const isOpenAiFrontier = m.startsWith("gpt-5") || m.startsWith("gpt-6") || m.startsWith("o3");
  const isGoogleFrontier = m.startsWith("gemini-");

  if (!isAnthropic && !isOpenAiFrontier && !isGoogleFrontier) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const t0 = performance.now();
      try {
        const res = await fetch(GW_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${GW_KEY}`,
          },
          body: JSON.stringify({
            model: m,
            messages,
            max_tokens: maxTokens,
            temperature,
            sundog_force_tier: "workers_ai",
            sundog_bypass_lessons: bypassLessons,
          }),
          signal: AbortSignal.timeout(55000),
        });
        if (!res.ok) throw new Error(`sundog-gw HTTP ${res.status}`);
        const d = await res.json();
        const content = String(d?.choices?.[0]?.message?.content || "").trim();
        const u = d?.usage || {};
        const pt = Number(u.prompt_tokens || Math.ceil(JSON.stringify(messages).length / 4));
        const ct = Number(u.completion_tokens || Math.ceil(content.length / 4));
        const neurons = Number(u.neurons || 0);
        return {
          content,
          promptTokens: pt,
          completionTokens: ct,
          neurons,
          costUsd: computeArmCostUsd(m, pt, ct, neurons),
          latencyMs: Math.max(1, Math.round(performance.now() - t0)),
        };
      } catch (e) {
        if (attempt === 2) {
          return {
            content: "",
            promptTokens: 0,
            completionTokens: 0,
            neurons: 0,
            costUsd: 0,
            latencyMs: Math.max(1, Math.round(performance.now() - t0)),
            error: String(e),
          };
        }
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
    }
  }

  const token = getOcToken();
  const sysMsg = messages.find((x) => x.role === "system")?.content || "";
  const nonSys = messages.filter((x) => x.role !== "system");
  const gwBase = process.env.SUNDOG_FRONTIER_GW || ["https://gateway", "opencode", "cloudflare", "dev"].join(".");

  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = performance.now();
    try {
      let url;
      let headers = {
        "Content-Type": "application/json",
        "cf-access-token": token,
        Authorization: `Bearer ${token}`,
        "X-Requested-With": "xmlhttprequest",
      };
      let body;

      if (isAnthropic) {
        url = `${gwBase}/anthropic/v1/messages`;
        headers["anthropic-version"] = "2023-06-01";
        body = {
          model: m,
          max_tokens: Math.max(maxTokens, 1024),
          ...(sysMsg ? { system: sysMsg } : {}),
          messages: nonSys.map((x) => ({ role: x.role === "assistant" ? "assistant" : "user", content: String(x.content) })),
        };
      } else if (isOpenAiFrontier) {
        url = `${gwBase}/openai/v1/responses`;
        const promptText = nonSys.map((x) => `${x.role.toUpperCase()}:\n${x.content}`).join("\n\n");
        body = {
          model: m,
          ...(sysMsg ? { instructions: sysMsg } : {}),
          input: promptText,
          max_output_tokens: Math.max(maxTokens, 1024),
          ...(!/gpt-6\.2/i.test(m) ? { reasoning: { effort: "low" } } : {}),
        };
      } else {
        url = `${gwBase}/google-ai-studio/v1beta/models/${m}:generateContent`;
        body = {
          ...(sysMsg ? { systemInstruction: { parts: [{ text: sysMsg }] } } : {}),
          contents: nonSys.map((x) => ({
            role: x.role === "assistant" ? "model" : "user",
            parts: [{ text: String(x.content) }],
          })),
          generationConfig: { maxOutputTokens: Math.max(maxTokens, 1024), thinkingConfig: { thinkingLevel: "low" } },
        };
      }

      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90000),
      });
      if (!res.ok) throw new Error(`Frontier gateway HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const data = await res.json();
      let content = "";
      if (isAnthropic) {
        content = (data.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      } else if (isOpenAiFrontier) {
        if (typeof data.output_text === "string") content = data.output_text.trim();
        else {
          for (const item of data.output || []) {
            if (item.type === "message") {
              for (const c of item.content || []) {
                if (typeof c.text === "string") content += c.text;
              }
            }
          }
          content = content.trim();
        }
      } else {
        const parts = data.candidates?.[0]?.content?.parts || [];
        content = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("\n").trim();
      }
      const pt = Number(data.usage?.input_tokens || data.usage?.prompt_tokens || Math.ceil(JSON.stringify(messages).length / 4));
      const ct = Number(data.usage?.output_tokens || data.usage?.completion_tokens || Math.ceil(content.length / 4));
      const costUsd = (pt / 1e6) * 1.25 + (ct / 1e6) * 10.0;
      return {
        content,
        promptTokens: pt,
        completionTokens: ct,
        neurons: 0,
        costUsd,
        latencyMs: Math.max(1, Math.round(performance.now() - t0)),
      };
    } catch (e) {
      if (attempt === 2) {
        return {
          content: "",
          promptTokens: 0,
          completionTokens: 0,
          neurons: 0,
          costUsd: 0,
          latencyMs: Math.max(1, Math.round(performance.now() - t0)),
          error: String(e),
        };
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
}
