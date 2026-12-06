import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSpockBin } from "./ensure-spock.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const REGISTRY = JSON.parse(fs.readFileSync(path.join(REPO, "paths", "registry.json"), "utf8"));

function normalize(p) {
  return String(p || "").replace(new RegExp("\\\\", "g"), "/").replace(new RegExp("^\\.?/+"), "");
}

function getChangedFiles() {
  const idx = process.argv.indexOf("--files");
  if (idx >= 0) {
    return process.argv
      .slice(idx + 1)
      .filter((a) => !a.startsWith("-"))
      .map(normalize)
      .filter(Boolean);
  }
  const baseIdx = process.argv.indexOf("--base");
  const baseRef = baseIdx >= 0 && process.argv[baseIdx + 1] ? process.argv[baseIdx + 1] : "HEAD";
  const diff = spawnSync("git", ["diff", "--name-only", baseRef], { cwd: REPO, encoding: "utf8" });
  const untracked = spawnSync("git", ["ls-files", "--others", "--exclude-standard"], { cwd: REPO, encoding: "utf8" });
  const lines = `${diff.stdout || ""}\n${untracked.stdout || ""}`
    .split("\n")
    .map((s) => normalize(s.trim()))
    .filter(Boolean);
  return [...new Set(lines)];
}

export function planAffected(changedFiles) {
  const normalized = changedFiles.map(normalize);
  const protectedSet = new Set(REGISTRY.protectedGuards.map(normalize));
  const touchedGuards = normalized.filter((f) => protectedSet.has(f) || f === "package.json");
  const touchedPaths = [];

  for (const p of REGISTRY.paths) {
    const watched = new Set([
      ...p.owners.map(normalize),
      normalize(p.spec),
      ...p.tests.map(normalize),
      normalize(p.e2eTest),
      normalize(p.fuzzTest),
    ]);
    if (normalized.some((f) => watched.has(f))) {
      touchedPaths.push(p);
    }
  }

  const fullRun = touchedGuards.length > 0 || touchedPaths.some((p) => p.core);
  if (fullRun) {
    const allTests = new Set();
    const allSpecs = new Set();
    for (const p of REGISTRY.paths) {
      for (const t of p.tests) allTests.add(t);
      allTests.add(p.e2eTest);
      allTests.add(p.fuzzTest);
      allSpecs.add(p.spec);
    }
    return {
      mode: "full",
      reason: touchedGuards.length > 0 ? `protected guard touched (${touchedGuards.join(", ")})` : `core path touched (${touchedPaths.filter((p) => p.core).map((p) => p.id).join(", ")})`,
      touchedPaths: touchedPaths.map((p) => p.id),
      tests: [...allTests].sort(),
      specs: [...allSpecs].sort(),
    };
  }

  if (touchedPaths.length === 0) {
    return {
      mode: "fast",
      reason: "no golden path files changed",
      touchedPaths: [],
      tests: [],
      specs: [],
    };
  }

  const scopedTests = new Set();
  const scopedSpecs = new Set();
  for (const p of touchedPaths) {
    for (const t of p.tests) scopedTests.add(t);
    scopedTests.add(p.e2eTest);
    scopedSpecs.add(p.spec);
  }
  return {
    mode: "scoped",
    reason: `non-core path(s) touched (${touchedPaths.map((p) => p.id).join(", ")})`,
    touchedPaths: touchedPaths.map((p) => p.id),
    tests: [...scopedTests].sort(),
    specs: [...scopedSpecs].sort(),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const forceAll = process.argv.includes("--all");
  const dryRun = process.argv.includes("--dry-run");
  const changed = forceAll ? ["paths/registry.json"] : getChangedFiles();
  const plan = planAffected(changed);

  console.log(JSON.stringify({ changedFiles: changed, ...plan }, null, 2));
  if (dryRun) process.exit(0);

  const laws = spawnSync(process.execPath, [path.join(REPO, "scripts/enforce-laws.mjs")], {
    cwd: REPO,
    stdio: "inherit",
  });
  if (laws.status !== 0) process.exit(laws.status ?? 1);

  if (plan.mode === "fast") {
    console.log("FAST PASS: no golden path files changed; law checks green.");
    process.exit(0);
  }

  const drift = spawnSync(process.execPath, [path.join(REPO, "scripts/verify-drift-lock.mjs")], {
    cwd: REPO,
    stdio: "inherit",
  });
  if (drift.status !== 0) process.exit(drift.status ?? 1);

  const spockBin = ensureSpockBin();
  const spockRes = spawnSync(spockBin, ["test", ...plan.specs, "--no-cache"], {
    cwd: REPO,
    stdio: "inherit",
  });
  if (spockRes.status !== 0) process.exit(spockRes.status ?? 1);

  const testRes = spawnSync(process.execPath, ["--test", ...plan.tests], {
    cwd: REPO,
    stdio: "inherit",
  });
  process.exit(testRes.status ?? 1);
}
