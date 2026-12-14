import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";

const REAL_FILE = fs.realpathSync(fileURLToPath(import.meta.url));
const HERE = path.dirname(REAL_FILE);
const KERNEL_URL = pathToFileURL(path.resolve(HERE, "../kernel/index.mjs")).href;
const PROMPT_CLAMP_URL = pathToFileURL(path.resolve(HERE, "prompt-clamp.mjs")).href;
const { PROMPT_COMMAND_LINES, PROMPT_LINE_CHARS, PROMPT_WHY_LINES, clampForPrompt } = (await import(PROMPT_CLAMP_URL)) as {
  PROMPT_COMMAND_LINES: number;
  PROMPT_LINE_CHARS: number;
  PROMPT_WHY_LINES: number;
  clampForPrompt: (text: string, maxLines: number, maxLineChars: number) => string;
};

type ClefTarget = { accountId: string; gateway: string; token: string };
type ClefVerdict = { verdict: "false_flag"; risk: "low"; explanation: string };
const CLEF_JUDGE_URL = pathToFileURL(path.resolve(HERE, "clef-judge.mjs")).href;
const { askClefDanger, verdictFromDangerOdds } = (await import(CLEF_JUDGE_URL)) as {
  askClefDanger: (target: ClefTarget, command: string, cwd: string) => Promise<number | null>;
  verdictFromDangerOdds: (pDanger: number, command: string) => ClefVerdict | null;
};

type ArbiterResult = {
  blocked: boolean;
  hardBlock: boolean;
  verdict: string;
  risk: string;
  guardAction: string;
  matchedStep: string;
  pattern: string;
  explanation: string;
  source: string;
  guardUs: number;
  judgeMs: number;
  generation: number;
  learned: boolean;
};

type ArbiterStoreInstance = {
  getGeneration: () => number;
  teachRule: (rule: {
    pattern: string;
    verdict: string;
    risk: string;
    explanation: string;
    source: string;
  }) => number;
  recordEvent: (ev: {
    pattern: string;
    command: string;
    cwd: string;
    guardAction: string;
    verdict: string;
    risk: string;
    explanation: string;
    source: string;
    guardUs: number;
    judgeMs: number;
  }) => void;
  resetRules: () => void;
  forgetRule: (pattern: string) => boolean;
  stats: () => {
    generation: number;
    learnedFalseFlags: number;
    confirmedBlocks: number;
    totalRules: number;
    rules: Array<{ pattern: string; verdict: string; risk: string; explanation: string; source: string; hits: number }>;
    recentEvents: Array<{ seq: number; pattern: string; verdict: string; risk: string; explanation: string; source: string; guard_us: number; judge_ms: number }>;
  };
};

type KernelModule = {
  buildFactGraph: (input: { rootDir?: string }) => {
    graphHash: string;
    elapsedMs: number;
    summary: { files: number; nodes: number; facts: number; bindings: number; tables: number; imports: number };
    files: string[];
  };
  verifyFactGraph: (graph: unknown) => {
    ok: boolean;
    violations: Array<{ rule: string; file: string; line: number; message: string }>;
    issues: string[];
  };
  formatFactGraphContext: (graph: unknown, maxChars?: number) => string;
  inspectCommandFast: (command: string) => { blocked: boolean; guardAction: string; matchedStep: string; guardUs: number };
  arbitrateCommand: (opts: {
    command: string;
    cwd?: string;
    store?: ArbiterStoreInstance | null;
    judgeFn?: ((ctx: { command: string; cwd: string; guardAction: string; matchedStep: string; prompt: string }) => Promise<string | null>) | null;
  }) => Promise<ArbiterResult>;
  WardenArbiterStore: new (sql: { exec: (sql: string, ...params: unknown[]) => { toArray: () => Array<Record<string, unknown>> } }) => ArbiterStoreInstance;
  runSemguardCheck: (opts: { rootDir: string; failOnMissingBin?: boolean }) => {
    ok: boolean;
    skipped: boolean;
    issues: string[];
    elapsedMs: number;
  };
};

let kernelPromise: Promise<KernelModule> | null = null;
function loadKernel(): Promise<KernelModule> {
  if (!kernelPromise) {
    kernelPromise = import(KERNEL_URL) as Promise<KernelModule>;
  }
  return kernelPromise;
}

function createNodeSqliteAdapter(dbPath: string) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  return {
    exec(sql: string, ...params: unknown[]) {
      const trimmed = sql.trim();
      const isSelect = new RegExp("^SELECT\\b", "i").test(trimmed);
      if (params.length === 0 && !isSelect) {
        db.exec(sql);
        return { toArray: () => [] as Array<Record<string, unknown>> };
      }
      const stmt = db.prepare(sql);
      if (isSelect) {
        const rows = stmt.all(...(params as Array<string | number | null>)) as Array<Record<string, unknown>>;
        return { toArray: () => rows };
      }
      stmt.run(...(params as Array<string | number | null>));
      return { toArray: () => [] as Array<Record<string, unknown>> };
    },
  };
}

let cachedStore: ArbiterStoreInstance | null = null;
async function getLocalArbiterStore(): Promise<ArbiterStoreInstance | null> {
  if (cachedStore) return cachedStore;
  try {
    const k = await loadKernel();
    const dbPath = process.env.SUNDOG_WARDEN_DB || path.join(os.homedir(), ".sundog", "warden.sqlite");
    const adapter = createNodeSqliteAdapter(dbPath);
    cachedStore = new k.WardenArbiterStore(adapter);
    return cachedStore;
  } catch {
    return null;
  }
}

function readOddsKeychainToken(): string | null {
  if (process.platform !== "darwin") return null;
  try {
    const out = execFileSync("security", ["find-generic-password", "-a", os.userInfo().username, "-s", "odds-gateway", "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

function readClefTarget(): ClefTarget | null {
  if (process.env.SUNDOG_CLEF === "0") return null;
  try {
    const config = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config", "odds", "config.json"), "utf8")) as {
      accountId?: string;
      gateway?: string;
    };
    const accountId = process.env.ODDS_ACCOUNT_ID || config.accountId;
    const token = process.env.ODDS_TOKEN || readOddsKeychainToken();
    if (!accountId || !token) return null;
    return { accountId, gateway: process.env.ODDS_GATEWAY || config.gateway || "default", token };
  } catch {
    return null;
  }
}

let clefTarget: ClefTarget | null | undefined;

async function runClefSecondOpinion(command: string, cwd: string): Promise<ClefVerdict | null> {
  if (clefTarget === undefined) clefTarget = readClefTarget();
  if (!clefTarget) return null;
  const pDanger = await askClefDanger(clefTarget, command, cwd);
  return pDanger === null ? null : verdictFromDangerOdds(pDanger, command);
}

async function runFastLlmJudge(ctx: {
  command: string;
  cwd: string;
  guardAction: string;
  matchedStep: string;
  prompt: string;
}): Promise<string | null> {
  if (process.env.SUNDOG_ARBITER_LLM === "0") return null;

  const clefVerdict = await runClefSecondOpinion(ctx.command, ctx.cwd);
  if (clefVerdict) return JSON.stringify(clefVerdict);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(process.env.SUNDOG_ARBITER_TIMEOUT_MS || 4500));

  try {
    const anthropicKey = process.env.ANTHROPIC_API_KEY;
    if (anthropicKey) {
      const model = process.env.SUNDOG_ARBITER_MODEL || "claude-haiku-4-5";
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          "anthropic-version": "2023-06-01",
          "x-api-key": anthropicKey,
        },
        body: JSON.stringify({
          model,
          max_tokens: 260,
          messages: [{ role: "user", content: ctx.prompt }],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
        const txt = (data.content || [])
          .filter((c) => c.type === "text")
          .map((c) => c.text || "")
          .join("\n");
        if (txt.trim()) return txt;
      }
    }

    const openaiKey = process.env.OPENAI_API_KEY;
    if (openaiKey) {
      const model = process.env.SUNDOG_ARBITER_MODEL || "gpt-4o-mini";
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: 240,
          temperature: 0,
          messages: [{ role: "user", content: ctx.prompt }],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const txt = data.choices?.[0]?.message?.content || "";
        if (txt.trim()) return txt;
      }
    }

    const remoteUrl = process.env.SUNDOG_ARBITER_URL || "https://sundog.customer0.dev/api/warden/arbiter";
    const remoteRes = await fetch(remoteUrl, {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: ctx.command, cwd: ctx.cwd }),
    });
    if (remoteRes.ok) {
      const data = (await remoteRes.json()) as { verdict?: string; risk?: string; explanation?: string };
      if (data && data.explanation) {
        return JSON.stringify({
          verdict: data.verdict === "false_flag" || data.verdict === "allow_learned" ? "false_flag" : "block",
          risk: data.risk || "medium",
          explanation: data.explanation,
        });
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function findWranglerRoot(startPath: string): string | null {
  let cur = path.resolve(startPath);
  if (fs.existsSync(cur) && fs.statSync(cur).isFile()) {
    cur = path.dirname(cur);
  }
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(cur, "wrangler.jsonc")) || fs.existsSync(path.join(cur, "wrangler.json"))) {
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

async function runProjectCheck(rootDir: string) {
  const k = await loadKernel();
  const graph = k.buildFactGraph({ rootDir });
  const fg = k.verifyFactGraph(graph);
  const hasSemguard = fs.existsSync(path.join(rootDir, "semguard.toml")) || fs.existsSync(path.join(rootDir, ".semguard"));
  const sg = hasSemguard ? k.runSemguardCheck({ rootDir, failOnMissingBin: false }) : null;
  const ok = fg.ok && (!sg || sg.ok);
  const lines = [
    `Sundog Check ${ok ? "PASS" : "FAIL"} (${rootDir}, hash=${graph.graphHash}, ${graph.summary.files} files, ${graph.summary.facts} facts, ${graph.elapsedMs}ms)`,
    ...fg.issues,
    ...(sg && !sg.ok ? sg.issues : []),
  ];
  return { ok, graph, fg, sg, summaryText: lines.join("\n") };
}

export default function sundogExtension(pi: ExtensionAPI) {
  void loadKernel().then((k) => {
    k.inspectCommandFast("echo warm");
    return getLocalArbiterStore();
  });

  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return undefined;
    const command = String((event.input as { command?: string })?.command || "");
    if (!command) return undefined;

    const k = await loadKernel();
    const store = await getLocalArbiterStore();
    const result = await k.arbitrateCommand({
      command,
      cwd: ctx.cwd,
      store,
      judgeFn: runFastLlmJudge,
    });

    if (!result.blocked) {
      if (result.source === "llm_arbiter" || result.source === "heuristic_fallback") {
        if (ctx.hasUI) {
          ctx.ui.notify(
            `Sundog Layer 0.75 allowed false flag (learned gen ${result.generation}, ${result.guardUs} us + ${result.judgeMs} ms): ${clampForPrompt(result.explanation, PROMPT_WHY_LINES, PROMPT_LINE_CHARS)}`,
            "info",
          );
        }
      }
      return undefined;
    }

    const timing = result.judgeMs > 0 ? `${result.guardUs} us guard + ${result.judgeMs} ms judge` : `${result.guardUs} us`;
    const header = `Sundog ${result.hardBlock ? "Hard Safety Floor" : "Layer 0.75"} flagged command (${result.risk} risk · ${result.source} · ${timing})`;

    if (!ctx.hasUI) {
      return {
        block: true,
        reason: `${header}: ${result.explanation} [pattern: ${result.pattern}]`,
      };
    }

    const promptText = [
      header,
      "",
      `Why: ${clampForPrompt(result.explanation, PROMPT_WHY_LINES, PROMPT_LINE_CHARS)}`,
      `Pattern: ${clampForPrompt(result.pattern, 1, PROMPT_LINE_CHARS)}`,
      "",
      `Command: ${clampForPrompt(command, PROMPT_COMMAND_LINES, PROMPT_LINE_CHARS)}`,
      "",
      "How should Sundog handle this?",
    ].join("\n");

    const options = result.hardBlock
      ? ["Block command", "Allow once (do not learn)"]
      : ["Block command (teach Warden: danger)", "Allow once (do not learn)", "Allow & teach Warden (false flag)"];

    const choice = await ctx.ui.select(promptText, options);

    if (choice === "Allow & teach Warden (false flag)" && !result.hardBlock) {
      if (store) {
        const gen = store.teachRule({
          pattern: result.pattern,
          verdict: "false_flag",
          risk: "low",
          explanation: `Operator marked "${result.pattern}" safe: ${result.explanation}`,
          source: "operator_override",
        });
        ctx.ui.notify(`Sundog Warden trained (gen ${gen}): "${result.pattern}" marked safe for future runs.`, "info");
      }
      return undefined;
    }

    if (choice === "Allow once (do not learn)") {
      return undefined;
    }

    if (choice === "Block command (teach Warden: danger)" && store && !result.hardBlock) {
      store.teachRule({
        pattern: result.pattern,
        verdict: "block",
        risk: result.risk,
        explanation: result.explanation,
        source: "operator_confirm_block",
      });
    }

    return {
      block: true,
      reason: `${header}: ${result.explanation}`,
    };
  });

  pi.on("tool_result", async (event, ctx) => {
    if (!["write", "edit", "hashline"].includes(event.toolName)) return undefined;
    if (event.isError) return undefined;
    const rawPath = String((event.input as { path?: string })?.path || "");
    if (rawPath && !new RegExp("\\.(?:ts|tsx|mts|js|mjs|sql|jsonc?)$", "i").test(rawPath)) return undefined;
    const target = rawPath ? path.resolve(ctx.cwd, rawPath) : ctx.cwd;
    const wranglerRoot = findWranglerRoot(target);
    if (!wranglerRoot) return undefined;

    const check = await runProjectCheck(wranglerRoot);
    if (check.ok) return undefined;
    const extra = `\n\n[Sundog Layer 1.5 Fact Graph]\n${check.summaryText}`;
    const existing = Array.isArray(event.content) ? event.content : [];
    return {
      content: [...existing, { type: "text", text: extra }],
    };
  });

  pi.registerCommand("sundog-warden", {
    description: "See and forget Sundog Warden taught rules (/sundog-warden, /sundog-warden list, /sundog-warden reset)",
    handler: async (args, ctx) => {
      const store = await getLocalArbiterStore();
      if (!store) {
        ctx.ui.notify("Sundog Warden SQLite store is unavailable.", "warning");
        return;
      }
      if (args?.trim().toLowerCase() === "reset") {
        store.resetRules();
        ctx.ui.notify("Sundog Warden learned rules reset to generation 1.", "info");
        return;
      }
      const st = store.stats();
      const summary = `Sundog Warden (gen ${st.generation}): ${st.confirmedBlocks} taught blocks, ${st.learnedFalseFlags} taught allows`;
      const label = (r: { verdict: string; pattern: string; hits: number; source: string }) =>
        `${r.verdict === "block" ? "BLOCK" : "ALLOW"} ${clampForPrompt(r.pattern.replace(/\s+/g, " "), 1, Math.max(20, Math.min(100, (process.stdout.columns || 80) - 14)))}`;
      if (args?.trim().toLowerCase() === "list" || !ctx.hasUI) {
        ctx.ui.notify([summary, ...st.rules.map((r) => `  ${label(r)}`)].join("\n"), "info");
        return;
      }
      if (st.rules.length === 0) {
        ctx.ui.notify(`${summary}. Nothing taught yet.`, "info");
        return;
      }
      const done = "Done";
      const byLabel = new Map(st.rules.map((r) => [label(r), r]));
      const choice = await ctx.ui.select(`${summary}\nPick a rule to forget. Newest first.`, [done, ...byLabel.keys()]);
      const picked = choice ? byLabel.get(choice) : undefined;
      if (!picked) return;
      const sure = await ctx.ui.confirm(
        "Forget this rule?",
        `${label(picked)}\n\nWhy it was taught: ${clampForPrompt(picked.explanation, PROMPT_WHY_LINES, PROMPT_LINE_CHARS)}`,
      );
      if (!sure) return;
      store.forgetRule(picked.pattern);
      ctx.ui.notify(`Forgot: ${label(picked)}. Warden will ask again next time.`, "info");
    },
  });

  pi.registerCommand("sundog-check", {
    description: "Run Sundog Fact Graph + optional semguard check on the current project",
    handler: async (args, ctx) => {
      const target = args?.trim() ? path.resolve(ctx.cwd, args.trim()) : findWranglerRoot(ctx.cwd) || ctx.cwd;
      const res = await runProjectCheck(target);
      ctx.ui.notify(res.summaryText, res.ok ? "info" : "warning");
    },
  });

  pi.registerCommand("sundog-graph", {
    description: "Show Sundog compact Layer 0.5 Fact Graph for the current project",
    handler: async (args, ctx) => {
      const k = await loadKernel();
      const target = args?.trim() ? path.resolve(ctx.cwd, args.trim()) : findWranglerRoot(ctx.cwd) || ctx.cwd;
      const g = k.buildFactGraph({ rootDir: target });
      ctx.ui.notify(k.formatFactGraphContext(g, 3000), "info");
    },
  });

  pi.registerTool({
    name: "sundog_check",
    label: "Sundog Fact Graph Check",
    description:
      "Build a deterministic AST + wrangler.jsonc + SQL Fact Graph for a Cloudflare Workers directory and verify bindings, DO migrations, queue handlers, SQL tables, import cycles, and optional semguard rules.",
    parameters: Type.Object({
      dir: Type.Optional(Type.String({ description: "Directory path relative to cwd (defaults to nearest wrangler.jsonc or cwd)" })),
      includeContext: Type.Optional(Type.Boolean({ description: "Include compact Layer 0.5 PROJECT FACT GRAPH summary" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const k = await loadKernel();
      const target = params.dir ? path.resolve(ctx.cwd, params.dir) : findWranglerRoot(ctx.cwd) || ctx.cwd;
      const res = await runProjectCheck(target);
      const text = params.includeContext
        ? `${res.summaryText}\n\n${k.formatFactGraphContext(res.graph, 2400)}`
        : res.summaryText;
      return {
        content: [{ type: "text", text }],
        details: {
          ok: res.ok,
          rootDir: target,
          graphHash: res.graph.graphHash,
          violations: res.fg.violations,
        },
      };
    },
  });
}
