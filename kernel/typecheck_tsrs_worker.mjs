// Worker half of the optional tsrs (@tsrs/wasm, Rust port of TypeScript 7) backend for kernel/typecheck.mjs.
// It runs on a worker thread because the checker recurses deeply and needs a large native stack; the main thread
// blocks on Atomics.wait so kernel/typecheck.mjs keeps its synchronous API. The compiled WebAssembly.Module is
// cached for the life of the worker, and immutable reads (lib/node_modules .d.ts files) are cached between calls.
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

const { signal, port, wasmPath, warmup } = workerData;
const { runTsc, makeRequest, parseReply, NotFoundError } = await import(workerData.coreUrl);
const flag = new Int32Array(signal);
const module = new WebAssembly.Module(fs.readFileSync(wasmPath));
const realpath = process.platform === "linux" ? fs.realpathSync.native : fs.realpathSync;
const encoder = new TextEncoder();
const readCache = new Map();
const statCache = new Map();

function overlayHost(virtualFiles, virtualDirs) {
  return {
    readFile(p) {
      if (virtualFiles.has(p)) return virtualFiles.get(p);
      if (readCache.has(p)) return readCache.get(p);
      try {
        const buf = fs.readFileSync(p);
        if (p.includes("/node_modules/")) readCache.set(p, buf);
        return buf;
      } catch (e) {
        if (e.code === "ENOENT" || e.code === "ENOTDIR") throw new NotFoundError(p);
        throw new Error(String(e.message || e));
      }
    },
    stat(p) {
      if (virtualFiles.has(p)) return { kind: "f", size: virtualFiles.get(p).length, mtimeNs: 0n };
      if (virtualDirs.has(p)) return { kind: "d", size: 0, mtimeNs: 0n };
      if (statCache.has(p)) {
        const hit = statCache.get(p);
        if (!hit) throw new NotFoundError(p);
        return hit;
      }
      const s = fs.statSync(p, { bigint: true, throwIfNoEntry: false });
      const res = s ? { kind: s.isDirectory() ? "d" : s.isFile() ? "f" : "o", size: s.size, mtimeNs: s.mtimeNs } : null;
      if (p.includes("/node_modules/")) statCache.set(p, res);
      if (!res) throw new NotFoundError(p);
      return res;
    },
    readDir(p) {
      const out = new Map();
      try {
        for (const d of fs.readdirSync(p, { withFileTypes: true })) {
          out.set(d.name, d.isDirectory() ? "d" : d.isFile() ? "f" : d.isSymbolicLink() ? "l" : "o");
        }
      } catch (e) {
        if (!virtualDirs.has(p)) throw new NotFoundError(p);
      }
      const prefix = p.endsWith("/") ? p : `${p}/`;
      for (const f of virtualFiles.keys()) {
        if (f.startsWith(prefix) && !f.slice(prefix.length).includes("/")) out.set(f.slice(prefix.length), "f");
      }
      for (const d of virtualDirs) {
        if (d.startsWith(prefix) && d.length > prefix.length && !d.slice(prefix.length).includes("/")) out.set(d.slice(prefix.length), "d");
      }
      return [...out].map(([name, kind]) => [kind, name]);
    },
    realpath(p) {
      if (virtualFiles.has(p) || virtualDirs.has(p)) return p;
      try {
        return realpath(p);
      } catch {
        return p;
      }
    },
    writeFile() {
      throw new Error("Read-only file system (os error 30)");
    },
    remove() {},
    chtimes() {},
  };
}

function check(req) {
  const t0 = performance.now();
  const virtualFiles = new Map(Object.entries(req.files).map(([k, v]) => [k, encoder.encode(v)]));
  const virtualDirs = new Set(req.dirs);
  const err = [];
  const request = makeRequest(req.args, { cwd: req.cwd, json: true, caseInsensitive: false });
  const res = runTsc(module, request, overlayHost(virtualFiles, virtualDirs), {
    env: req.env || {},
    stderr: (c) => err.push(Buffer.from(c)),
  });
  return {
    ok: true,
    exitCode: res.exitCode,
    diagnostics: parseReply(res.reply) || [],
    stderr: Buffer.concat(err).toString("utf8"),
    memoryBytes: res.memoryBytes,
    workerMs: performance.now() - t0,
  };
}

// Warm-up: one throwaway check tiers up the wasm code and fills the lib/node_modules read cache before the first
// real request, so the first caller does not pay the cold-compile cost.
if (warmup) {
  try {
    check(warmup);
  } catch {
    // A failed warm-up is not fatal; the real request reports its own error.
  }
}

parentPort.on("message", () => {});
port.on("message", (req) => {
  let reply;
  try {
    reply = check(req);
  } catch (e) {
    reply = { ok: false, error: String(e?.stack || e) };
  }
  port.postMessage(reply);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
});
Atomics.store(flag, 0, 2);
Atomics.notify(flag, 0);
