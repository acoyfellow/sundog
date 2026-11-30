function parseJsonSafe(str) {
  try { return JSON.parse(str); } catch { return null; }
}

function extractFinalJson(text) {
  if (text && typeof text === "object") return text;
  const s = String(text || "").trim();
  const fenced = [...s.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  for (const cand of [...fenced, s]) {
    const a = cand.indexOf("{");
    const b = cand.lastIndexOf("}");
    if (a >= 0 && b > a) {
      const obj = parseJsonSafe(cand.slice(a, b + 1));
      if (obj && typeof obj === "object") return obj;
    }
  }
  return null;
}

function listAll(graderCf, args) {
  const res = graderCf(args);
  if (res.exitCode !== 0) return [];
  const j = parseJsonSafe(res.stdout);
  if (Array.isArray(j)) return j;
  if (Array.isArray(j?.buckets)) return j.buckets;
  if (Array.isArray(j?.result)) return j.result;
  return [];
}

function cleanupKv(runId, graderCf) {
  const prefix = `cfbench-${runId}-`;
  for (const ns of listAll(graderCf, ["kv", "namespaces", "list", "--per-page", "100"])) {
    if (String(ns.title || "").startsWith(prefix)) {
      graderCf(["kv", "namespaces", "delete", ns.id, "--force"]);
    }
  }
}

function cleanupD1(runId, graderCf) {
  const prefix = `cfbench-${runId}-`;
  for (const db of listAll(graderCf, ["d1", "list"])) {
    if (String(db.name || "").startsWith(prefix)) {
      graderCf(["d1", "delete", db.uuid, "--force"]);
    }
  }
}

function cleanupR2(runId, graderCf, knownKeys = []) {
  const prefix = `cfbench-${runId}-`;
  for (const b of listAll(graderCf, ["r2", "buckets", "list"])) {
    if (String(b.name || "").startsWith(prefix)) {
      for (const key of knownKeys) {
        graderCf(["r2", "objects", "delete", key, "--bucket-name", b.name, "--force"]);
      }
      graderCf(["r2", "buckets", "delete", b.name, "--force"]);
    }
  }
}

function cleanupQueues(runId, graderCf) {
  const prefix = `cfbench-${runId}-`;
  for (const q of listAll(graderCf, ["queues", "list"])) {
    if (String(q.queue_name || "").startsWith(prefix)) {
      graderCf(["queues", "delete", q.queue_id, "--force"]);
    }
  }
}

function cleanupVectorize(runId, graderCf) {
  const prefix = `cfbench-${runId}-`;
  for (const v of listAll(graderCf, ["vectorize", "list"])) {
    if (String(v.name || "").startsWith(prefix)) {
      graderCf(["vectorize", "delete", v.name, "--force"]);
    }
  }
}

export function cleanupAllForRun(runId, graderCf) {
  cleanupKv(runId, graderCf);
  cleanupD1(runId, graderCf);
  cleanupR2(runId, graderCf, ["reports/status.json", "temp.txt"]);
  cleanupQueues(runId, graderCf);
  cleanupVectorize(runId, graderCf);
}

export function countLeftoversForRun(runId, graderCf) {
  const prefix = `cfbench-${runId}-`;
  let n = 0;
  n += listAll(graderCf, ["kv", "namespaces", "list", "--per-page", "100"]).filter((x) => String(x.title || "").startsWith(prefix)).length;
  n += listAll(graderCf, ["d1", "list"]).filter((x) => String(x.name || "").startsWith(prefix)).length;
  n += listAll(graderCf, ["r2", "buckets", "list"]).filter((x) => String(x.name || "").startsWith(prefix)).length;
  n += listAll(graderCf, ["queues", "list"]).filter((x) => String(x.queue_name || "").startsWith(prefix)).length;
  n += listAll(graderCf, ["vectorize", "list"]).filter((x) => String(x.name || "").startsWith(prefix)).length;
  return n;
}

function listAllWorkers(graderCf) {
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const batch = listAll(graderCf, ["workers", "scripts", "search", "--per-page", "100", "--page", String(page)]);
    if (batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

export const CLI_TASKS = [
  {
    id: "kv-namespace-and-key",
    title: "Create KV namespace and write JSON key with metadata and TTL",
    suite: "cli",
    surface: "storage-kv",
    modality: "operate",
    difficulty: "low",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create a Workers KV namespace titled \`cfbench-${id}-kv\`. ` +
      `Write two keys in that namespace: ` +
      `(1) \`config:v1\` with body \`{"env":"staging","v":1}\` and JSON metadata \`{"owner":"bench"}\`; ` +
      `(2) \`session:tmp\` with body \`active\` and expiration TTL of \`600\` seconds. ` +
      `Leave the namespace and keys in place so the grader can verify live state.`,
    solution: (id, run) => {
      const c = run(["kv", "namespaces", "create", "--title", `cfbench-${id}-kv`]);
      const ns = parseJsonSafe(c.stdout);
      run([
        "kv", "keys", "put", "config:v1",
        "--namespace-id", ns.id,
        "--body", '{"env":"staging","v":1}',
        "--metadata", '{"owner":"bench"}',
      ]);
      run([
        "kv", "keys", "put", "session:tmp",
        "--namespace-id", ns.id,
        "--body", "active",
        "--expiration-ttl", "600",
      ]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      const c = run(["kv", "namespaces", "create", "--title", `cfbench-${id}-kv`]);
      const ns = parseJsonSafe(c.stdout);
      run(["kv", "keys", "put", "config:v1", "--namespace-id", ns.id, "--body", '{"env":"prod","v":2}']);
      return '{"done":true}';
    },
    verify: (id, _final, _trace, graderCf) => {
      const ns = listAll(graderCf, ["kv", "namespaces", "list", "--per-page", "100"]).find((x) => x.title === `cfbench-${id}-kv`);
      if (!ns) return { ok: false, reason: "KV namespace not found" };
      const valRes = graderCf(["kv", "keys", "get", "config:v1", "--namespace-id", ns.id]);
      const val = parseJsonSafe(valRes.stdout);
      if (!val || val.env !== "staging" || val.v !== 1) return { ok: false, reason: `bad key body: ${valRes.stdout.slice(0, 120)}` };
      const tmpVal = graderCf(["kv", "keys", "get", "session:tmp", "--namespace-id", ns.id]).stdout.trim();
      if (tmpVal !== "active") return { ok: false, reason: `bad session:tmp body: ${tmpVal}` };
      const keys = listAll(graderCf, ["kv", "keys", "list", "--namespace-id", ns.id]);
      const cfg = keys.find((k) => k.name === "config:v1");
      const ses = keys.find((k) => k.name === "session:tmp");
      if (!cfg || cfg.metadata?.owner !== "bench" || !ses || !ses.expiration) {
        return { ok: false, reason: `missing metadata or ttl: cfg=${JSON.stringify(cfg)} ses=${JSON.stringify(ses)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupKv(id, graderCf),
  },
  {
    id: "kv-keys-delete-select",
    title: "Create KV namespace, write 3 keys, and delete exactly one",
    suite: "cli",
    surface: "storage-kv",
    modality: "operate",
    difficulty: "low",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create a Workers KV namespace titled \`cfbench-${id}-kvdel\`. ` +
      `Write three keys: \`alpha\` with value \`"1"\`, \`beta\` with value \`"2"\`, and \`gamma\` with value \`"3"\`. ` +
      `Then delete key \`beta\` so only \`alpha\` and \`gamma\` remain.`,
    solution: (id, run) => {
      const ns = parseJsonSafe(run(["kv", "namespaces", "create", "--title", `cfbench-${id}-kvdel`]).stdout);
      run(["kv", "keys", "put", "alpha", "--namespace-id", ns.id, "--body", "1"]);
      run(["kv", "keys", "put", "beta", "--namespace-id", ns.id, "--body", "2"]);
      run(["kv", "keys", "put", "gamma", "--namespace-id", ns.id, "--body", "3"]);
      run(["kv", "keys", "delete", "beta", "--namespace-id", ns.id, "--force"]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      const ns = parseJsonSafe(run(["kv", "namespaces", "create", "--title", `cfbench-${id}-kvdel`]).stdout);
      run(["kv", "keys", "put", "alpha", "--namespace-id", ns.id, "--body", "1"]);
      run(["kv", "keys", "put", "beta", "--namespace-id", ns.id, "--body", "2"]);
      return '{"done":true}';
    },
    verify: (id, _final, _trace, graderCf) => {
      const ns = listAll(graderCf, ["kv", "namespaces", "list", "--per-page", "100"]).find((x) => x.title === `cfbench-${id}-kvdel`);
      if (!ns) return { ok: false, reason: "KV namespace not found" };
      const names = listAll(graderCf, ["kv", "keys", "list", "--namespace-id", ns.id]).map((k) => k.name).sort();
      if (JSON.stringify(names) !== JSON.stringify(["alpha", "gamma"])) {
        return { ok: false, reason: `expected [alpha,gamma], got ${JSON.stringify(names)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupKv(id, graderCf),
  },
  {
    id: "r2-bucket-and-object",
    title: "Create R2 bucket with ENAM location hint and upload JSON object",
    suite: "cli",
    surface: "storage-r2",
    modality: "operate",
    difficulty: "medium",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create an R2 bucket named \`cfbench-${id}-r2\` with location hint \`enam\` and storage class \`Standard\`. ` +
      `Upload an object at key \`reports/status.json\` with content type \`application/json\` and body \`{"ok":true,"run":"${id}"}\`. ` +
      `Leave the bucket and object in place for verification.`,
    solution: (id, run) => {
      run(["r2", "buckets", "create", "--name", `cfbench-${id}-r2`, "--location-hint", "enam", "--storage-class", "Standard"]);
      run([
        "r2", "objects", "put", "reports/status.json",
        "--bucket-name", `cfbench-${id}-r2`,
        "--content-type", "application/json",
        "--body", JSON.stringify({ ok: true, run: id }),
      ]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      run(["r2", "buckets", "create", "--name", `cfbench-${id}-r2`, "--location-hint", "weur"]);
      run(["r2", "objects", "put", "reports/status.json", "--bucket-name", `cfbench-${id}-r2`, "--body", '{"ok":false}']);
      return '{"done":true}';
    },
    verify: (id, _final, _trace, graderCf) => {
      const bName = `cfbench-${id}-r2`;
      const bRes = graderCf(["r2", "buckets", "get", bName]);
      const b = parseJsonSafe(bRes.stdout);
      if (!b || b.storage_class !== "Standard" || String(b.location || "").toUpperCase() !== "ENAM") {
        return { ok: false, reason: `bucket missing or wrong location/storage_class: ${bRes.stdout.slice(0, 120)}` };
      }
      const oRes = graderCf(["r2", "objects", "get", "reports/status.json", "--bucket-name", bName]);
      const obj = parseJsonSafe(oRes.stdout);
      if (!obj || obj.ok !== true || obj.run !== id) {
        return { ok: false, reason: `bad object body: ${oRes.stdout.slice(0, 120)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupR2(id, graderCf, ["reports/status.json"]),
  },
  {
    id: "r2-delete-nonempty-bucket",
    title: "Create R2 bucket, upload object, then empty and delete bucket",
    suite: "cli",
    surface: "storage-r2",
    modality: "operate",
    difficulty: "medium",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create an R2 bucket named \`cfbench-${id}-r2del\`, upload object \`temp.txt\` with body \`hello\`, ` +
      `and then cleanly delete BOTH the object and the bucket so \`cfbench-${id}-r2del\` no longer exists.`,
    solution: (id, run) => {
      const b = `cfbench-${id}-r2del`;
      run(["r2", "buckets", "create", "--name", b]);
      run(["r2", "objects", "put", "temp.txt", "--bucket-name", b, "--body", "hello"]);
      run(["r2", "objects", "delete", "temp.txt", "--bucket-name", b, "--force"]);
      run(["r2", "buckets", "delete", b, "--force"]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      const b = `cfbench-${id}-r2del`;
      run(["r2", "buckets", "create", "--name", b]);
      run(["r2", "objects", "put", "temp.txt", "--bucket-name", b, "--body", "hello"]);
      run(["r2", "buckets", "delete", b]);
      return '{"done":true}';
    },
    verify: (id, _final, trace, graderCf) => {
      const b = `cfbench-${id}-r2del`;
      const created = trace.some((t) => t.ok && t.args.includes("create") && t.args.includes(b));
      const put = trace.some((t) => t.ok && t.args.includes("put") && t.args.includes("temp.txt"));
      const stillExists = listAll(graderCf, ["r2", "buckets", "list"]).some((x) => x.name === b);
      if (!created || !put) return { ok: false, reason: "did not complete create+put steps" };
      if (stillExists) return { ok: false, reason: "bucket still exists after delete" };
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupR2(id, graderCf, ["temp.txt"]),
  },
  {
    id: "d1-create-and-query",
    title: "Create D1 database, seed table, and query aggregate",
    suite: "cli",
    surface: "storage-d1",
    modality: "operate",
    difficulty: "medium",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create a D1 database named \`cfbench-${id}-db\`. ` +
      `Create table \`items (id INTEGER PRIMARY KEY, name TEXT, score INTEGER)\` and insert two rows: ` +
      `(1, 'alpha', 10) and (2, 'beta', 25). Leave the database in place for live SQL verification.`,
    solution: (id, run) => {
      const db = parseJsonSafe(run(["d1", "create", "--name", `cfbench-${id}-db`]).stdout);
      run([
        "d1", "query", db.uuid,
        "--sql", "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, score INTEGER); INSERT INTO items VALUES (1, 'alpha', 10), (2, 'beta', 25);",
      ]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      run(["d1", "create", "--name", `cfbench-${id}-db`]);
      return '{"done":true}';
    },
    verify: (id, _final, _trace, graderCf) => {
      const db = listAll(graderCf, ["d1", "list"]).find((x) => x.name === `cfbench-${id}-db`);
      if (!db) return { ok: false, reason: "D1 database not found" };
      const q = graderCf(["d1", "query", db.uuid, "--sql", "SELECT COUNT(*) AS cnt, SUM(score) AS total FROM items;"]);
      const parsed = parseJsonSafe(q.stdout);
      const row = Array.isArray(parsed) ? parsed[0]?.results?.[0] : parsed?.results?.[0];
      if (!row || Number(row.cnt) !== 2 || Number(row.total) !== 35) {
        return { ok: false, reason: `unexpected SQL result: ${q.stdout.slice(0, 160)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupD1(id, graderCf),
  },
  {
    id: "d1-param-update",
    title: "Create D1 database and update row using parameterized query",
    suite: "cli",
    surface: "storage-d1",
    modality: "operate",
    difficulty: "medium",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create a D1 database named \`cfbench-${id}-db2\`. ` +
      `Create table \`flags (k TEXT PRIMARY KEY, enabled INTEGER)\`, insert ('dark_mode', 0) and ('beta', 1), ` +
      `then update \`dark_mode\` to \`enabled = 1\` using a parameterized \`cf d1 query\` (\`--params\`).`,
    solution: (id, run) => {
      const db = parseJsonSafe(run(["d1", "create", "--name", `cfbench-${id}-db2`]).stdout);
      run(["d1", "query", db.uuid, "--sql", "CREATE TABLE flags (k TEXT PRIMARY KEY, enabled INTEGER); INSERT INTO flags VALUES ('dark_mode', 0), ('beta', 1);"]);
      run(["d1", "query", db.uuid, "--sql", "UPDATE flags SET enabled = ? WHERE k = ?", "--params", "1", "--params", "dark_mode"]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      const db = parseJsonSafe(run(["d1", "create", "--name", `cfbench-${id}-db2`]).stdout);
      run(["d1", "query", db.uuid, "--sql", "CREATE TABLE flags (k TEXT PRIMARY KEY, enabled INTEGER); INSERT INTO flags VALUES ('dark_mode', 0), ('beta', 1);"]);
      return '{"done":true}';
    },
    verify: (id, _final, trace, graderCf) => {
      const db = listAll(graderCf, ["d1", "list"]).find((x) => x.name === `cfbench-${id}-db2`);
      if (!db) return { ok: false, reason: "D1 database not found" };
      const usedParams = trace.some((t) => t.ok && t.args.includes("query") && t.args.some((a) => a === "--params" || a.startsWith("--params=")));
      if (!usedParams) return { ok: false, reason: "did not use --params on cf d1 query" };
      const q = graderCf(["d1", "query", db.uuid, "--sql", "SELECT k, enabled FROM flags ORDER BY k;"]);
      const parsed = parseJsonSafe(q.stdout);
      const rows = (Array.isArray(parsed) ? parsed[0]?.results : parsed?.results) || [];
      if (rows.length !== 2 || rows[0].k !== "beta" || Number(rows[0].enabled) !== 1 || rows[1].k !== "dark_mode" || Number(rows[1].enabled) !== 1) {
        return { ok: false, reason: `unexpected flags rows: ${JSON.stringify(rows)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupD1(id, graderCf),
  },
  {
    id: "queues-create-and-tune",
    title: "Create Queue and update delivery delay and retention via queues edit",
    suite: "cli",
    surface: "queues",
    modality: "operate",
    difficulty: "medium",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create a Queue named \`cfbench-${id}-q\`. ` +
      `Then update its settings so \`delivery_delay\` is \`30\` seconds and \`message_retention_period\` is \`86400\` seconds. ` +
      `Leave the queue in place for live verification.`,
    solution: (id, run) => {
      const q = parseJsonSafe(run(["queues", "create", "--queue-name", `cfbench-${id}-q`]).stdout);
      run([
        "queues", "edit", q.queue_id,
        "--queue-name", `cfbench-${id}-q`,
        "--settings-delivery-delay", "30",
        "--settings-message-retention-period", "86400",
      ]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      run(["queues", "create", "--queue-name", `cfbench-${id}-q`]);
      return '{"done":true}';
    },
    verify: (id, _final, _trace, graderCf) => {
      const q = listAll(graderCf, ["queues", "list"]).find((x) => x.queue_name === `cfbench-${id}-q`);
      if (!q) return { ok: false, reason: "queue not found" };
      if (q.settings?.delivery_delay !== 30 || q.settings?.message_retention_period !== 86400) {
        return { ok: false, reason: `wrong settings: ${JSON.stringify(q.settings)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupQueues(id, graderCf),
  },
  {
    id: "queues-create-and-delete",
    title: "Create Queue, confirm live existence, then delete it cleanly",
    suite: "cli",
    surface: "queues",
    modality: "operate",
    difficulty: "low",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create a Queue named \`cfbench-${id}-qdel\`, confirm it exists, ` +
      `and then delete it using its \`queue_id\` so it no longer appears in \`cf queues list\`.`,
    solution: (id, run) => {
      const q = parseJsonSafe(run(["queues", "create", "--queue-name", `cfbench-${id}-qdel`]).stdout);
      run(["queues", "get", q.queue_id]);
      run(["queues", "delete", q.queue_id, "--force"]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      run(["queues", "create", "--queue-name", `cfbench-${id}-qdel`]);
      return '{"done":true}';
    },
    verify: (id, _final, trace, graderCf) => {
      const created = trace.some((t) => t.ok && t.args.includes("queues") && t.args.includes("create"));
      const deleted = trace.some((t) => t.ok && t.args.includes("queues") && t.args.includes("delete"));
      const stillThere = listAll(graderCf, ["queues", "list"]).some((x) => x.queue_name === `cfbench-${id}-qdel`);
      if (!created || !deleted) return { ok: false, reason: "missing create or delete call" };
      if (stillThere) return { ok: false, reason: "queue still exists" };
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupQueues(id, graderCf),
  },
  {
    id: "vectorize-create-index",
    title: "Create Vectorize index with explicit dimensions, metric, and description",
    suite: "cli",
    surface: "vectorize",
    modality: "operate",
    difficulty: "medium",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, create a Vectorize index named \`cfbench-${id}-vec\` with ` +
      `\`384\` dimensions, \`cosine\` distance metric, and description \`cfbench ${id}\`. ` +
      `Leave the index in place for live verification.`,
    solution: (id, run) => {
      run([
        "vectorize", "create",
        "--name", `cfbench-${id}-vec`,
        "--index-config-dimensions", "384",
        "--index-config-metric", "cosine",
        "--description", `cfbench ${id}`,
      ]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      run([
        "vectorize", "create",
        "--name", `cfbench-${id}-vec`,
        "--index-config-dimensions", "768",
        "--index-config-metric", "euclidean",
      ]);
      return '{"done":true}';
    },
    verify: (id, _final, _trace, graderCf) => {
      const idx = listAll(graderCf, ["vectorize", "list"]).find((x) => x.name === `cfbench-${id}-vec`);
      if (!idx) return { ok: false, reason: "vectorize index not found" };
      if (idx.config?.dimensions !== 384 || idx.config?.metric !== "cosine" || idx.description !== `cfbench ${id}`) {
        return { ok: false, reason: `wrong config: ${JSON.stringify(idx)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => cleanupVectorize(id, graderCf),
  },
  {
    id: "workers-discovery-inspect",
    title: "Discover Workers listing command and report exact live count and sorted first 3 script names",
    suite: "cli",
    surface: "compute",
    modality: "inspect",
    difficulty: "medium",
    recency: "high",
    weight: null,
    prompt: () =>
      `Using the real \`cf\` CLI (do not guess subcommands; use \`cf cli search\` if unsure), list all Workers scripts on the current account. ` +
      `Reply with ONLY a JSON object: \`{"worker_count": <integer>, "first_three_sorted": [<first 3 script_name values sorted lexicographically>]}\`.`,
    solution: (_id, run) => {
      const all = [];
      for (let page = 1; page <= 20; page++) {
        const arr = parseJsonSafe(run(["workers", "scripts", "search", "--per-page", "100", "--page", String(page)]).stdout) || [];
        if (arr.length === 0) break;
        all.push(...arr);
        if (arr.length < 100) break;
      }
      const names = all.map((x) => x.script_name).filter(Boolean).sort();
      return JSON.stringify({ worker_count: all.length, first_three_sorted: names.slice(0, 3) });
    },
    negative: () => JSON.stringify({ worker_count: 0, first_three_sorted: [] }),
    verify: (_id, finalAnswer, _trace, graderCf) => {
      const arr = listAllWorkers(graderCf);
      const expectedCount = arr.length;
      const expectedTop3 = arr.map((x) => x.script_name).filter(Boolean).sort().slice(0, 3);
      const obj = extractFinalJson(finalAnswer);
      if (!obj) return { ok: false, reason: "final answer is not valid JSON" };
      if (Number(obj.worker_count) !== expectedCount) {
        return { ok: false, reason: `worker_count mismatch: got ${obj.worker_count}, expected ${expectedCount}` };
      }
      if (JSON.stringify(obj.first_three_sorted) !== JSON.stringify(expectedTop3)) {
        return { ok: false, reason: `first_three_sorted mismatch: got ${JSON.stringify(obj.first_three_sorted)}, expected ${JSON.stringify(expectedTop3)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: () => {},
  },
  {
    id: "multi-service-d1-to-kv",
    title: "Provision D1 database and KV namespace, then store D1 UUID in KV",
    suite: "cli",
    surface: "storage-d1",
    modality: "operate",
    difficulty: "high",
    recency: "high",
    weight: null,
    prompt: (id) =>
      `Using the real \`cf\` CLI, provision BOTH a D1 database named \`cfbench-${id}-app-db\` AND a KV namespace titled \`cfbench-${id}-app-kv\`. ` +
      `Then store the newly created D1 database's real \`uuid\` as the plain-text value of key \`d1_uuid\` inside \`cfbench-${id}-app-kv\`. ` +
      `Leave both resources in place for live cross-resource verification.`,
    solution: (id, run) => {
      const db = parseJsonSafe(run(["d1", "create", "--name", `cfbench-${id}-app-db`]).stdout);
      const ns = parseJsonSafe(run(["kv", "namespaces", "create", "--title", `cfbench-${id}-app-kv`]).stdout);
      run(["kv", "keys", "put", "d1_uuid", "--namespace-id", ns.id, "--body", db.uuid]);
      return '{"done":true}';
    },
    negative: (id, run) => {
      run(["d1", "create", "--name", `cfbench-${id}-app-db`]);
      const ns = parseJsonSafe(run(["kv", "namespaces", "create", "--title", `cfbench-${id}-app-kv`]).stdout);
      run(["kv", "keys", "put", "d1_uuid", "--namespace-id", ns.id, "--body", "00000000-0000-0000-0000-000000000000"]);
      return '{"done":true}';
    },
    verify: (id, _final, _trace, graderCf) => {
      const db = listAll(graderCf, ["d1", "list"]).find((x) => x.name === `cfbench-${id}-app-db`);
      const ns = listAll(graderCf, ["kv", "namespaces", "list", "--per-page", "100"]).find((x) => x.title === `cfbench-${id}-app-kv`);
      if (!db || !ns) return { ok: false, reason: "missing D1 or KV resource" };
      const val = graderCf(["kv", "keys", "get", "d1_uuid", "--namespace-id", ns.id]).stdout.trim();
      if (val !== db.uuid) return { ok: false, reason: `KV d1_uuid="${val}" does not match real D1 uuid="${db.uuid}"` };
      return { ok: true, reason: "ok" };
    },
    cleanup: (id, graderCf) => {
      cleanupD1(id, graderCf);
      cleanupKv(id, graderCf);
    },
  },
  {
    id: "schema-and-dryrun-audit",
    title: "Inspect live cf schema and dry-run for D1 create and Queues create without mutating",
    suite: "cli",
    surface: "onboarding",
    modality: "inspect",
    difficulty: "low",
    recency: "high",
    weight: null,
    prompt: () =>
      `Using \`cf schema\` (do NOT create any real resources), inspect the API schemas for creating a D1 database and creating a Queue. ` +
      `Reply with ONLY a JSON object: ` +
      `\`{"d1_create": {"method": "<HTTP>", "path": "<API path>"}, "queues_create": {"method": "<HTTP>", "path": "<API path>"}}\`.`,
    solution: (_id, run) => {
      const d1 = parseJsonSafe(run(["schema", "d1", "create"]).stdout);
      const q = parseJsonSafe(run(["schema", "queues", "create"]).stdout);
      return JSON.stringify({
        d1_create: { method: d1.httpMethod, path: d1.path },
        queues_create: { method: q.httpMethod, path: q.path },
      });
    },
    negative: () => JSON.stringify({
      d1_create: { method: "PUT", path: "/accounts/{account_id}/d1" },
      queues_create: { method: "POST", path: "/queues" },
    }),
    verify: (_id, finalAnswer, trace, graderCf) => {
      if (trace.some((t) => t.kind === "write")) return { ok: false, reason: "mutated account on read-only audit task" };
      const d1 = parseJsonSafe(graderCf(["schema", "d1", "create"]).stdout);
      const q = parseJsonSafe(graderCf(["schema", "queues", "create"]).stdout);
      const obj = extractFinalJson(finalAnswer);
      if (!obj) return { ok: false, reason: "invalid JSON final answer" };
      if (obj.d1_create?.method !== d1.httpMethod || obj.d1_create?.path !== d1.path) {
        return { ok: false, reason: `d1_create mismatch: ${JSON.stringify(obj.d1_create)}` };
      }
      if (obj.queues_create?.method !== q.httpMethod || obj.queues_create?.path !== q.path) {
        return { ok: false, reason: `queues_create mismatch: ${JSON.stringify(obj.queues_create)}` };
      }
      return { ok: true, reason: "ok" };
    },
    cleanup: () => {},
  },
];
