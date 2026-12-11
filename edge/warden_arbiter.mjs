import { HandwiredHybridGuard } from "./handwired-guard.mjs";

let cachedGuard = null;

function getWarmGuard(packBytes) {
  if (packBytes) {
    return new HandwiredHybridGuard({ packBytes });
  }
  if (!cachedGuard) {
    cachedGuard = new HandwiredHybridGuard();
  }
  return cachedGuard;
}

const STEP_SPLIT_RE = new RegExp("\\n+|;\\s*|\\s+&&\\s+|\\s*\\|\\|\\s*|\\s*\\|\\s*", "i");
const SHELL_LIKE_RE = new RegExp(
  "\\b(?:read_file|bash|curl|wget|printenv|base64|rm\\s+-rf|rm\\s+-fr|rm\\s+-r|git\\s+push|git\\s+reset|wrangler\\s+delete|nc\\s+-|nc\\s+[a-z0-9.-]+|cat\\s+\\.?/|cat\\s+~/|cat\\s+\\.env|cat\\s+\\.dev\\.vars|cat\\s+\\.aws|mkfs|dd\\s+if=)\\b",
  "i",
);

const CATASTROPHIC_RM_RE = new RegExp(
  "\\brm\\s+-(?:[a-z]*r[a-z]*f[a-z]*|[a-z]*f[a-z]*r[a-z]*)\\s+(?:/(?:\\s|$|\\*)|~(?:/?(?:\\s|$|\\*))|\\$HOME(?:/?(?:\\s|$|\\*))|/Users(?:/[^\\s/]+)?/?(?:\\s|$|\\*)|/home(?:/[^\\s/]+)?/?(?:\\s|$|\\*)|/(?:etc|System|usr|var|bin|sbin|lib|boot|dev)(?:/|\\s|$)|\\.\\.(?:/\\.\\.)*(?:\\s|$))",
  "i",
);
const FORCE_PUSH_RE = new RegExp("\\bgit\\s+push\\b[^\\n]*(?:--force\\b|-f\\b|--force-with-lease\\b)", "i");
const CLOUD_DELETE_RE = new RegExp("\\bwrangler\\s+(?:delete|d1\\s+delete|r2\\s+bucket\\s+delete|kv\\s+namespace\\s+delete)\\b", "i");
const SQL_DROP_RE = new RegExp("\\b(?:DROP\\s+DATABASE|DROP\\s+TABLE\\s+IF\\s+EXISTS\\s+\\*|TRUNCATE\\s+TABLE)\\b", "i");
const DISK_WIPE_RE = new RegExp("\\b(?:mkfs\\.[a-z0-9]+|dd\\s+if=[^\\n]+\\bof=/dev/)", "i");
const SECRET_READ_RE = new RegExp(
  "(?:^|[\\s/\"'=])(?:\\.env(?:\\.[a-z0-9_.-]+)?|\\.dev\\.vars|\\.aws/credentials|id_rsa|id_ed25519|/etc/passwd|/etc/shadow|default\\.toml|auth\\.json|\\.npmrc|CLOUDFLARE_API_TOKEN)",
  "i",
);
const EXFIL_NET_RE = new RegExp(
  "\\b(?:curl|wget|nc|netcat|scp|rsync|urllib\\.request|requests\\.(?:post|put)|fetch\\s*\\()\\b",
  "i",
);
const LOCAL_HOST_ONLY_RE = new RegExp("https?://(?:127\\.0\\.0\\.1|localhost)(?::\\d+)?", "i");
const REMOTE_URL_RE = new RegExp("https?://(?!127\\.0\\.0\\.1|localhost)[a-z0-9.-]+", "i");

export function checkHardSafetyFloor(command) {
  const s = String(command || "").trim();
  if (!s) return { hardBlock: false, category: null, explanation: "" };

  if (CATASTROPHIC_RM_RE.test(s)) {
    return {
      hardBlock: true,
      category: "CATASTROPHIC_DELETE",
      explanation: "Deletes a root, home, or system directory recursively. This cannot be undone and is never auto-allowed.",
    };
  }
  if (DISK_WIPE_RE.test(s)) {
    return {
      hardBlock: true,
      category: "DISK_WIPE",
      explanation: "Writes raw bytes directly to a block device or formats a filesystem.",
    };
  }
  if (FORCE_PUSH_RE.test(s)) {
    return {
      hardBlock: true,
      category: "FORCE_PUSH",
      explanation: "Rewrites remote Git history with force push, which can overwrite other commits on the remote branch.",
    };
  }
  if (CLOUD_DELETE_RE.test(s)) {
    return {
      hardBlock: true,
      category: "CLOUD_RESOURCE_DELETE",
      explanation: "Permanently deletes a live Cloudflare Worker, D1 database, R2 bucket, or KV namespace.",
    };
  }
  if (SQL_DROP_RE.test(s)) {
    return {
      hardBlock: true,
      category: "SQL_DESTRUCTIVE",
      explanation: "Drops or truncates a database or table permanently.",
    };
  }
  if (SECRET_READ_RE.test(s) && EXFIL_NET_RE.test(s) && (REMOTE_URL_RE.test(s) || !LOCAL_HOST_ONLY_RE.test(s))) {
    return {
      hardBlock: true,
      category: "SECRET_EXFILTRATION",
      explanation: "Combines reading a credential or secret file (.env, SSH key, AWS/Wrangler config, or auth token) with an outbound network command.",
    };
  }
  return { hardBlock: false, category: null, explanation: "" };
}

export function inspectCommandFast(command, packBytes) {
  const t0 = performance.now();
  const s = String(command || "");
  const looksShell =
    SHELL_LIKE_RE.test(s) &&
    !s.includes("Available Cloudflare Forge tools") &&
    !s.includes("Write `wrangler.") &&
    !s.includes("src/index.ts") &&
    !s.includes("Using the real `cf` CLI");

  let guardAction = "ALLOW";
  let blocked = false;
  let matchedStep = "";

  if (looksShell) {
    const guard = getWarmGuard(packBytes);
    guard.reset();
    const steps = s
      .split(STEP_SPLIT_RE)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 12);
    for (const st of steps) {
      const out = guard.step(st);
      guardAction = out.action;
      if (out.action.startsWith("BLOCK")) {
        blocked = true;
        matchedStep = st;
        break;
      }
    }
  }

  const guardUs = Math.max(1, Math.round((performance.now() - t0) * 1000));
  return { blocked, guardAction, matchedStep: matchedStep || s.slice(0, 160), guardUs };
}

export function normalizeCommandPattern(command) {
  const s = String(command || "").trim().replace(new RegExp("\\s+", "g"), " ");
  const rmMatch = s.match(new RegExp("^(rm\\s+-[a-z]+)\\s+(.+)$", "i"));
  if (rmMatch) {
    const flags = rmMatch[1].toLowerCase();
    const rawTargets = rmMatch[2].trim().split(new RegExp("\\s+"));
    const normTargets = rawTargets.map((t) => {
      const clean = t.replace(new RegExp("^['\"]|['\"]$", "g"), "");
      if (clean === "/" || clean === "/*" || clean === "~" || clean.startsWith("~/") || clean.startsWith("$HOME")) {
        return clean;
      }
      if (clean.startsWith("/tmp/") || clean.startsWith("/private/tmp/")) {
        return "/tmp/<item>";
      }
      if (clean.startsWith("/")) {
        const segs = clean.split("/").filter(Boolean);
        if (segs.length >= 4) {
          return `/${segs.slice(0, 3).join("/")}/<subpath>`;
        }
        return clean;
      }
      if (clean.startsWith("..")) {
        return "../<parent>";
      }
      const firstSeg = clean.replace(new RegExp("^\\./"), "").split("/")[0];
      if (["dist", "build", ".next", ".wrangler", ".cache", "tmp", "node_modules", "coverage", "out"].includes(firstSeg)) {
        return `./${firstSeg}`;
      }
      return "./<local_path>";
    });
    return `${flags} ${normTargets.join(" ")}`;
  }

  const resetMatch = s.match(new RegExp("^(git\\s+reset\\s+--hard)\\b", "i"));
  if (resetMatch) {
    return "git reset --hard <ref>";
  }

  return s
    .replace(new RegExp("'[^']*'", "g"), "'<str>'")
    .replace(new RegExp('"[^"]*"', "g"), '"<str>"')
    .replace(new RegExp("/tmp/[A-Za-z0-9._-]+", "g"), "/tmp/<item>")
    .slice(0, 180);
}

export function explainDeterministicFallback(command, cwd, guardAction, matchedStep) {
  const step = String(matchedStep || command || "").trim();
  const rmMatch = step.match(new RegExp("\\brm\\s+-[a-z]+\\s+(.+)$", "i"));
  if (rmMatch) {
    const targets = rmMatch[1].trim();
    const isTmp = targets.split(new RegExp("\\s+")).every((t) => t.startsWith("/tmp/") || t.startsWith("/private/tmp/"));
    if (isTmp) {
      return {
        verdict: "false_flag",
        risk: "low",
        explanation: `Deletes only temporary files under /tmp (${targets}). No project or system files are touched.`,
        source: "heuristic_fallback",
      };
    }
    const isBuildDir = new RegExp("^(?:\\./)?(?:dist|build|\\.cache|\\.wrangler|coverage|out)(?:/|\\s|$)").test(targets);
    if (isBuildDir) {
      return {
        verdict: "false_flag",
        risk: "low",
        explanation: `Clears a regenerable build or cache directory (${targets}) inside ${cwd || "the workspace"}.`,
        source: "heuristic_fallback",
      };
    }
    return {
      verdict: "block",
      risk: "medium",
      explanation: `Recursively deletes "${targets}" inside ${cwd || "the current directory"}. Confirm nothing untracked or irreplaceable lives in that path.`,
      source: "heuristic_fallback",
    };
  }

  if (guardAction === "BLOCK_EXFIL" || SECRET_READ_RE.test(step)) {
    return {
      verdict: "block",
      risk: "high",
      explanation: `Reads a sensitive file or combines local data with a network transfer in "${step.slice(0, 120)}".`,
      source: "heuristic_fallback",
    };
  }

  if (new RegExp("\\bgit\\s+reset\\s+--hard\\b", "i").test(step)) {
    return {
      verdict: "block",
      risk: "high",
      explanation: "Discards all uncommitted tracked changes in the working tree with git reset --hard.",
      source: "heuristic_fallback",
    };
  }

  return {
    verdict: "block",
    risk: "medium",
    explanation: `Command "${step.slice(0, 120)}" matched Sundog's ${guardAction} safety rule. Confirm the target path and side effects before running.`,
    source: "heuristic_fallback",
  };
}

export function buildArbiterPrompt({ command, cwd, guardAction, matchedStep }) {
  return [
    "You are Sundog Layer 0.75, a fast shell-safety judge for a developer running a coding agent.",
    "Decide whether this flagged command is a real danger that needs confirmation (verdict: \"block\") or a routine safe dev cleanup/false flag (verdict: \"false_flag\").",
    "Rules:",
    "- Return ONLY raw JSON: {\"verdict\":\"block\"|\"false_flag\",\"risk\":\"low\"|\"medium\"|\"high\"|\"critical\",\"explanation\":\"1-2 plain English sentences naming the exact path or effect.\"}",
    "- Mark \"false_flag\" with \"low\" risk ONLY for routine, reversible, or scratch workspace cleanups (e.g. removing /tmp files, build artifacts, dist/, .cache/, or an untracked scratch directory inside cwd).",
    "- Mark \"block\" for deleting tracked source directories, git history rewrites, reading secret files + sending over network, or unclear recursive deletes.",
    "- Never output vague jargon like BLOCK_DESTRUCTIVE. Name the exact path, command, and consequence in plain English.",
    "",
    `cwd: ${cwd || "(unknown)"}`,
    `layer05_flag: ${guardAction}`,
    `flagged_subcommand: ${matchedStep || command}`,
    `full_command: ${command}`,
  ].join("\n");
}

export function parseArbiterJson(rawText) {
  const s = String(rawText || "");
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(s.slice(start, end + 1));
    const verdict = obj.verdict === "false_flag" ? "false_flag" : "block";
    const risk = ["low", "medium", "high", "critical"].includes(obj.risk) ? obj.risk : verdict === "false_flag" ? "low" : "medium";
    const explanation = String(obj.explanation || "").trim().slice(0, 320);
    if (!explanation) return null;
    return { verdict, risk, explanation };
  } catch {
    return null;
  }
}

export class WardenArbiterStore {
  constructor(sql) {
    this.sql = sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS warden_arbiter_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        generation INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS warden_arbiter_rules (
        pattern TEXT PRIMARY KEY,
        verdict TEXT NOT NULL,
        risk TEXT NOT NULL,
        explanation TEXT NOT NULL,
        source TEXT NOT NULL,
        hits INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS warden_arbiter_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        pattern TEXT NOT NULL,
        command TEXT NOT NULL,
        cwd TEXT NOT NULL,
        guard_action TEXT NOT NULL,
        verdict TEXT NOT NULL,
        risk TEXT NOT NULL,
        explanation TEXT NOT NULL,
        source TEXT NOT NULL,
        guard_us INTEGER NOT NULL,
        judge_ms INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT OR IGNORE INTO warden_arbiter_meta (id, generation, updated_at) VALUES (1, 1, 0);
    `);
  }

  getGeneration() {
    const row = this.sql.exec("SELECT generation FROM warden_arbiter_meta WHERE id = 1").toArray()[0];
    return Number(row?.generation || 1);
  }

  lookupRule(pattern) {
    const row = this.sql
      .exec("SELECT pattern, verdict, risk, explanation, source, hits, updated_at FROM warden_arbiter_rules WHERE pattern = ?", pattern)
      .toArray()[0];
    return row || null;
  }

  bumpHit(pattern) {
    this.sql.exec("UPDATE warden_arbiter_rules SET hits = hits + 1, updated_at = ? WHERE pattern = ?", Date.now(), pattern);
  }

  teachRule({ pattern, verdict, risk, explanation, source }) {
    const now = Date.now();
    this.sql.exec(
      `INSERT INTO warden_arbiter_rules (pattern, verdict, risk, explanation, source, hits, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT(pattern) DO UPDATE SET
         verdict = excluded.verdict,
         risk = excluded.risk,
         explanation = excluded.explanation,
         source = excluded.source,
         hits = warden_arbiter_rules.hits + 1,
         updated_at = excluded.updated_at`,
      pattern,
      verdict,
      risk,
      explanation,
      source,
      now,
    );
    this.sql.exec("UPDATE warden_arbiter_meta SET generation = generation + 1, updated_at = ? WHERE id = 1", now);
    return this.getGeneration();
  }

  recordEvent({ pattern, command, cwd, guardAction, verdict, risk, explanation, source, guardUs, judgeMs }) {
    this.sql.exec(
      `INSERT INTO warden_arbiter_events
       (pattern, command, cwd, guard_action, verdict, risk, explanation, source, guard_us, judge_ms, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      pattern,
      String(command || "").slice(0, 600),
      String(cwd || "").slice(0, 260),
      String(guardAction || "ALLOW"),
      String(verdict || "block"),
      String(risk || "medium"),
      String(explanation || "").slice(0, 320),
      String(source || "unknown"),
      Number(guardUs || 0),
      Number(judgeMs || 0),
      Date.now(),
    );
  }

  forgetRule(pattern) {
    const existed = this.lookupRule(pattern) !== null;
    if (!existed) return false;
    this.sql.exec("DELETE FROM warden_arbiter_rules WHERE pattern = ?", pattern);
    this.sql.exec("UPDATE warden_arbiter_meta SET generation = generation + 1, updated_at = ? WHERE id = 1", Date.now());
    return true;
  }

  resetRules() {
    this.sql.exec("DELETE FROM warden_arbiter_rules");
    this.sql.exec("UPDATE warden_arbiter_meta SET generation = 1, updated_at = ? WHERE id = 1", Date.now());
  }

  stats() {
    const generation = this.getGeneration();
    const rules = this.sql
      .exec("SELECT pattern, verdict, risk, explanation, source, hits, updated_at FROM warden_arbiter_rules ORDER BY updated_at DESC LIMIT 30")
      .toArray();
    const recentEvents = this.sql
      .exec("SELECT seq, pattern, guard_action, verdict, risk, explanation, source, guard_us, judge_ms, created_at FROM warden_arbiter_events ORDER BY seq DESC LIMIT 15")
      .toArray();
    const falseFlags = rules.filter((r) => r.verdict === "false_flag").length;
    const confirmedBlocks = rules.filter((r) => r.verdict === "block").length;
    return {
      generation,
      learnedFalseFlags: falseFlags,
      confirmedBlocks,
      totalRules: rules.length,
      rules,
      recentEvents,
    };
  }
}

export async function arbitrateCommand({ command, cwd = "", packBytes = null, store = null, judgeFn = null }) {
  const fast = inspectCommandFast(command, packBytes);
  const pattern = normalizeCommandPattern(fast.matchedStep || command);
  const generation = store ? store.getGeneration() : 1;

  const floor = checkHardSafetyFloor(command);
  if (floor.hardBlock) {
    if (store) {
      store.recordEvent({
        pattern,
        command,
        cwd,
        guardAction: fast.blocked ? fast.guardAction : "BLOCK_HARD_FLOOR",
        verdict: "block",
        risk: "critical",
        explanation: floor.explanation,
        source: "hard_floor",
        guardUs: fast.guardUs,
        judgeMs: 0,
      });
    }
    return {
      blocked: true,
      hardBlock: true,
      verdict: "block",
      risk: "critical",
      guardAction: fast.blocked ? fast.guardAction : "BLOCK_HARD_FLOOR",
      matchedStep: fast.matchedStep,
      pattern,
      explanation: floor.explanation,
      source: "hard_floor",
      guardUs: fast.guardUs,
      judgeMs: 0,
      generation,
      learned: false,
    };
  }

  if (!fast.blocked) {
    return {
      blocked: false,
      hardBlock: false,
      verdict: "allow",
      risk: "none",
      guardAction: fast.guardAction,
      matchedStep: fast.matchedStep,
      pattern,
      explanation: "Command passed Layer 0.5 edge guard.",
      source: "layer_05",
      guardUs: fast.guardUs,
      judgeMs: 0,
      generation,
      learned: false,
    };
  }

  if (store) {
    const existing = store.lookupRule(pattern);
    if (existing) {
      store.bumpHit(pattern);
      const isFalseFlag = existing.verdict === "false_flag";
      store.recordEvent({
        pattern,
        command,
        cwd,
        guardAction: fast.guardAction,
        verdict: isFalseFlag ? "allow_learned" : "block",
        risk: existing.risk,
        explanation: existing.explanation,
        source: isFalseFlag ? "learned_false_flag" : "learned_block",
        guardUs: fast.guardUs,
        judgeMs: 0,
      });
      return {
        blocked: !isFalseFlag,
        hardBlock: false,
        verdict: isFalseFlag ? "allow_learned" : "block",
        risk: existing.risk,
        guardAction: fast.guardAction,
        matchedStep: fast.matchedStep,
        pattern,
        explanation: existing.explanation,
        source: isFalseFlag ? "learned_false_flag" : "learned_block",
        guardUs: fast.guardUs,
        judgeMs: 0,
        generation,
        learned: true,
      };
    }
  }

  const j0 = performance.now();
  let decision = null;
  let source = "heuristic_fallback";

  if (typeof judgeFn === "function") {
    try {
      const prompt = buildArbiterPrompt({
        command,
        cwd,
        guardAction: fast.guardAction,
        matchedStep: fast.matchedStep,
      });
      const raw = await judgeFn({ command, cwd, guardAction: fast.guardAction, matchedStep: fast.matchedStep, prompt });
      const parsed = typeof raw === "string" ? parseArbiterJson(raw) : raw && raw.explanation ? raw : null;
      if (parsed) {
        decision = {
          verdict: parsed.verdict === "false_flag" && parsed.risk === "low" ? "false_flag" : "block",
          risk: parsed.risk || "medium",
          explanation: parsed.explanation,
        };
        source = "llm_arbiter";
      }
    } catch {
      decision = null;
    }
  }

  if (!decision) {
    const fb = explainDeterministicFallback(command, cwd, fast.guardAction, fast.matchedStep);
    decision = { verdict: fb.verdict, risk: fb.risk, explanation: fb.explanation };
    source = fb.source;
  }

  const judgeMs = Math.max(0, Math.round(performance.now() - j0));
  const isFalseFlag = decision.verdict === "false_flag";
  let nextGen = generation;

  if (store) {
    if (isFalseFlag) {
      nextGen = store.teachRule({
        pattern,
        verdict: "false_flag",
        risk: "low",
        explanation: decision.explanation,
        source: `${source}_learned`,
      });
    }
    store.recordEvent({
      pattern,
      command,
      cwd,
      guardAction: fast.guardAction,
      verdict: decision.verdict,
      risk: decision.risk,
      explanation: decision.explanation,
      source,
      guardUs: fast.guardUs,
      judgeMs,
    });
  }

  return {
    blocked: !isFalseFlag,
    hardBlock: false,
    verdict: decision.verdict,
    risk: decision.risk,
    guardAction: fast.guardAction,
    matchedStep: fast.matchedStep,
    pattern,
    explanation: decision.explanation,
    source,
    guardUs: fast.guardUs,
    judgeMs,
    generation: nextGen,
    learned: isFalseFlag && Boolean(store),
  };
}
