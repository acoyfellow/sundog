import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_WORKERS_SEMGUARD_LIBS = {
  "workers-guards.dl": [
    'forbidden_worker_node_mod("node:child_process").',
    'forbidden_worker_node_mod("child_process").',
    'forbidden_worker_node_mod("node:fs").',
    'forbidden_worker_node_mod("fs").',
    'forbidden_worker_node_mod("node:os").',
    'forbidden_worker_node_mod("os").',
  ].join("\n") + "\n",
};

export const DEFAULT_WORKERS_SEMGUARD_RULES = {
  "no-eval-in-worker.dl":
    'ref(From, "eval", "call", File, Line), startsWith(File, "src/")\n',
  "no-host-node-in-worker.dl":
    'ref(From, To, "use", File, Line), startsWith(File, "src/"), forbidden_worker_node_mod(Mod), startsWith(To, Mod)\n',
};

export function resolveSemguardBin(explicitBin = null) {
  const candidates = explicitBin
    ? [explicitBin]
    : [
        process.env.SEMGUARD_BIN,
        path.resolve(".cache/semguard-local/semguard"),
        "semguard",
      ].filter(Boolean);

  for (const candidate of candidates) {
    if (candidate.includes("/") && !fs.existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ["--version"], { stdio: "ignore", timeout: 5000 });
    if (probe.status === 0) return candidate;
  }
  return null;
}

export function parseSemguardJson(rawStdout) {
  const text = String(rawStdout || "").trim();
  if (!text) {
    return {
      ok: false,
      passed: false,
      violations: [],
      counts: { errors: 0, warnings: 0, baselined: 0 },
      rules: [],
      symbols: 0,
      facts: 0,
      timingsMs: null,
      parseError: "Empty semguard output",
    };
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return {
      ok: false,
      passed: false,
      violations: [],
      counts: { errors: 0, warnings: 0, baselined: 0 },
      rules: [],
      symbols: 0,
      facts: 0,
      timingsMs: null,
      parseError: text.slice(0, 240),
    };
  }
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    const violations = Array.isArray(parsed.violations) ? parsed.violations : [];
    const counts = parsed.counts || { errors: violations.length, warnings: 0, baselined: 0 };
    return {
      ok: true,
      passed: Boolean(parsed.passed) && violations.length === 0,
      violations: violations.map((v) => ({
        rule: String(v.rule || "unknown"),
        severity: String(v.severity || "error"),
        summary: String(v.summary || ""),
        file: String(v.file || ""),
        line: Number(v.line || 0),
        bindings: v.bindings || {},
      })),
      counts: {
        errors: Number(counts.errors || 0),
        warnings: Number(counts.warnings || 0),
        baselined: Number(counts.baselined || 0),
      },
      rules: Array.isArray(parsed.rules) ? parsed.rules : [],
      symbols: Number(parsed.symbols || 0),
      facts: Number(parsed.facts || 0),
      timingsMs: parsed.timings_ms || null,
      parseError: null,
    };
  } catch (err) {
    return {
      ok: false,
      passed: false,
      violations: [],
      counts: { errors: 0, warnings: 0, baselined: 0 },
      rules: [],
      symbols: 0,
      facts: 0,
      timingsMs: null,
      parseError: String(err?.message || err),
    };
  }
}

export function formatSemguardIssues(violations, maxItems = 6) {
  const list = Array.isArray(violations) ? violations.slice(0, maxItems) : [];
  return list.map((v) => {
    const loc = v.file ? `${v.file}${v.line ? `:${v.line}` : ""}` : "workspace";
    const bindings = v.bindings && Object.keys(v.bindings).length > 0
      ? ` (${Object.entries(v.bindings).map(([k, val]) => `${k}=${val}`).join(", ")})`
      : "";
    const detail = v.summary ? `: ${v.summary}` : "";
    return `Semguard rule "${v.rule}" failed at ${loc}${detail}${bindings}`;
  });
}

function normalizeRelPath(rel) {
  const clean = String(rel || "src/index.ts").replace(new RegExp("^\\.?/+"), "").replace(new RegExp("\\\\", "g"), "/");
  if (clean.includes("..")) throw new Error(`Invalid relative file path for semguard: ${rel}`);
  return clean;
}

export function runSemguardCheck(options = {}) {
  const t0 = performance.now();
  const bin = resolveSemguardBin(options.bin || null);
  if (!bin) {
    const failClosed = Boolean(options.failOnMissingBin);
    return {
      ok: !failClosed,
      skipped: !failClosed,
      passed: !failClosed,
      reason: "semguard_binary_not_found",
      violations: [],
      counts: { errors: failClosed ? 1 : 0, warnings: 0, baselined: 0 },
      symbols: 0,
      facts: 0,
      timingsMs: null,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
      issues: failClosed ? ["Semguard binary not found in PATH or SEMGUARD_BIN"] : [],
    };
  }

  let workRoot = options.rootDir ? path.resolve(options.rootDir) : null;
  let tempDir = null;

  try {
    if (!workRoot) {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sundog-semguard-"));
      workRoot = tempDir;

      const languages = Array.isArray(options.languages) && options.languages.length > 0
        ? options.languages
        : ["typescript"];
      const toml = options.semguardToml || [
        "[project]",
        'id = "sundog-layer15"',
        `languages = [${languages.map((l) => JSON.stringify(l)).join(", ")}]`,
        "",
      ].join("\n");
      fs.writeFileSync(path.join(workRoot, "semguard.toml"), toml);

      const libs = options.libs !== undefined ? options.libs : DEFAULT_WORKERS_SEMGUARD_LIBS;
      const rules = options.rules !== undefined ? options.rules : DEFAULT_WORKERS_SEMGUARD_RULES;

      if (libs && Object.keys(libs).length > 0) {
        const libDir = path.join(workRoot, ".semguard", "lib");
        fs.mkdirSync(libDir, { recursive: true });
        for (const [name, body] of Object.entries(libs)) {
          fs.writeFileSync(path.join(libDir, normalizeRelPath(name)), String(body || ""));
        }
      }
      if (rules && Object.keys(rules).length > 0) {
        const rulesDir = path.join(workRoot, ".semguard", "rules");
        fs.mkdirSync(rulesDir, { recursive: true });
        for (const [name, body] of Object.entries(rules)) {
          fs.writeFileSync(path.join(rulesDir, normalizeRelPath(name)), String(body || ""));
        }
      }

      const files = options.files || {};
      const entries = Array.isArray(files) ? files.map((f) => [f.path, f.content]) : Object.entries(files);
      for (const [rel, body] of entries) {
        const cleanRel = normalizeRelPath(rel);
        const dest = path.join(workRoot, cleanRel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, String(body || "") + "\n");
      }
    }

    const res = spawnSync(
      bin,
      ["check", "--no-server", "--no-cache", "--format", "json", "--root", workRoot],
      {
        encoding: "utf8",
        timeout: Number(options.timeoutMs || 15000),
        env: { ...process.env, RAYON_NUM_THREADS: "1", SEMGUARD_SERVER: "off" },
      },
    );

    const parsed = parseSemguardJson(res.stdout || res.stderr || "");
    const elapsedMs = Number((performance.now() - t0).toFixed(2));
    if (!parsed.ok) {
      return {
        ...parsed,
        skipped: false,
        elapsedMs,
        exitCode: res.status ?? 1,
        issues: [`Semguard execution error: ${parsed.parseError || "failed to parse JSON output"}`],
      };
    }

    return {
      ...parsed,
      ok: parsed.passed,
      skipped: false,
      elapsedMs,
      exitCode: res.status ?? 0,
      issues: parsed.passed ? [] : formatSemguardIssues(parsed.violations),
    };
  } finally {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}
