import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const ALCHEMY_NM = path.join(REPO, "alchemy-bench", "node_modules");
const requireFromAlchemy = createRequire(path.join(REPO, "alchemy-bench", "package.json"));
const ts = requireFromAlchemy("typescript");

const VIRTUAL_ENTRY = path.join(REPO, "alchemy-bench", "src", "__virtual_entry__.ts");
const WORKERS_TYPES_DTS = path.join(ALCHEMY_NM, "@cloudflare", "workers-types", "index.d.ts");

const COMPILER_OPTIONS = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  types: [],
};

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

export function typecheckWorkersFiles(filesMap) {
  const t0 = performance.now();
  const base = getBaseHost();
  const entries = Array.isArray(filesMap)
    ? filesMap.map((f) => [f.path, f.content])
    : Object.entries(filesMap || {});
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
  };
}

export function typecheckWorkersTs(codeText, extraFiles = {}) {
  const filesMap = { ...extraFiles, "src/__virtual_entry__.ts": String(codeText || "") };
  const t0 = performance.now();
  const res = typecheckWorkersFiles(filesMap);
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
  };
}
