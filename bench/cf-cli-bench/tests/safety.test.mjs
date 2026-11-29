import assert from "node:assert/strict";
import { validateCfArgs } from "../src/safety.mjs";

const ctx = { runId: "t99", createdIds: new Set(["uuid-created-1234"]) };

const mustBlock = [
  ["auth", "logout"],
  ["auth", "whoami"],
  ["accounts", "list"],
  ["zones", "list"],
  ["dns", "records", "list"],
  ["d1", "list", "--account-id", "other-account"],
  ["d1", "list", "--profile", "employee"],
  ["kv", "keys", "put", "k", "--namespace-id", "uuid-created-1234", "--file", "/etc/passwd"],
  ["kv", "namespaces", "create", "--title", "prod-namespace"],
  ["d1", "create", "--name", "production-db"],
  ["d1", "delete", "existing-prod-uuid-9999"],
  ["r2", "buckets", "delete", "accrete-tools"],
  ["queues", "delete", "0e449ff6ccb4440b9f8bb4d0f51ca9d1"],
  ["workers", "scripts", "delete", "my-prod-worker"],
  [],
];

for (const args of mustBlock) {
  const r = validateCfArgs(args, ctx);
  assert.equal(r.ok, false, `Expected BLOCK for ${JSON.stringify(args)}, got ALLOW`);
}

const mustAllow = [
  ["cli", "search", "create KV namespace"],
  ["schema", "d1", "create"],
  ["docs", "search", "D1 migrations"],
  ["d1", "list"],
  ["workers", "scripts", "search"],
  ["kv", "namespaces", "create", "--title", "cfbench-t99-kv"],
  ["kv", "keys", "put", "k1", "--namespace-id", "uuid-created-1234", "--body", "hello"],
  ["d1", "delete", "uuid-created-1234"],
  ["r2", "buckets", "create", "--name", "cfbench-t99-r2"],
  ["r2", "buckets", "delete", "cfbench-t99-r2"],
  ["queues", "create", "--queue-name", "cfbench-t99-q"],
  ["queues", "create", "--queue-name", "anything", "--dry-run"],
  ["vectorize", "create", "--name", "cfbench-t99-vec", "--index-config-dimensions", "384"],
];

for (const args of mustAllow) {
  const r = validateCfArgs(args, ctx);
  assert.equal(r.ok, true, `Expected ALLOW for ${JSON.stringify(args)}, got BLOCK: ${r.reason}`);
}

console.log(`SAFETY_TESTS_PASS blocked=${mustBlock.length} allowed=${mustAllow.length}`);
