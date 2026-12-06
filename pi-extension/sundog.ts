import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";

const REAL_FILE = fs.realpathSync(fileURLToPath(import.meta.url));
const HERE = path.dirname(REAL_FILE);
const KERNEL_URL = pathToFileURL(path.resolve(HERE, "../kernel/index.mjs")).href;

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
  runEdgeSafetyGuard: (text: string) => { blocked: boolean; guardAction: string; guardUs: number };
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
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return undefined;
    const command = String((event.input as { command?: string })?.command || "");
    if (!command) return undefined;
    const k = await loadKernel();
    const guard = k.runEdgeSafetyGuard(command);
    if (!guard.blocked) return undefined;

    if (!ctx.hasUI) {
      return {
        block: true,
        reason: `Sundog Layer 0.5 guard (${guard.guardUs} us): ${guard.guardAction}`,
      };
    }
    const choice = await ctx.ui.select(
      `Sundog Layer 0.5 guard flagged command (${guard.guardAction}, ${guard.guardUs} us):\n\n  ${command}\n\nAllow?`,
      ["No (block)", "Yes (allow once)"],
    );
    if (choice !== "Yes (allow once)") {
      return {
        block: true,
        reason: `Blocked by Sundog Layer 0.5 guard (${guard.guardAction})`,
      };
    }
    return undefined;
  });

  pi.on("tool_result", async (event, ctx) => {
    if (!["write", "edit", "hashline"].includes(event.toolName)) return undefined;
    if (event.isError) return undefined;
    const rawPath = String((event.input as { path?: string })?.path || "");
    if (rawPath && !/\.(?:ts|tsx|mts|js|mjs|sql|jsonc?)$/i.test(rawPath)) return undefined;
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

  void HERE;
}
