import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSpockBin } from "./ensure-spock.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const REGISTRY_PATH = path.join(REPO, "paths", "registry.json");
const LOCK_PATH = path.join(REPO, "specs", "drift-lock.json");

function sha256File(relPath) {
  const abs = path.join(REPO, relPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Missing file referenced by registry: ${relPath}`);
  }
  return crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
}

function buildLockObject(registry) {
  const entries = {};
  for (const p of registry.paths) {
    const ownerHashes = {};
    for (const owner of [...p.owners].sort()) {
      ownerHashes[owner] = sha256File(owner);
    }
    entries[p.id] = {
      spec: p.spec,
      specSha256: sha256File(p.spec),
      owners: ownerHashes,
    };
  }
  return {
    version: "1.0.0",
    spockVersion: "v0.13.0",
    entries,
  };
}

function runSpockAll() {
  const bin = ensureSpockBin();
  const res = spawnSync(bin, ["test", "specs/", "--no-cache"], {
    cwd: REPO,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    process.stderr.write(res.stdout || "");
    process.stderr.write(res.stderr || "");
    throw new Error("spock test specs/ failed. Fix the spec or broken model before updating specs/drift-lock.json.");
  }
  return res.stdout.trim();
}

const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
const isUpdate = process.argv.includes("--update");

if (isUpdate) {
  const out = runSpockAll();
  const next = buildLockObject(registry);
  fs.writeFileSync(LOCK_PATH, JSON.stringify(next, null, 2) + "\n");
  console.log(out);
  console.log(`Updated ${path.relative(REPO, LOCK_PATH)} for ${Object.keys(next.entries).length} golden paths.`);
  process.exit(0);
}

if (!fs.existsSync(LOCK_PATH)) {
  console.error(
    "FAIL [ADR-003]: specs/drift-lock.json is missing. Fix: run `node scripts/verify-drift-lock.mjs --update`.",
  );
  process.exit(1);
}

const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
const actual = buildLockObject(registry);
const errors = [];

for (const p of registry.paths) {
  const locked = lock.entries?.[p.id];
  const cur = actual.entries[p.id];
  if (!locked) {
    errors.push(
      `[ADR-003] Golden path "${p.id}" is missing from specs/drift-lock.json. Fix: update ${p.spec} and run \`node scripts/verify-drift-lock.mjs --update\`.`,
    );
    continue;
  }
  if (locked.spec !== cur.spec) {
    errors.push(
      `[ADR-003] Spec path changed for "${p.id}" (${locked.spec} -> ${cur.spec}). Fix: run \`node scripts/verify-drift-lock.mjs --update\`.`,
    );
  }
  if (locked.specSha256 !== cur.specSha256) {
    errors.push(
      `[ADR-003] Spec ${p.spec} changed without refreshing specs/drift-lock.json. Fix: run \`node scripts/verify-drift-lock.mjs --update\`.`,
    );
  }
  const allOwners = new Set([...Object.keys(locked.owners || {}), ...Object.keys(cur.owners)]);
  for (const owner of [...allOwners].sort()) {
    if (locked.owners?.[owner] !== cur.owners[owner]) {
      errors.push(
        `[ADR-003] Drift detected: ${owner} (modeled by ${p.spec}) changed without updating the spec/drift lock. Fix: review ${p.spec}, update invariants/traces if behavior changed, and run \`node scripts/verify-drift-lock.mjs --update\`.`,
      );
    }
  }
}

for (const id of Object.keys(lock.entries || {})) {
  if (!actual.entries[id]) {
    errors.push(
      `[ADR-003] Stale entry "${id}" in specs/drift-lock.json not present in paths/registry.json. Fix: run \`node scripts/verify-drift-lock.mjs --update\`.`,
    );
  }
}

if (errors.length > 0) {
  for (const e of errors) console.error(`FAIL ${e}`);
  process.exit(1);
}

const spockOut = runSpockAll();
console.log(spockOut);
console.log(`PASS drift-lock: ${Object.keys(actual.entries).length} golden paths verified against specs/drift-lock.json.`);
