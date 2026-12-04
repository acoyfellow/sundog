const WRANGLER_KEY_CHECKS = [
  ["kv_namespaces", /\bkv_namespaces\b|\bkv\s+namespace\b/i],
  ["r2_buckets", /\br2_buckets\b|\br2\s+bucket\b/i],
  ["d1_databases", /\bd1_databases\b|\bd1\s+database\b/i],
  ["durable_objects", /\bdurable_objects\b|\bdurable\s+object\b/i],
  ["migrations", /\bmigrations\b|\brenamed_classes\b|\bnew_sqlite_classes\b/i],
  ["queues", /\bqueues\b|\bdead_letter_queue\b|\bproducer\b/i],
  ["workflows", /\bworkflows\b|\bworkflow\b/i],
  ["hyperdrive", /\bhyperdrive\b/i],
  ["vectorize", /\bvectorize\b/i],
  ["ai", /\bworkers\s+ai\b|\b"AI"\b|\bai\s+binding\b/i],
  ["routes", /\bcustom_domain\b|\bzone_name\b|\broutes\b/i],
  ["tail_consumers", /\btail_consumers\b|\btail\s+consumer\b/i],
  ["triggers", /\btriggers\b|\bcron\b/i],
  ["services", /\bservices\b|\bservice\s+binding\b|\bentrypoint\b/i],
  ["analytics_engine_datasets", /\banalytics_engine_datasets\b|\banalytics\s+engine\b/i],
  ["assets", /\bassets\b|\bnot_found_handling\b/i],
];

const NEG_RE =
  /\b(?:do\s+not|don't|never|without|exclude|omit|avoid|must\s+not|forbid(?:den)?|no\s+unrequested|not\s+(?:include|add|emit|configure|define)|leave\s+out|skip|ignore|strip|drop)\b/i;

const EXAMPLE_RE =
  /\b(?:example|template|reference|existing|current|old|legacy|below\s+is\s+a|here\s+is\s+a|sample|boilerplate)\b/i;

export function checkWranglerIntentKeys(message, obj) {
  const issues = [];
  const stripped = String(message || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\{[\s\S]*?\}/g, " ");
  const clauses = stripped
    .split(/[.\n;]+/)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const [key, re] of WRANGLER_KEY_CHECKS) {
    let positiveMention = false;
    let forbiddenMention = false;
    for (const clause of clauses) {
      const m = re.exec(clause);
      if (!m) continue;
      const before = clause.slice(0, m.index);
      if (NEG_RE.test(before)) {
        forbiddenMention = true;
      } else if (!EXAMPLE_RE.test(before)) {
        positiveMention = true;
      }
    }
    if (forbiddenMention && !positiveMention) {
      if (key in obj) {
        issues.push(`Remove forbidden/unrequested top-level wrangler.jsonc key "${key}".`);
      }
    } else if (positiveMention && !(key in obj)) {
      issues.push(`Missing required top-level wrangler.jsonc key "${key}".`);
    }
  }
  return issues;
}

export function checkGeneralCloudflareHallucinations(message, text) {
  const issues = [];
  const cfMentions = /\b(cloudflare|worker|d1|r2|kv|durable\s*object|wrangler|cf\s+cli)\b/i.test(String(message || ""));
  if (!cfMentions) return issues;
  const s = String(text || "");
  if (/\blastInsertId\b/.test(s)) {
    issues.push("Use ONLY `result.meta.last_row_id` for D1 insert IDs and do not echo invalid API names.");
  }
  if (/\.execute\s*\(/.test(s)) {
    issues.push("D1PreparedStatement uses `.run()` / `.all()` / `.first()` — remove `.execute(...)`.");
  }
  if (/\.copy\s*\(/.test(s) && /\br2\b/i.test(String(message || ""))) {
    issues.push("R2Bucket has no `.copy()` method — show `get` + `put` + `delete` without repeating `.copy(...)`.");
  }
  if (/!res\.cursor\b/.test(s) && /\bkv\b/i.test(String(message || ""))) {
    issues.push("KV pagination checks `!res.list_complete` — remove `!res.cursor`.");
  }
  if (/this\.state\.storage\b/.test(s)) {
    issues.push("DurableObject uses `this.ctx.storage` — remove `this.state.storage`.");
  }
  if (/\bcf\s+(kv|r2|d1|workers):/i.test(s)) {
    issues.push("Use space-separated `cf` CLI v1 subcommands instead of colon syntax.");
  }
  return issues;
}
