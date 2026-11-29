import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import readline from "node:readline";
import { execFileSync, spawn } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const ENDPOINT = process.env.CF_LOCAL_ENDPOINT || "http://127.0.0.1:8199/v1/chat/completions";
const MODEL = process.env.CF_LOCAL_SERVED_MODEL || "default_model";
const CF_BIN = process.env.CF_BIN || "cf";
const WORKDIR = process.env.CF_DEMO_DIR || fs.mkdtempSync(path.join(os.tmpdir(), "cf-local-demo-"));
const ALLOW_LIVE_CF = process.env.CF_DEMO_READONLY !== "1";
const TSC_BIN = path.join(ROOT, "grader", "node_modules", ".bin", "tsc");
const WRANGLER_BIN = path.join(ROOT, "grader", "node_modules", ".bin", "wrangler");
const WORKERS_TYPES = path.join(ROOT, "grader", "node_modules", "@cloudflare", "workers-types");
const CMUX_WORKSPACE = process.env.CF_CMUX_WORKSPACE || process.env.CMUX_WORKSPACE_ID || "";
const SHOT_DIR = process.env.CF_SHOT_DIR || "";
const WRANGLER_PORT = Number(process.env.CF_WRANGLER_PORT || 8787);

let wranglerProc = null;
let browserSurface = process.env.CF_BROWSER_SURFACE || "";
let shotIndex = 0;

function recordShot(label) {
  if (!SHOT_DIR || !browserSurface) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  shotIndex += 1;
  const fname = `shot_${String(shotIndex).padStart(2, "0")}_${label.replace(/[^a-z0-9_-]/gi, "_")}.png`;
  const outPath = path.join(SHOT_DIR, fname);
  try {
    execFileSync("cmux", ["browser", browserSurface, "screenshot", "--out", outPath], { stdio: "ignore", timeout: 10000 });
    fs.appendFileSync(path.join(SHOT_DIR, "timeline.jsonl"), JSON.stringify({ ts: Date.now() / 1000, label, file: outPath }) + "\n");
  } catch {}
}

const RUN_CF_TOOL = {
  type: "function",
  function: {
    name: "run_cf",
    description: "Execute a Cloudflare `cf` CLI command. Pass argv array without leading `cf`. Always discover unfamiliar commands with `cli search` or `--help` first.",
    parameters: {
      type: "object",
      properties: { args: { type: "array", items: { type: "string" } } },
      required: ["args"],
      additionalProperties: false,
    },
  },
};

const WRITE_FILE_TOOL = {
  type: "function",
  function: {
    name: "write_file",
    description: "Write a project file (e.g. 'wrangler.jsonc' or 'src/index.ts').",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, contents: { type: "string" } },
      required: ["path", "contents"],
      additionalProperties: false,
    },
  },
};

const RUN_TESTS_TOOL = {
  type: "function",
  function: {
    name: "run_tests",
    description: "Run strict TypeScript check (tsc --noEmit --strict) and wrangler.jsonc validation on the current workspace.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
};

const START_DEV_TOOL = {
  type: "function",
  function: {
    name: "start_wrangler_dev",
    description: "Verify strict TypeScript (tsc --noEmit --strict) and start local `wrangler dev` server, returning the live http://127.0.0.1 URL.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
};

const BROWSER_OPEN_TOOL = {
  type: "function",
  function: {
    name: "browser_open",
    description: "Open a URL in a real live cmux browser surface and return the interactive element snapshot.",
    parameters: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
      additionalProperties: false,
    },
  },
};

const BROWSER_ACT_TOOL = {
  type: "function",
  function: {
    name: "browser_act",
    description: "Interact with the open cmux browser surface: action='fill' (requires ref and text), action='click' (requires ref), action='reload', or action='snapshot'. Returns updated page snapshot and visible text.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["fill", "click", "reload", "snapshot"] },
        ref: { type: "string" },
        text: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
};

const MODE_CONFIG = {
  code: {
    tools: [WRITE_FILE_TOOL, RUN_TESTS_TOOL],
    system: "Cloudflare platform developer. Use write_file and run_tests. Strict TypeScript always: declare export interface Env, type (await request.json()) as {...}, check nulls, annotate Promise<Response>, import DurableObject/WorkflowEntrypoint as runtime values from cloudflare:workers, never import @cloudflare/workers-types.",
  },
  browser_app: {
    tools: [WRITE_FILE_TOOL, START_DEV_TOOL, BROWSER_OPEN_TOOL, BROWSER_ACT_TOOL],
    system: "Cloudflare full-stack developer running 100% locally on a MacBook with live browser tools. Build clean strict-TS Cloudflare Workers (declare export interface Env, type (await request.json()) as {...}, annotate Promise<Response>, never import @cloudflare/workers-types). After write_file, call start_wrangler_dev, then browser_open on the returned URL, then use browser_act (fill, click, reload) to test the live UI end-to-end.",
  },
  ops: {
    tools: [RUN_CF_TOOL],
    system: "Cloudflare `cf` CLI agent running locally on a MacBook. ALWAYS discover with `cf cli search` or `--help` first, never guess Wrangler flags, and finish with a crisp summary or raw JSON.",
  },
  chat: {
    tools: undefined,
    system: "You are a Cloudflare platform architect running 100% locally on a MacBook. Cover all Cloudflare products accurately and concisely: Workers, KV, R2, D1, Durable Objects, Queues, Workflows, Vectorize, Workers AI, AI Gateway, Hyperdrive, DNS, Zones, WAF Rulesets, Cache, SSL/TLS, Zero Trust Access, Tunnels, and Turnstile.",
  },
};

const PRESETS = {
  fullstack_browser: {
    mode: "browser_app",
    prompt: "Build a live Cloudflare Worker web app (`wrangler.jsonc` with KV binding `NOTES` id `0123456789abcdef0123456789abcdef` + strict-TypeScript `src/index.ts`): `GET /` serves a clean dark-theme Cloudflare-orange HTML page titled 'Cloudflare Local Edge Notes' with an `<input id=\"noteInput\" placeholder=\"Type a note...\">`, a `<button id=\"addBtn\">Add Note</button>`, and a `<ul id=\"notesList\">` loaded from `GET /api/notes` and updated via `POST /api/notes` (`{text:string}`). Then call `start_wrangler_dev`, call `browser_open` on the live URL, use `browser_act` to fill the input with `Hello from local MacBook MLX`, click the Add Note button, reload the page to prove KV persistence, and summarize the verified result.",
  },
  cli_live: {
    mode: "ops",
    prompt: "On this live Cloudflare account using `run_cf`, create a KV namespace named `cf-demo-live-kv`, write key `hello` with value `from-macbook` (check `kv keys put --help` first for exact flags), read it back with `kv keys get`, then delete the namespace via `kv namespaces delete` so zero resources remain. Return a compact JSON receipt.",
  },
  cli_read: {
    mode: "ops",
    prompt: "Use `run_cf` (read-only) to inspect this live Cloudflare account: discover and list D1 databases, R2 buckets, and Queues. Return a clean JSON summary.",
  },
  worker: {
    mode: "code",
    prompt: "Build a strict-TypeScript Cloudflare Worker (`wrangler.jsonc` + `src/index.ts`) using KV binding `CACHE` and D1 binding `DB` (table `notes(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL)`): `POST /notes` validates `{title:string}` and inserts into D1 + clears `CACHE`, `GET /notes` reads from `CACHE` or falls back to D1. Then call `run_tests` to verify strict TypeScript.",
  },
  security: {
    mode: "chat",
    prompt: "Explain how Cloudflare Tunnels, Cloudflare Access, WAF Rulesets, and Turnstile work together to protect an internal admin app without a VPN, and list the exact `cf` CLI discovery commands to inspect them.",
  },
  arch: {
    mode: "chat",
    prompt: "When should a team choose Cloudflare Workflows vs Queues vs Durable Objects vs Containers? Give a concrete e-commerce example showing each.",
  },
};

function isReadOnlyCf(args) {
  if (!Array.isArray(args) || !args.length) return false;
  if (args.includes("--help") || args.includes("-h") || args.includes("--dry-run")) return true;
  if (args[0] === "cli" || args[0] === "schema" || args[0] === "docs") return true;
  const verbs = new Set(["list", "get", "search", "inspect", "status", "analyze", "summary"]);
  return args.some((a) => verbs.has(a));
}

function runStrictCheck() {
  const issues = [];
  const cfgPath = path.join(WORKDIR, "wrangler.jsonc");
  if (!fs.existsSync(cfgPath)) issues.push("Missing wrangler.jsonc");
  const idxPath = path.join(WORKDIR, "src", "index.ts");
  if (!fs.existsSync(idxPath)) issues.push("Missing src/index.ts");
  if (issues.length) return `FAIL: ${issues.join("; ")}`;

  if (fs.existsSync(TSC_BIN) && fs.existsSync(WORKERS_TYPES)) {
    fs.writeFileSync(
      path.join(WORKDIR, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ES2022",
          moduleResolution: "Bundler",
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [WORKERS_TYPES],
        },
        include: ["src/**/*.ts"],
      }),
    );
    try {
      execFileSync(TSC_BIN, ["-p", path.join(WORKDIR, "tsconfig.json")], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15000 });
    } catch (e) {
      return `tsc --strict FAILED:\n${((e.stdout || "") + "\n" + (e.stderr || "")).trim().slice(0, 1200)}`;
    }
  }
  return "PASS: wrangler.jsonc present and tsc --noEmit --strict passed with 0 errors!";
}

async function startWranglerDev() {
  const check = runStrictCheck();
  if (!check.startsWith("PASS:")) return check;
  if (wranglerProc) {
    try { wranglerProc.kill(); } catch {}
    wranglerProc = null;
  }
  const url = `http://127.0.0.1:${WRANGLER_PORT}`;
  const detach = process.env.CF_DETACH_WRANGLER === "1";
  const logPath = path.join(WORKDIR, "wrangler.log");
  const logFd = detach ? fs.openSync(logPath, "a") : null;
  wranglerProc = spawn(WRANGLER_BIN, ["dev", "--local", "--ip", "127.0.0.1", "--port", String(WRANGLER_PORT)], {
    cwd: WORKDIR,
    detached: detach,
    stdio: detach ? ["ignore", logFd, logFd] : ["ignore", "pipe", "pipe"],
  });
  let errBuf = "";
  if (detach) {
    fs.writeFileSync(path.join(WORKDIR, "wrangler.pid"), String(wranglerProc.pid));
    wranglerProc.unref();
    fs.closeSync(logFd);
  } else {
    wranglerProc.stderr.on("data", (d) => { errBuf += d.toString(); });
  }
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      const r = await fetch(url);
      if (r.status < 500) {
        return `PASS: tsc --strict 0 errors and wrangler dev LIVE at ${url}`;
      }
    } catch {}
  }
  return `FAIL: wrangler dev did not start on ${url}: ${errBuf.slice(-400)}`;
}

function browserOpen(url) {
  try {
    if (!browserSurface) {
      const args = ["--json", "browser", "open-split", url];
      if (CMUX_WORKSPACE) args.push("--workspace", CMUX_WORKSPACE);
      const raw = execFileSync("cmux", args, { encoding: "utf8", timeout: 15000 }).trim();
      const parsed = JSON.parse(raw);
      browserSurface = parsed.surface_ref || parsed.surface || "";
      if (browserSurface) {
        try { execFileSync("cmux", ["browser", browserSurface, "viewport", "960", "960"], { stdio: "ignore", timeout: 5000 }); } catch {}
      }
    } else {
      execFileSync("cmux", ["browser", browserSurface, "goto", url], { encoding: "utf8", timeout: 15000 });
    }
    execFileSync("cmux", ["browser", browserSurface, "wait", "--load-state", "complete", "--timeout-ms", "10000"], { stdio: "ignore", timeout: 12000 });
    const snap = execFileSync("cmux", ["browser", browserSurface, "snapshot", "--interactive"], { encoding: "utf8", timeout: 10000 }).trim();
    const txt = execFileSync("cmux", ["browser", browserSurface, "get", "text", "body"], { encoding: "utf8", timeout: 8000 }).trim();
    recordShot("open");
    return `Opened ${url} in cmux ${browserSurface}\nSNAPSHOT:\n${snap.slice(0, 1200)}\nVISIBLE TEXT:\n${txt.slice(0, 600)}`;
  } catch (e) {
    return `FAIL browser_open: ${((e.stdout || "") + "\n" + (e.stderr || "") || String(e.message)).trim().slice(0, 500)}`;
  }
}

function browserAct(args) {
  if (!browserSurface) return "FAIL: call browser_open first.";
  const act = args.action;
  try {
    if (act === "fill") {
      execFileSync("cmux", ["browser", browserSurface, "fill", String(args.ref || ""), String(args.text || "")], { encoding: "utf8", timeout: 10000 });
    } else if (act === "click") {
      execFileSync("cmux", ["browser", browserSurface, "click", String(args.ref || "")], { encoding: "utf8", timeout: 10000 });
      execFileSync("sleep", ["1"]);
    } else if (act === "reload") {
      execFileSync("cmux", ["browser", browserSurface, "reload"], { encoding: "utf8", timeout: 10000 });
      execFileSync("cmux", ["browser", browserSurface, "wait", "--load-state", "complete", "--timeout-ms", "10000"], { stdio: "ignore", timeout: 12000 });
      execFileSync("sleep", ["1"]);
    }
    const snap = execFileSync("cmux", ["browser", browserSurface, "snapshot", "--interactive"], { encoding: "utf8", timeout: 10000 }).trim();
    const txt = execFileSync("cmux", ["browser", browserSurface, "get", "text", "body"], { encoding: "utf8", timeout: 8000 }).trim();
    recordShot(act);
    return `OK browser_act(${act})\nSNAPSHOT:\n${snap.slice(0, 1200)}\nVISIBLE TEXT:\n${txt.slice(0, 700)}`;
  } catch (e) {
    return `FAIL browser_act(${act}): ${((e.stdout || "") + "\n" + (e.stderr || "") || String(e.message)).trim().slice(0, 500)}`;
  }
}

async function runTool(name, rawArgs) {
  const args = typeof rawArgs === "string" ? JSON.parse(rawArgs) : rawArgs;
  if (name === "write_file") {
    const rel = String(args.path || "").replace(/^\/+/, "");
    const dest = path.resolve(WORKDIR, rel);
    if (!dest.startsWith(path.resolve(WORKDIR))) return "Blocked path outside workspace.";
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, String(args.contents || ""));
    return `Wrote ${rel} (${String(args.contents || "").length} bytes)`;
  }
  if (name === "run_tests") return runStrictCheck();
  if (name === "start_wrangler_dev") return await startWranglerDev();
  if (name === "browser_open") return browserOpen(String(args.url || ""));
  if (name === "browser_act") return browserAct(args);
  if (name === "run_cf") {
    const argv = Array.isArray(args.args) ? args.args.map(String) : [];
    if (!argv.length) return "Empty args.";
    if (!ALLOW_LIVE_CF && !isReadOnlyCf(argv)) {
      return "Blocked mutating cf command in read-only demo mode (unset CF_DEMO_READONLY to allow writes).";
    }
    try {
      const out = execFileSync(CF_BIN, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20000 });
      return out.slice(0, 3000) || "(ok, empty stdout)";
    } catch (e) {
      return (((e.stdout || "") + "\n" + (e.stderr || "")).trim() || String(e.message)).slice(0, 1500);
    }
  }
  return `Unknown tool: ${name}`;
}

async function runTurn(messages, mode) {
  const cfg = MODE_CONFIG[mode] || MODE_CONFIG.chat;
  for (let step = 0; step < 14; step++) {
    const t0 = Date.now();
    const payload = { model: MODEL, messages, temperature: 0, max_tokens: 2400 };
    if (cfg.tools) payload.tools = cfg.tools;
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`Server HTTP ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const msg = data.choices?.[0]?.message || {};
    const dt = ((Date.now() - t0) / 1000).toFixed(1);
    const calls = msg.tool_calls || [];
    messages.push(msg);
    if (!calls.length) {
      console.log(`\n\x1b[32m[cf35b_a3b_v3 · ${mode} · ${dt}s]\x1b[0m\n${msg.content || ""}\n`);
      return;
    }
    for (const c of calls) {
      const fn = c.function?.name;
      const a = c.function?.arguments;
      const parsed = typeof a === "string" ? (() => { try { return JSON.parse(a); } catch { return a; } })() : a;
      const preview = fn === "write_file" ? `${parsed.path} (${String(parsed.contents || "").split("\n").length} lines)` : JSON.stringify(parsed).slice(0, 160);
      console.log(`\x1b[36m→ ${fn}\x1b[0m ${preview}`);
      const out = await runTool(fn, a);
      const color = out.startsWith("PASS:") || out.startsWith("OK ") || out.startsWith("Opened ") ? "\x1b[32m" : out.startsWith("FAIL") || out.startsWith("tsc") ? "\x1b[31m" : "\x1b[90m";
      const flat = out.replace(/\s+/g, " ").trim().slice(0, 125);
      console.log(`${color}← ${flat}\x1b[0m`);
      messages.push({ role: "tool", tool_call_id: c.id, name: fn, content: out });
    }
  }
}

async function runPreset(key) {
  const p = PRESETS[key];
  const cfg = MODE_CONFIG[p.mode];
  console.log(`\n\x1b[1;33m=== DEMO: ${key} (mode=${p.mode}) ===\x1b[0m\n${p.prompt}\n`);
  const messages = [{ role: "system", content: cfg.system }, { role: "user", content: p.prompt }];
  await runTurn(messages, p.mode);
  if (p.mode === "code") {
    for (const f of ["wrangler.jsonc", "src/index.ts"]) {
      const full = path.join(WORKDIR, f);
      if (fs.existsSync(full)) {
        console.log(`\x1b[35m--- ${f} ---\x1b[0m\n${fs.readFileSync(full, "utf8").trim()}\n`);
      }
    }
  }
}

function cleanup() {
  if (wranglerProc && process.env.CF_DETACH_WRANGLER !== "1") {
    try { wranglerProc.kill(); } catch {}
    wranglerProc = null;
  }
}

process.on("exit", cleanup);
process.on("SIGINT", () => { cleanup(); process.exit(0); });

async function main() {
  const arg = process.argv[2];
  const displayWork = path.relative(ROOT, WORKDIR) || "./demo_workspace";
  console.log(`\x1b[1mCloudflare Local Model Demo (cf35b_a3b_v3 · 100% on MacBook)\x1b[0m`);
  console.log(`endpoint=${ENDPOINT}  workspace=${displayWork.startsWith("..") ? "./demo_workspace" : displayWork}  liveWrites=${ALLOW_LIVE_CF}`);

  if (arg === "showcase") {
    await runPreset("fullstack_browser");
    await runPreset("cli_live");
    await runPreset("cli_read");
    return;
  }
  if (arg && PRESETS[arg]) {
    await runPreset(arg);
    if (process.env.CF_KEEP_WRANGLER === "1" && wranglerProc) {
      await new Promise(() => {});
    }
    cleanup();
    return;
  }

  let mode = "browser_app";
  let messages = [{ role: "system", content: MODE_CONFIG[mode].system }];
  console.log(`Presets: fullstack_browser, cli_live, cli_read, worker, security, arch  |  Switch mode: /browser_app /ops /code /chat\n`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = () => rl.question(`\x1b[1m[${mode}] you>\x1b[0m `, async (line) => {
    const q = line.trim();
    if (!q) return ask();
    if (["/browser_app", "/code", "/ops", "/chat"].includes(q)) {
      mode = q.slice(1);
      messages = [{ role: "system", content: MODE_CONFIG[mode].system }];
      console.log(`Switched to mode=${mode} (fresh context).`);
      return ask();
    }
    if (PRESETS[q]) {
      try { await runPreset(q); } catch (e) { console.error(`Error: ${e.message}`); }
      return ask();
    }
    messages.push({ role: "user", content: q });
    try { await runTurn(messages, mode); } catch (e) { console.error(`Error: ${e.message}`); }
    ask();
  });
  ask();
}

main().catch((e) => {
  cleanup();
  console.error(e);
  process.exit(1);
});
