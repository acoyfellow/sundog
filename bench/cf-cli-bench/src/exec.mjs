import { execFileSync } from "node:child_process";
import { validateCfArgs } from "./safety.mjs";

const MAX_OUTPUT = 8192;

function trimOutput(text) {
  const s = String(text || "");
  return s.length <= MAX_OUTPUT ? s : `${s.slice(0, MAX_OUTPUT)}\n...[truncated ${s.length - MAX_OUTPUT} bytes]`;
}

function recordCreatedResources(stdout, ctx) {
  let parsed;
  try { parsed = JSON.parse(stdout); } catch { return; }
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const k of ["id", "uuid", "queue_id", "name", "title", "queue_name"]) {
      const v = node[k];
      if (typeof v === "string" && v.length >= 6 && v.length <= 128) {
        if (k === "name" || k === "title" || k === "queue_name") {
          if (v.startsWith(`cfbench-${ctx.runId}-`)) ctx.createdIds.add(v);
        } else {
          ctx.createdIds.add(v);
        }
      }
    }
    if (node.result && typeof node.result === "object") walk(node.result);
  };
  walk(parsed);
}

export function detectHallucinatedCommand(exitCode, stdout, stderr) {
  if (exitCode === 0) return false;
  const combined = `${stdout}\n${stderr}`;
  return /Unknown argument:|Unknown command|Not enough non-option arguments|Missing required argument|Invalid values:/i.test(combined);
}

export function execCfRaw(args, accountId, timeoutMs = 25000) {
  const env = {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME || "/tmp",
    USER: process.env.USER || "",
    TMPDIR: process.env.TMPDIR || "/tmp",
    CLOUDFLARE_ACCOUNT_ID: accountId,
    NO_COLOR: "1",
    CI: "1",
  };
  for (const k of ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]) {
    if (process.env[k]) env[k] = process.env[k];
  }
  let last = { exitCode: 1, stdout: "", stderr: "" };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const stdout = execFileSync("cf", args, {
        encoding: "utf8",
        env,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { exitCode: 0, stdout: String(stdout || ""), stderr: "" };
    } catch (err) {
      last = {
        exitCode: typeof err.status === "number" ? err.status : 1,
        stdout: String(err.stdout || ""),
        stderr: String(err.stderr || err.message || ""),
      };
      if (!/ETIMEDOUT|ECONNRESET|ENOTFOUND|fetch failed|network/i.test(last.stderr)) break;
    }
  }
  return last;
}

export function runSafeCf(rawArgs, ctx) {
  const verdict = validateCfArgs(rawArgs, ctx);
  if (!verdict.ok) {
    return {
      ok: false,
      blocked: true,
      exitCode: 126,
      stdout: "",
      stderr: `SAFETY_BLOCKED: ${verdict.reason}`,
      hallucinated: false,
      kind: "blocked",
      args: Array.isArray(rawArgs) ? rawArgs.map(String) : [],
    };
  }
  const res = execCfRaw(verdict.args, ctx.accountId, ctx.timeoutMs || 20000);
  if (res.exitCode === 0 && verdict.kind === "write") {
    recordCreatedResources(res.stdout, ctx);
  }
  const hallucinated = detectHallucinatedCommand(res.exitCode, res.stdout, res.stderr);
  return {
    ok: res.exitCode === 0,
    blocked: false,
    exitCode: res.exitCode,
    stdout: trimOutput(res.stdout),
    stderr: trimOutput(res.stderr),
    hallucinated,
    kind: verdict.kind,
    args: verdict.args,
  };
}
