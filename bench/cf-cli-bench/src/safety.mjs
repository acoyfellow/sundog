const BLOCKED_ROOTS = new Set([
  "auth",
  "login",
  "logout",
  "accounts",
  "zones",
  "dns",
  "access",
  "zero-trust",
  "billing",
  "members",
  "audit-logs",
  "user",
  "tokens",
  "registrar",
  "ssl",
  "rulesets",
  "firewall",
  "waf",
  "tunnel",
  "magic-transit",
  "spectrum",
  "load-balancers",
  "email-routing",
  "pages",
]);

const ALLOWED_SERVICE_ROOTS = new Set([
  "cli",
  "schema",
  "docs",
  "d1",
  "kv",
  "r2",
  "queues",
  "vectorize",
  "workers",
  "workflows",
  "hyperdrive",
]);

const FORBIDDEN_FLAGS = new Set([
  "--profile",
  "--account-id",
  "-z",
  "--zone",
  "--file",
  "--config",
]);

const READ_ACTIONS = new Set([
  "list",
  "get",
  "search",
  "info",
  "head",
  "schema",
]);

const WRITE_ACTIONS = new Set([
  "create",
  "delete",
  "edit",
  "update",
  "put",
  "bulk",
  "purge",
  "query",
  "insert",
  "upsert",
  "deploy",
]);

export function normalizeCfArgs(rawArgs) {
  if (!Array.isArray(rawArgs) || rawArgs.length === 0) return [];
  const list = rawArgs.map((a) => String(a));
  return list[0] === "cf" ? list.slice(1) : list;
}

function getFlagValue(args, flagNames) {
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    for (const f of flagNames) {
      if (tok === f && i + 1 < args.length) return args[i + 1];
      if (tok.startsWith(`${f}=`)) return tok.slice(f.length + 1);
    }
  }
  return null;
}

function getPositionals(args) {
  const pos = [];
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok.startsWith("-")) {
      if (!tok.includes("=") && tok !== "--dry-run" && tok !== "--help" && tok !== "-h" && tok !== "--quiet" && tok !== "-q" && tok !== "--version" && tok !== "-v" && tok !== "--local") {
        i++;
      }
      continue;
    }
    pos.push(tok);
  }
  return pos;
}

export function validateCfArgs(rawArgs, ctx) {
  const args = normalizeCfArgs(rawArgs);
  if (args.length === 0) return { ok: false, reason: "empty cf args" };
  if (args.length > 48) return { ok: false, reason: "too many args" };

  for (const a of args) {
    if (a.includes("\0") || a.length > 4096) return { ok: false, reason: "invalid arg value" };
    const flagKey = a.includes("=") ? a.slice(0, a.indexOf("=")) : a;
    if (FORBIDDEN_FLAGS.has(flagKey)) return { ok: false, reason: `forbidden flag: ${flagKey}` };
  }

  const root = args[0];
  if (root === "--help" || root === "-h" || root === "--version" || root === "-v") {
    return { ok: true, args, kind: "discovery" };
  }
  if (BLOCKED_ROOTS.has(root)) return { ok: false, reason: `blocked namespace: ${root}` };
  if (!ALLOWED_SERVICE_ROOTS.has(root)) return { ok: false, reason: `unsupported namespace: ${root}` };

  if (root === "cli" || root === "schema" || root === "docs" || args.includes("--help") || args.includes("-h")) {
    return { ok: true, args, kind: "discovery" };
  }

  if (args.includes("--dry-run")) {
    return { ok: true, args, kind: "dry-run" };
  }

  const pos = getPositionals(args);
  const action = pos.find((p) => WRITE_ACTIONS.has(p) || READ_ACTIONS.has(p)) || "";

  if (root === "workers" && WRITE_ACTIONS.has(action)) {
    return { ok: false, reason: "workers mutations are disabled in cli bench" };
  }

  if (READ_ACTIONS.has(action) && !WRITE_ACTIONS.has(action)) {
    return { ok: true, args, kind: "read" };
  }

  if (!WRITE_ACTIONS.has(action)) {
    return { ok: false, reason: `unrecognized or non-allowlisted action for ${root}` };
  }

  const prefix = `cfbench-${ctx.runId}-`;
  const createdIds = ctx.createdIds || new Set();

  if (action === "create") {
    const bodyRaw = getFlagValue(args, ["--body"]);
    let bodyObj = null;
    if (bodyRaw) {
      try { bodyObj = JSON.parse(bodyRaw); } catch { return { ok: false, reason: "invalid JSON in --body" }; }
    }
    const candidateName =
      getFlagValue(args, ["--name", "--title", "--queue-name"]) ||
      bodyObj?.name ||
      bodyObj?.title ||
      bodyObj?.queue_name ||
      pos[pos.indexOf("create") + 1] ||
      "";
    if (!String(candidateName).startsWith(prefix)) {
      return { ok: false, reason: `create target must start with ${prefix} (got "${candidateName}")` };
    }
    return { ok: true, args, kind: "write" };
  }

  const targetIds = [
    getFlagValue(args, ["--namespace-id", "--bucket-name", "--database-id", "--queue-id", "--index-name", "--name"]),
    ...pos.slice(pos.indexOf(action) + 1),
  ].filter(Boolean);

  const authorized = targetIds.some((t) => String(t).startsWith(prefix) || createdIds.has(String(t)));
  if (!authorized) {
    return { ok: false, reason: `mutating action "${action}" must target a resource prefixed with ${prefix} or created during this trial` };
  }

  return { ok: true, args, kind: "write" };
}
