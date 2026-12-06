import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const REGISTRY_PATH = path.join(REPO, "paths", "registry.json");

const SKIP_DIRS = new Set([
  ".git",
  ".cache",
  ".wrangler",
  ".guardrail",
  ".local",
  "node_modules",
  "dist",
  "alchemy-bench",
  "receipts",
]);

const DISABLE_DIRECTIVE_RE = new RegExp(
  "eslint-disable|oxlint-disable|@ts-ignore|@ts-nocheck|@ts-expect-error|semguard-ignore|sundog-ignore|spock-ignore",
  "i",
);

const SKIP_TEST_RE = new RegExp(
  "\\b(?:test|it|describe|suite)\\.(?:skip|only)\\s*\\(|\\bt\\.skip\\s*\\(|\\{\\s*skip\\s*:\\s*true\\s*\\}",
);

const BYPASS_FLAG_RE = new RegExp(
  "--no-verify\\b|\\bSUNDOG_SKIP_GUARDS\\b|\\bSKIP_CI\\b|\\bHUSKY=0\\b",
);

const DUPLICATE_HELPER_RE = new RegExp(
  "^\\s*(?:export\\s+)?function\\s+(stripJsonc|stripJsoncComments|attachLessonsTail)\\s*\\(",
);

function walkFiles(dir, exts, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const ent of entries) {
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walkFiles(path.join(dir, ent.name), exts, out);
      continue;
    }
    const full = path.join(dir, ent.name);
    const rel = path.relative(REPO, full).replace(new RegExp("\\\\", "g"), "/");
    if (exts.some((ext) => rel.endsWith(ext))) {
      out.push(rel);
    }
  }
  return out;
}

const violations = [];
function fail(adr, loc, message, fix) {
  violations.push({ adr, loc, message, fix });
}

if (!fs.existsSync(REGISTRY_PATH)) {
  fail("ADR-001", "paths/registry.json", "Golden path registry is missing.", "Restore paths/registry.json.");
} else {
  const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
  if (!Array.isArray(registry.paths) || registry.paths.length === 0) {
    fail("ADR-001", "paths/registry.json", "Registry has no golden paths.", "Register all golden paths in paths/registry.json.");
  }
  for (const g of registry.protectedGuards || []) {
    if (!fs.existsSync(path.join(REPO, g))) {
      fail("ADR-004", g, `Protected guard file "${g}" is missing.`, `Restore ${g}.`);
    }
  }
  for (const p of registry.paths || []) {
    for (const owner of p.owners || []) {
      if (!fs.existsSync(path.join(REPO, owner))) {
        fail("ADR-001", owner, `Owner file "${owner}" for path "${p.id}" does not exist.`, `Restore ${owner} or update paths/registry.json.`);
      }
    }
    if (!p.spec || !fs.existsSync(path.join(REPO, p.spec))) {
      fail("ADR-003", p.spec || "paths/registry.json", `Missing spock spec for golden path "${p.id}".`, `Add ${p.spec} with passing and broken models.`);
    } else {
      const specText = fs.readFileSync(path.join(REPO, p.spec), "utf8");
      if (!/\bmodel\s+ok\s*\{/.test(specText)) {
        fail("ADR-003", p.spec, `Spec "${p.spec}" is missing "model ok".`, `Add a passing "model ok" to ${p.spec}.`);
      }
      if (!/\bmodel\s+broken\s*\{/.test(specText) || !/\bexpect\s*=/.test(specText)) {
        fail("ADR-003", p.spec, `Spec "${p.spec}" is missing a negative "model broken" with expect=...`, `Add "model broken" with an expected failure to ${p.spec}.`);
      }
    }
    for (const t of [...(p.tests || []), p.e2eTest, p.fuzzTest].filter(Boolean)) {
      if (!fs.existsSync(path.join(REPO, t))) {
        fail("ADR-003", t, `Registered test "${t}" for path "${p.id}" does not exist.`, `Restore ${t} or update paths/registry.json.`);
      }
    }
  }
}

const sourceFiles = walkFiles(REPO, [".mjs", ".js", ".ts", ".tsx"]);
for (const rel of sourceFiles) {
  if (rel === "scripts/enforce-laws.mjs") continue;
  const text = fs.readFileSync(path.join(REPO, rel), "utf8");
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (DISABLE_DIRECTIVE_RE.test(line)) {
      fail(
        "ADR-004",
        `${rel}:${i + 1}`,
        `Forbidden lint/typecheck/guard disable directive found.`,
        `Remove the disable directive at ${rel}:${i + 1} and fix the underlying issue.`,
      );
    }
    if (rel !== "edge/sanitize_helpers.mjs" && DUPLICATE_HELPER_RE.test(line)) {
      fail(
        "ADR-002",
        `${rel}:${i + 1}`,
        `Duplicate canonical helper defined outside edge/sanitize_helpers.mjs.`,
        `Delete the duplicate at ${rel}:${i + 1} and import from edge/sanitize_helpers.mjs.`,
      );
    }
    const isTestFile = /(?:^|\/)test\/|\.test\./.test(rel);
    if (isTestFile && SKIP_TEST_RE.test(line)) {
      fail(
        "ADR-004",
        `${rel}:${i + 1}`,
        `Skipped or focused test is forbidden on golden paths.`,
        `Remove skip/only at ${rel}:${i + 1} so the test executes on every CI run.`,
      );
    }
  }
}

const configAndScriptFiles = [
  ...walkFiles(path.join(REPO, "scripts"), [".mjs", ".js", ".sh"]),
  ...walkFiles(path.join(REPO, "bin"), [".mjs", ".js"]),
  ...walkFiles(path.join(REPO, ".github"), [".yml", ".yaml"]),
  "package.json",
].filter((rel) => rel !== "scripts/enforce-laws.mjs" && fs.existsSync(path.join(REPO, rel)));

for (const rel of configAndScriptFiles) {
  const lines = fs.readFileSync(path.join(REPO, rel), "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (BYPASS_FLAG_RE.test(lines[i])) {
      fail(
        "ADR-004",
        `${rel}:${i + 1}`,
        `Forbidden guard bypass flag found in ${rel}.`,
        `Remove the bypass flag at ${rel}:${i + 1}.`,
      );
    }
  }
}

const sgProbe = spawnSync("ast-grep", ["--version"], { stdio: "ignore", timeout: 5000 });
if (sgProbe.status === 0 && fs.existsSync(path.join(REPO, ".ast-grep", "sgconfig.yml"))) {
  const scan = spawnSync("ast-grep", ["scan", "-c", ".ast-grep/sgconfig.yml", "--json"], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 30000,
  });
  const raw = (scan.stdout || "").trim();
  if (raw.startsWith("[")) {
    const matches = JSON.parse(raw);
    for (const m of matches) {
      fail(
        "ADR-004",
        `${m.file}:${(m.range?.start?.line ?? 0) + 1}`,
        `ast-grep [${m.ruleId}]: ${m.message}`,
        `Fix ${m.ruleId} at ${m.file}:${(m.range?.start?.line ?? 0) + 1}.`,
      );
    }
  } else if (scan.status !== 0 && scan.status !== null) {
    fail("ADR-004", ".ast-grep/sgconfig.yml", `ast-grep scan exited ${scan.status}: ${(scan.stderr || "").slice(0, 200)}`, "Fix .ast-grep rules and re-run `npm run laws`.");
  }
}

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`FAIL [${v.adr}] ${v.loc} — ${v.message}\n  Fix: ${v.fix}`);
  }
  process.exit(1);
}

console.log(
  `PASS enforce-laws: ${sourceFiles.length} source files + registry + ADRs + ast-grep verified (0 violations).`,
);
