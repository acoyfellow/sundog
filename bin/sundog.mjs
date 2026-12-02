#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

if (!cmd || cmd === "--help" || cmd === "-h") {
  console.log(`sundog — wrap any model with Cloudflare lessons, surgical PATCH repair, and KB edge models

Usage:
  npx github:acoyfellow/sundog demo [--live] [--json]
  npx github:acoyfellow/sundog serve [--workers-ai <model> | --upstream <url>] [--port 8199]
  npx github:acoyfellow/sundog lessons list
  npx github:acoyfellow/sundog bench [warden|hotswap|edge|residual]
`);
  process.exit(0);
}

if (cmd === "demo") {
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
  else runNode("warden/bench.mjs", rest.slice(1));
} else {
  console.error(`Unknown sundog command: ${cmd}`);
  process.exit(1);
}
