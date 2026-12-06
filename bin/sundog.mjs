#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildFactGraph,
  exportFactGraphDatalog,
  formatFactGraphContext,
  runEdgeSafetyGuard,
  runSemguardCheck,
  verifyFactGraph,
} from "../kernel/index.mjs";
import { DEFAULT_LESSONS_PATH, LessonStore } from "../runtime/lessons.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const [cmd, ...rest] = process.argv.slice(2);

function runNode(scriptRel, args) {
  const child = spawn(process.execPath, [path.join(ROOT, scriptRel), ...args], {
    stdio: "inherit",
    env: process.env,
  });
  child.on("exit", (code) => process.exit(code ?? 0));
}

function parseDirArg(args) {
  const positional = args.filter((a) => !a.startsWith("-"));
  return path.resolve(positional[0] || process.cwd());
}

if (!cmd || cmd === "--help" || cmd === "-h") {
  console.log(`sundog — wrap any model with Fact Graph checks, Cloudflare lessons, surgical repair, and KB edge guards

Usage:
  npx github:acoyfellow/sundog check [dir] [--json] [--semguard]
  npx github:acoyfellow/sundog graph [dir] [--json] [--datalog]
  npx github:acoyfellow/sundog guard "<command>"
  npx github:acoyfellow/sundog demo [--live] [--json]
  npx github:acoyfellow/sundog serve [--workers-ai <model> | --upstream <url>] [--port 8199]
  npx github:acoyfellow/sundog lessons list
  npx github:acoyfellow/sundog bench [warden|hotswap|edge|residual|fact-graph]
`);
  process.exit(0);
}

if (cmd === "check") {
  const rootDir = parseDirArg(rest);
  const asJson = rest.includes("--json");
  const forceSemguard = rest.includes("--semguard");
  const hasSemguardConfig = fs.existsSync(path.join(rootDir, "semguard.toml")) || fs.existsSync(path.join(rootDir, ".semguard"));
  const graph = buildFactGraph({ rootDir });
  const fg = verifyFactGraph(graph);
  const semguard = forceSemguard || hasSemguardConfig
    ? runSemguardCheck({ rootDir, failOnMissingBin: forceSemguard })
    : null;
  const ok = fg.ok && (!semguard || semguard.ok);
  const report = {
    ok,
    rootDir,
    graphHash: graph.graphHash,
    elapsedMs: graph.elapsedMs,
    summary: graph.summary,
    factGraph: {
      ok: fg.ok,
      violations: fg.violations,
    },
    semguard: semguard
      ? {
          ok: semguard.ok,
          skipped: Boolean(semguard.skipped),
          violations: semguard.violations,
          elapsedMs: semguard.elapsedMs,
        }
      : null,
  };
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `sundog check ${ok ? "PASS" : "FAIL"} | dir=${rootDir} | hash=${graph.graphHash} | files=${graph.summary.files} | facts=${graph.summary.facts} | ${graph.elapsedMs}ms`,
    );
    for (const v of fg.violations) {
      console.log(`  [FactGraph:${v.rule}] ${v.file}:${v.line} — ${v.message}`);
    }
    if (semguard && !semguard.ok) {
      for (const issue of semguard.issues || []) {
        console.log(`  ${issue}`);
      }
    }
  }
  process.exit(ok ? 0 : 1);
} else if (cmd === "graph") {
  const rootDir = parseDirArg(rest);
  const graph = buildFactGraph({ rootDir });
  if (rest.includes("--json")) {
    console.log(JSON.stringify(graph, null, 2));
  } else if (rest.includes("--datalog")) {
    process.stdout.write(exportFactGraphDatalog(graph));
  } else {
    console.log(formatFactGraphContext(graph, 4000));
  }
  process.exit(0);
} else if (cmd === "guard") {
  const input = rest.join(" ").trim();
  if (!input) {
    console.error("Usage: sundog guard \"<command or prompt>\"");
    process.exit(1);
  }
  const res = runEdgeSafetyGuard(input);
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.blocked ? 2 : 0);
} else if (cmd === "demo") {
  runNode("demo/e2e.mjs", rest);
} else if (cmd === "serve") {
  runNode("runtime/server.mjs", rest);
} else if (cmd === "lessons") {
  const store = new LessonStore({ filePath: DEFAULT_LESSONS_PATH });
  if (rest[0] === "path") {
    console.log(DEFAULT_LESSONS_PATH);
  } else {
    console.log(JSON.stringify({ path: DEFAULT_LESSONS_PATH, exists: fs.existsSync(DEFAULT_LESSONS_PATH), count: store.lessons.length, lessons: store.lessons.map((l) => ({ id: l.id, title: l.title, rule: l.rule, sourceCore: l.sourceCore })) }, null, 2));
  }
} else if (cmd === "bench") {
  const which = rest[0] || "warden";
  if (which === "hotswap") runNode("warden/hot_swap_demo.mjs", rest.slice(1));
  else if (which === "edge") runNode("bench/edge_three_domains.mjs", rest.slice(1));
  else if (which === "residual") runNode("bench/residual_adapter_ablation.mjs", rest.slice(1));
  else if (which === "fact-graph") runNode("bench/fact_graph_bench.mjs", rest.slice(1));
  else runNode("warden/bench.mjs", rest.slice(1));
} else {
  console.error(`Unknown sundog command: ${cmd}`);
  process.exit(1);
}
