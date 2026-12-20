import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel, Worker, receiveMessageOnPort } from "node:worker_threads";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const ALCHEMY_NM = path.join(REPO, "alchemy-bench", "node_modules");
const requireFromAlchemy = createRequire(path.join(REPO, "alchemy-bench", "package.json"));
// TypeScript (~9 MB typescript.js) is loaded lazily, so a process that only uses the tsrs backend never pays for it.
let ts = null;
let COMPILER_OPTIONS = null;

function loadTs() {
  if (ts) return ts;
  ts = requireFromAlchemy("typescript");
  COMPILER_OPTIONS = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  return ts;
}

const VIRTUAL_ENTRY = path.join(REPO, "alchemy-bench", "src", "__virtual_entry__.ts");
const WORKERS_TYPES_DTS = path.join(ALCHEMY_NM, "@cloudflare", "workers-types", "index.d.ts");

const CLOUDFLARE_WORKERS_AMBIENT_STUB = `
declare module "cloudflare:workers" {
  export class DurableObject<Env = any> {
    protected ctx: DurableObjectState;
    protected env: Env;
    constructor(ctx: DurableObjectState, env: Env);
    fetch?(request: Request): Response | Promise<Response>;
    alarm?(): void | Promise<void>;
    webSocketMessage?(ws: WebSocket, message: string | ArrayBuffer): void | Promise<void>;
    webSocketClose?(ws: WebSocket, code: number, reason: string, wasClean: boolean): void | Promise<void>;
    webSocketError?(ws: WebSocket, error: unknown): void | Promise<void>;
  }
  export class WorkerEntrypoint<Env = any> {
    protected ctx: ExecutionContext;
    protected env: Env;
    fetch?(request: Request): Response | Promise<Response>;
  }
  export class WorkflowEntrypoint<Env = any, Params = any> {
    protected ctx: ExecutionContext;
    protected env: Env;
    run?(event: WorkflowEvent<Params>, step: WorkflowStep): Promise<unknown>;
  }
}
`;

const VIRTUAL_STUB_PATH = path.join(REPO, "alchemy-bench", "src", "__cf_workers_stub__.d.ts");
const sourceFileCache = new Map();
let defaultHost = null;
let warmProgram = null;

function getBaseHost() {
  if (defaultHost) return defaultHost;
  defaultHost = ts.createCompilerHost(COMPILER_OPTIONS, true);
  return defaultHost;
}

// Backend selection. "tsc" (default) is the TypeScript 5.x compiler API with warm-program reuse. "tsrs" is
// @tsrs/wasm (Apache-2.0 Rust port of TypeScript 7.1, run as WebAssembly on a persistent worker thread). Choose with
// options.backend or SUNDOG_TS_BACKEND; both return the same { ok, errors, diagnostics, elapsedMs } shape.
export const TS_BACKENDS = Object.freeze(["tsc", "tsrs"]);

export function resolveTsBackend(options = {}) {
  const raw = String(options.backend || process.env.SUNDOG_TS_BACKEND || "tsc").toLowerCase();
  if (!TS_BACKENDS.includes(raw)) {
    throw new Error(`Unknown Sundog TypeScript backend "${raw}". Expected one of: ${TS_BACKENDS.join(", ")}.`);
  }
  return raw;
}

function normalizeEntries(filesMap) {
  return Array.isArray(filesMap)
    ? filesMap.map((f) => [f.path, f.content])
    : Object.entries(filesMap || {});
}

export function typecheckWorkersFiles(filesMap, options = {}) {
  if (resolveTsBackend(options) === "tsrs") return typecheckWorkersFilesTsrs(filesMap);
  return typecheckWorkersFilesTsc(filesMap);
}

function typecheckWorkersFilesTsc(filesMap) {
  const t0 = performance.now();
  loadTs();
  const base = getBaseHost();
  const entries = normalizeEntries(filesMap);
  const virtualFiles = new Map();
  const virtualDirs = new Set();
  const targetAbsPaths = [];
  const absToRel = new Map();

  virtualFiles.set(path.normalize(VIRTUAL_STUB_PATH), CLOUDFLARE_WORKERS_AMBIENT_STUB);
  virtualDirs.add(path.dirname(path.normalize(VIRTUAL_STUB_PATH)));
  for (const [rel, body] of entries) {
    const cleanRel = String(rel || "src/__virtual_entry__.ts").replace(new RegExp("^\\.?/"), "");
    const abs = path.normalize(path.join(REPO, "alchemy-bench", cleanRel));
    virtualFiles.set(abs, String(body || "") + "\n");
    targetAbsPaths.push(abs);
    absToRel.set(abs, cleanRel);
    let dir = path.dirname(abs);
    while (dir && dir.startsWith(REPO)) {
      virtualDirs.add(dir);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  const virtualSourceFiles = new Map();
  for (const [abs, txt] of virtualFiles.entries()) {
    virtualSourceFiles.set(abs, ts.createSourceFile(abs, txt, ts.ScriptTarget.ES2022, true));
  }

  const host = {
    ...base,
    directoryExists(dirName) {
      const norm = path.normalize(dirName);
      if (virtualDirs.has(norm)) return true;
      return base.directoryExists ? base.directoryExists(dirName) : false;
    },
    fileExists(fileName) {
      const norm = path.normalize(fileName);
      if (virtualFiles.has(norm)) return true;
      if (sourceFileCache.has(norm)) return true;
      return base.fileExists(fileName);
    },
    readFile(fileName) {
      const norm = path.normalize(fileName);
      if (virtualFiles.has(norm)) return virtualFiles.get(norm);
      return base.readFile(fileName);
    },
    getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile) {
      const norm = path.normalize(fileName);
      if (virtualSourceFiles.has(norm)) return virtualSourceFiles.get(norm);
      if (!shouldCreateNewSourceFile && sourceFileCache.has(norm)) {
        return sourceFileCache.get(norm);
      }
      const sf = base.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
      if (sf && !virtualFiles.has(norm)) {
        sourceFileCache.set(norm, sf);
      }
      return sf;
    },
    getCurrentDirectory() {
      return path.join(REPO, "alchemy-bench");
    },
  };

  const rootNames = [WORKERS_TYPES_DTS, VIRTUAL_STUB_PATH, ...targetAbsPaths];
  const program = ts.createProgram(rootNames, COMPILER_OPTIONS, host, warmProgram || undefined);
  warmProgram = program;

  const multi = targetAbsPaths.length > 1;
  const errors = [];
  for (const abs of targetAbsPaths) {
    const sf = program.getSourceFile(abs);
    if (!sf) continue;
    const diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)];
    const relLabel = absToRel.get(abs) || "";
    for (const d of diags) {
      const msg = ts.flattenDiagnosticMessageText(d.messageText, " ");
      let loc = "";
      if (d.file && typeof d.start === "number") {
        const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
        loc = `line ${line + 1}:${character + 1}`;
      }
      const prefix = multi && relLabel ? `${relLabel}: ` : "";
      errors.push(`${prefix}TS${d.code}${loc ? ` (${loc})` : ""}: ${msg}`);
    }
  }

  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  return {
    ok: errors.length === 0,
    errors,
    diagnostics: errors,
    elapsedMs,
    cachedSourceFiles: sourceFileCache.size,
    backend: "tsc",
  };
}

// ---- tsrs backend (@tsrs/wasm) ------------------------------------------------------------------------------
// The worker owns the compiled module; this thread posts one request and blocks on Atomics.wait, so the call stays
// synchronous like the tsc backend. Virtual files overlay the real alchemy-bench tree, so module resolution of
// alchemy/@alchemy.run/* and @cloudflare/workers-types matches the tsc backend exactly.
const TSRS_ARGS = [
  "--ignoreConfig",
  "--noEmit",
  "--strict",
  "--skipLibCheck",
  "--target", "es2022",
  "--lib", "es2022",
  "--module", "esnext",
  "--moduleResolution", "bundler",
  "--types", "",
  "--pretty", "false",
];
const TSRS_TIMEOUT_MS = 60000;
let tsrsBridge = null;

function startTsrsBridge() {
  if (tsrsBridge) return tsrsBridge;
  let pkgJson;
  try {
    pkgJson = requireFromAlchemy.resolve("@tsrs/wasm/package.json");
  } catch {
    throw new Error("tsrs backend requested but @tsrs/wasm is not installed. Run `npm --prefix alchemy-bench ci`.");
  }
  const pkgDir = path.dirname(pkgJson);
  const signal = new SharedArrayBuffer(4);
  const flag = new Int32Array(signal);
  const { port1, port2 } = new MessageChannel();
  const warmup = buildTsrsRequest([["src/__sundog_warmup__.ts", "export default { fetch(): Response { return new Response(\"warm\"); } };"]]).request;
  const worker = new Worker(new URL("./typecheck_tsrs_worker.mjs", import.meta.url), {
    workerData: {
      signal,
      port: port2,
      warmup,
      wasmPath: path.join(pkgDir, "tsrs.wasm"),
      coreUrl: pathToFileURL(path.join(pkgDir, "core.js")).href,
    },
    transferList: [port2],
    resourceLimits: { stackSizeMb: 256 },
  });
  worker.unref();
  port1.unref();
  tsrsBridge = { worker, port: port1, flag, ready: false };
  return tsrsBridge;
}

function awaitTsrsReady(bridge) {
  if (bridge.ready) return;
  if (Atomics.wait(bridge.flag, 0, 0, TSRS_TIMEOUT_MS) === "timed-out" || Atomics.load(bridge.flag, 0) !== 2) {
    bridge.worker.terminate();
    tsrsBridge = null;
    throw new Error("tsrs worker failed to start within the timeout.");
  }
  bridge.ready = true;
}

const toPosix = (p) => p.split(path.sep).join("/");

function buildTsrsRequest(entries) {
  const benchDir = path.join(REPO, "alchemy-bench");
  const files = { [toPosix(VIRTUAL_STUB_PATH)]: CLOUDFLARE_WORKERS_AMBIENT_STUB };
  const dirs = new Set();
  const targets = [];
  const absToRel = new Map();
  for (const [rel, body] of entries) {
    const cleanRel = String(rel || "src/__virtual_entry__.ts").replace(new RegExp("^\\.?/"), "");
    const abs = toPosix(path.normalize(path.join(benchDir, cleanRel)));
    files[abs] = String(body || "") + "\n";
    if (!targets.includes(abs)) targets.push(abs);
    absToRel.set(abs, cleanRel);
  }
  for (const f of Object.keys(files)) {
    let dir = path.posix.dirname(f);
    while (dir.length > 1) {
      dirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  const args = [toPosix(WORKERS_TYPES_DTS), toPosix(VIRTUAL_STUB_PATH), ...targets, ...TSRS_ARGS];
  return { request: { files, dirs: [...dirs], args, cwd: toPosix(benchDir) }, targets, absToRel };
}

function flattenTsrsMessage(d, depth = 0) {
  let text = depth === 0 ? d.text : ` ${"  ".repeat(depth)}${d.text}`;
  for (const child of d.messageChain || []) text += flattenTsrsMessage(child, depth + 1);
  return text;
}

function typecheckWorkersFilesTsrs(filesMap) {
  const t0 = performance.now();
  const bridge = startTsrsBridge();
  const { request, targets, absToRel } = buildTsrsRequest(normalizeEntries(filesMap));
  awaitTsrsReady(bridge);
  Atomics.store(bridge.flag, 0, 0);
  bridge.port.postMessage(request);
  if (Atomics.wait(bridge.flag, 0, 0, TSRS_TIMEOUT_MS) === "timed-out") {
    bridge.worker.terminate();
    tsrsBridge = null;
    throw new Error(`tsrs typecheck timed out after ${TSRS_TIMEOUT_MS} ms.`);
  }
  const reply = receiveMessageOnPort(bridge.port)?.message;
  if (!reply || !reply.ok) throw new Error(`tsrs typecheck failed: ${reply?.error || "no reply from worker"}`);

  const multi = targets.length > 1;
  const errors = [];
  if (reply.exitCode === 5) {
    errors.push(`TSRS_CRASH: ${reply.stderr.trim() || "tsrs.wasm panicked or trapped"}`);
  }
  const targetSet = new Set(targets);
  for (const d of reply.diagnostics) {
    if (!d.fileName && d.category === 1) {
      // Option/config-level errors would otherwise pass silently; surface them instead of reporting ok.
      errors.push(`TS${d.code}: ${flattenTsrsMessage(d)}`);
      continue;
    }
    if (!d.fileName || !targetSet.has(d.fileName)) continue;
    const loc = d.startPosition ? `line ${d.startPosition.line + 1}:${d.startPosition.character + 1}` : "";
    const relLabel = absToRel.get(d.fileName) || "";
    const prefix = multi && relLabel ? `${relLabel}: ` : "";
    errors.push(`${prefix}TS${d.code}${loc ? ` (${loc})` : ""}: ${flattenTsrsMessage(d)}`);
  }
  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  return {
    ok: errors.length === 0,
    errors,
    diagnostics: errors,
    elapsedMs,
    cachedSourceFiles: 0,
    backend: "tsrs",
    memoryBytes: reply.memoryBytes,
  };
}

export function typecheckWorkersTs(codeText, extraFiles = {}, options = {}) {
  const filesMap = { ...extraFiles, "src/__virtual_entry__.ts": String(codeText || "") };
  const t0 = performance.now();
  const res = typecheckWorkersFiles(filesMap, options);
  const filteredErrors = Object.keys(extraFiles).length
    ? res.errors
        .filter((e) => e.startsWith("src/__virtual_entry__.ts:"))
        .map((e) => e.replace(new RegExp("^src/__virtual_entry__\\.ts:\\s*"), ""))
    : res.errors;
  return {
    ok: filteredErrors.length === 0,
    errors: filteredErrors,
    elapsedMs: res.elapsedMs || Number((performance.now() - t0).toFixed(2)),
    cachedSourceFiles: res.cachedSourceFiles,
    backend: res.backend,
  };
}

// With SUNDOG_TS_BACKEND=tsrs, start the worker (and its warm-up check) at import time without blocking, so the
// first real check overlaps module compilation with the caller's own startup work.
if (process.env.SUNDOG_TS_BACKEND === "tsrs") {
  try {
    startTsrsBridge();
  } catch {
    // Reported on the first typecheck call instead.
  }
}
