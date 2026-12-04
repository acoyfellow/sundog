import fs from "node:fs";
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

export function typecheckWorkersTs(codeText, extraFiles = {}) {
  const t0 = performance.now();
  const base = getBaseHost();

  const virtualFiles = new Map();
  virtualFiles.set(path.normalize(VIRTUAL_ENTRY), String(codeText || "") + "\n");
  virtualFiles.set(path.normalize(VIRTUAL_STUB_PATH), CLOUDFLARE_WORKERS_AMBIENT_STUB);
  for (const [rel, body] of Object.entries(extraFiles)) {
    const abs = path.normalize(path.join(REPO, "alchemy-bench", rel));
    virtualFiles.set(abs, String(body || "") + "\n");
  }

  const virtualSourceFiles = new Map();
  for (const [abs, txt] of virtualFiles.entries()) {
    virtualSourceFiles.set(abs, ts.createSourceFile(abs, txt, ts.ScriptTarget.ES2022, true));
  }

  const host = {
    ...base,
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

  const rootNames = [
    WORKERS_TYPES_DTS,
    VIRTUAL_STUB_PATH,
    ...Object.keys(extraFiles).map((r) => path.join(REPO, "alchemy-bench", r)),
    VIRTUAL_ENTRY,
  ];

  const program = ts.createProgram(rootNames, COMPILER_OPTIONS, host, warmProgram || undefined);
  warmProgram = program;

  const entrySf = program.getSourceFile(VIRTUAL_ENTRY);
  const diags = [
    ...program.getSyntacticDiagnostics(entrySf),
    ...program.getSemanticDiagnostics(entrySf),
  ];

  const errors = diags.map((d) => {
    const msg = ts.flattenDiagnosticMessageText(d.messageText, " ");
    let loc = "";
    if (d.file && typeof d.start === "number") {
      const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
      loc = `line ${line + 1}:${character + 1}`;
    }
    return `TS${d.code}${loc ? ` (${loc})` : ""}: ${msg}`;
  });

  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  return {
    ok: errors.length === 0,
    errors,
    elapsedMs,
    cachedSourceFiles: sourceFileCache.size,
  };
}
