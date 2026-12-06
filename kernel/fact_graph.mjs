import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const requireFromAlchemy = createRequire(path.join(REPO, "alchemy-bench", "package.json"));
const ts = requireFromAlchemy("typescript");

const HOST_ONLY_NODE_MODULES = new Set([
  "node:child_process",
  "child_process",
  "node:fs",
  "fs",
  "node:fs/promises",
  "fs/promises",
  "node:os",
  "os",
  "node:worker_threads",
  "worker_threads",
  "node:cluster",
  "cluster",
]);

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".wrangler",
  ".cache",
  ".next",
  ".svelte-kit",
  "coverage",
]);

const SQL_KEYWORDS = new Set([
  "select",
  "where",
  "set",
  "values",
  "into",
  "from",
  "join",
  "on",
  "as",
  "if",
  "not",
  "exists",
  "temp",
  "temporary",
  "sqlite_master",
  "sqlite_schema",
  "pragma_table_info",
]);

function normalizeRel(rel) {
  return String(rel || "")
    .replace(new RegExp("\\\\", "g"), "/")
    .replace(new RegExp("^\\.?/+"), "");
}

function stripJsonc(raw) {
  const s = String(raw || "");
  let out = "";
  let inStr = false;
  let esc = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1];
    if (inLine) {
      if (ch === "\n") {
        inLine = false;
        out += ch;
      }
      continue;
    }
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        i++;
      } else if (ch === "\n") {
        out += "\n";
      }
      continue;
    }
    if (inStr) {
      out += ch;
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLine = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlock = true;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(new RegExp(",(\\s*[}\\]])", "g"), "$1");
}

function walkRepoFiles(rootDir, maxFiles = 400) {
  const files = {};
  const absRoot = path.resolve(rootDir);
  function visit(dir) {
    if (Object.keys(files).length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (Object.keys(files).length >= maxFiles) return;
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        visit(path.join(dir, ent.name));
        continue;
      }
      const full = path.join(dir, ent.name);
      const rel = normalizeRel(path.relative(absRoot, full));
      const isCode = /\.(?:ts|tsx|mts|js|mjs|sql)$/i.test(ent.name);
      const isWrangler = /^wrangler\.jsonc?$/i.test(ent.name);
      if (!isCode && !isWrangler) continue;
      try {
        const stat = fs.statSync(full);
        if (stat.size > 256 * 1024) continue;
        files[rel] = fs.readFileSync(full, "utf8");
      } catch {}
    }
  }
  visit(absRoot);
  return files;
}

export function extractProjectFilesFromText(text) {
  const s = String(text || "");
  const files = {};
  const matches = [
    ...s.matchAll(/===\s*FILE:\s*([^\s=]+)\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*FILE:|$))/gi),
  ];
  for (const m of matches) {
    const filePath = normalizeRel(m[1].trim());
    let body = m[2].trim();
    const fenced = body.match(/```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)```/);
    if (fenced) body = fenced[1].trim();
    files[filePath] = body;
  }
  if (Object.keys(files).length > 0) return files;

  const jsonBlocks = [...s.matchAll(/```(?:jsonc?|wrangler)\s*\n([\s\S]*?)```/gi)].map((m) => m[1].trim());
  for (const jb of jsonBlocks) {
    if (/"(?:compatibility_date|main|durable_objects|kv_namespaces|d1_databases|r2_buckets|queues)"/.test(jb)) {
      files["wrangler.jsonc"] = jb;
      break;
    }
  }
  const sqlBlocks = [...s.matchAll(/```sql\s*\n([\s\S]*?)```/gi)].map((m) => m[1].trim());
  if (sqlBlocks.length > 0) {
    files["migrations/0001_init.sql"] = sqlBlocks.join("\n\n");
  }
  const codeBlocks = [...s.matchAll(/```(?:ts|typescript|js|javascript)\s*\n([\s\S]*?)```/gi)].map((m) => m[1].trim());
  if (codeBlocks.length > 0) {
    files["src/index.ts"] = codeBlocks.sort((a, b) => b.length - a.length)[0];
  } else if (s.trim() && Object.keys(files).length === 0) {
    files["src/index.ts"] = s.trim();
  }
  return files;
}

function lineOf(sf, pos) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function resolveRelativeImport(fromFile, spec, allFileSet) {
  if (!spec.startsWith(".")) return null;
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec));
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}/index.ts`,
    `${base}/index.js`,
    `${base}/index.mjs`,
  ];
  if (base.endsWith(".js") || base.endsWith(".mjs")) {
    const stem = base.replace(/\.(?:js|mjs)$/, "");
    candidates.push(`${stem}.ts`, `${stem}.mts`, `${stem}.tsx`);
  }
  for (const c of candidates) {
    const norm = normalizeRel(c);
    if (allFileSet.has(norm)) return norm;
  }
  return null;
}

function extractSqlTableRefs(sqlText) {
  const refs = [];
  const s = String(sqlText || "");
  const patterns = [
    { op: "SELECT", re: /\bFROM\s+[`"\[]?([a-zA-Z_][a-zA-Z0-9_]*)[`"\]]?/gi },
    { op: "SELECT", re: /\bJOIN\s+[`"\[]?([a-zA-Z_][a-zA-Z0-9_]*)[`"\]]?/gi },
    { op: "INSERT", re: /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+[`"\[]?([a-zA-Z_][a-zA-Z0-9_]*)[`"\]]?/gi },
    { op: "UPDATE", re: /\bUPDATE\s+(?:OR\s+\w+\s+)?[`"\[]?([a-zA-Z_][a-zA-Z0-9_]*)[`"\]]?\s+SET\b/gi },
    { op: "DELETE", re: /\bDELETE\s+FROM\s+[`"\[]?([a-zA-Z_][a-zA-Z0-9_]*)[`"\]]?/gi },
  ];
  for (const { op, re } of patterns) {
    let m;
    while ((m = re.exec(s)) !== null) {
      const table = m[1];
      if (!table || SQL_KEYWORDS.has(table.toLowerCase())) continue;
      refs.push({ op, table });
    }
  }
  return refs;
}

function extractCreateTables(sqlText) {
  const tables = [];
  const s = String(sqlText || "");
  const re = /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"\[]?([a-zA-Z_][a-zA-Z0-9_]*)[`"\]]?/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const table = m[1];
    if (table && !SQL_KEYWORDS.has(table.toLowerCase())) {
      const line = s.slice(0, m.index).split("\n").length;
      tables.push({ table, line });
    }
  }
  return tables;
}

function extractWranglerFacts(file, rawText, addFact) {
  let obj;
  try {
    obj = JSON.parse(stripJsonc(rawText));
  } catch (err) {
    addFact("wrangler_parse_error", file, String(err?.message || err), file, 1, {});
    return;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
  if (typeof obj.main === "string") {
    addFact("declares_main", file, normalizeRel(obj.main), file, 1, {});
  }
  for (const kv of obj.kv_namespaces || []) {
    if (kv?.binding) addFact("declares_binding", file, String(kv.binding), file, 1, { kind: "kv" });
  }
  for (const d1 of obj.d1_databases || []) {
    if (d1?.binding) addFact("declares_binding", file, String(d1.binding), file, 1, { kind: "d1" });
  }
  for (const r2 of obj.r2_buckets || []) {
    if (r2?.binding) addFact("declares_binding", file, String(r2.binding), file, 1, { kind: "r2" });
  }
  for (const d of obj.durable_objects?.bindings || []) {
    if (d?.name) {
      addFact("declares_binding", file, String(d.name), file, 1, {
        kind: "do",
        className: d.class_name ? String(d.class_name) : null,
      });
    }
  }
  for (const mig of obj.migrations || []) {
    for (const cls of mig?.new_sqlite_classes || []) {
      addFact("declares_do_migration", file, String(cls), file, 1, { tag: mig.tag || "", mode: "new_sqlite_classes" });
    }
    for (const cls of mig?.new_classes || []) {
      addFact("declares_do_migration", file, String(cls), file, 1, { tag: mig.tag || "", mode: "new_classes" });
    }
  }
  for (const qp of obj.queues?.producers || []) {
    if (qp?.binding) {
      addFact("declares_binding", file, String(qp.binding), file, 1, {
        kind: "queue_producer",
        queueName: qp.queue || null,
      });
    }
  }
  for (const qc of obj.queues?.consumers || []) {
    if (qc?.queue) {
      addFact("declares_queue_consumer", file, String(qc.queue), file, 1, {});
    }
  }
  for (const wf of obj.workflows || []) {
    if (wf?.binding) {
      addFact("declares_binding", file, String(wf.binding), file, 1, {
        kind: "workflow",
        className: wf.class_name || null,
      });
    }
  }
  if (obj.ai?.binding) {
    addFact("declares_binding", file, String(obj.ai.binding), file, 1, { kind: "ai" });
  }
  if (obj.browser?.binding) {
    addFact("declares_binding", file, String(obj.browser.binding), file, 1, { kind: "browser" });
  }
  if (obj.version_metadata?.binding) {
    addFact("declares_binding", file, String(obj.version_metadata.binding), file, 1, { kind: "version_metadata" });
  }
  for (const wl of obj.worker_loaders || []) {
    if (wl?.binding) addFact("declares_binding", file, String(wl.binding), file, 1, { kind: "worker_loader" });
  }
  for (const pl of obj.pipelines || []) {
    if (pl?.binding) addFact("declares_binding", file, String(pl.binding), file, 1, { kind: "pipeline" });
  }
  for (const svc of obj.services || []) {
    if (svc?.binding) addFact("declares_binding", file, String(svc.binding), file, 1, { kind: "service" });
  }
  for (const vec of obj.vectorize || []) {
    if (vec?.binding) addFact("declares_binding", file, String(vec.binding), file, 1, { kind: "vectorize" });
  }
  for (const hd of obj.hyperdrive || []) {
    if (hd?.binding) addFact("declares_binding", file, String(hd.binding), file, 1, { kind: "hyperdrive" });
  }
  for (const ae of obj.analytics_engine_datasets || []) {
    if (ae?.binding) addFact("declares_binding", file, String(ae.binding), file, 1, { kind: "analytics" });
  }
  if (obj.assets?.binding) {
    addFact("declares_binding", file, String(obj.assets.binding), file, 1, { kind: "assets" });
  }
  if (obj.vars && typeof obj.vars === "object") {
    for (const k of Object.keys(obj.vars)) {
      addFact("declares_binding", file, k, file, 1, { kind: "var" });
    }
  }
}

function hasExportModifier(node) {
  return Boolean(node.modifiers && node.modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function extractTsFacts(file, body, allFileSet, addFact) {
  const scriptKind = file.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : file.endsWith(".js") || file.endsWith(".mjs")
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, String(body || ""), ts.ScriptTarget.ES2022, true, scriptKind);

  function getStaticText(expr) {
    if (!expr) return "";
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
    if (ts.isTemplateExpression(expr)) {
      return [expr.head.text, ...expr.templateSpans.map((sp) => ` ? ${sp.literal.text}`)].join("");
    }
    return "";
  }

  function visit(node, scopeName) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const resolvedFile = resolveRelativeImport(file, spec, allFileSet);
      const names = [];
      if (node.importClause?.name) names.push(node.importClause.name.text);
      if (node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
        for (const el of node.importClause.namedBindings.elements) names.push(el.name.text);
      }
      addFact("imports_module", file, spec, file, lineOf(sf, node.getStart(sf)), {
        resolvedFile,
        names,
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const resolvedFile = resolveRelativeImport(file, spec, allFileSet);
      addFact("imports_module", file, spec, file, lineOf(sf, node.getStart(sf)), {
        resolvedFile,
        reexport: true,
      });
    } else if (ts.isClassDeclaration(node) && node.name) {
      const name = node.name.text;
      const line = lineOf(sf, node.getStart(sf));
      addFact("defines_symbol", file, name, file, line, { kind: "class", exported: hasExportModifier(node) });
      for (const hc of node.heritageClauses || []) {
        if (hc.token === ts.SyntaxKind.ExtendsKeyword) {
          for (const t of hc.types) {
            addFact("extends_class", name, t.expression.getText(sf), file, line, {});
          }
        }
      }
      ts.forEachChild(node, (ch) => visit(ch, name));
      return;
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      const line = lineOf(sf, node.getStart(sf));
      addFact("defines_symbol", file, name, file, line, { kind: "function", exported: hasExportModifier(node) });
      ts.forEachChild(node, (ch) => visit(ch, name));
      return;
    } else if (ts.isInterfaceDeclaration(node) && node.name) {
      const name = node.name.text;
      const line = lineOf(sf, node.getStart(sf));
      addFact("defines_symbol", file, name, file, line, { kind: "interface", exported: hasExportModifier(node) });
      if (name === "Env") {
        for (const mem of node.members) {
          if (ts.isPropertySignature(mem) && mem.name) {
            const fieldName = mem.name.getText(sf).replace(/^["']|["']$/g, "");
            const typeText = mem.type ? mem.type.getText(sf) : "unknown";
            addFact("declares_env_field", file, fieldName, file, lineOf(sf, mem.getStart(sf)), { typeText });
          }
        }
      }
    } else if (ts.isTypeAliasDeclaration(node) && node.name) {
      const name = node.name.text;
      const line = lineOf(sf, node.getStart(sf));
      addFact("defines_symbol", file, name, file, line, { kind: "type", exported: hasExportModifier(node) });
      if (name === "Env" && ts.isTypeLiteralNode(node.type)) {
        for (const mem of node.type.members) {
          if (ts.isPropertySignature(mem) && mem.name) {
            const fieldName = mem.name.getText(sf).replace(/^["']|["']$/g, "");
            const typeText = mem.type ? mem.type.getText(sf) : "unknown";
            addFact("declares_env_field", file, fieldName, file, lineOf(sf, mem.getStart(sf)), { typeText });
          }
        }
      }
    } else if (ts.isExportAssignment(node)) {
      let expr = node.expression;
      while (ts.isSatisfiesExpression(expr) || ts.isAsExpression(expr) || ts.isParenthesizedExpression(expr)) {
        expr = expr.expression;
      }
      if (ts.isObjectLiteralExpression(expr)) {
        for (const prop of expr.properties) {
          const propName = prop.name ? prop.name.getText(sf).replace(/^["']|["']$/g, "") : "";
          if (["fetch", "queue", "scheduled", "tail", "email"].includes(propName)) {
            addFact("exports_handler", file, propName, file, lineOf(sf, prop.getStart(sf)), {});
          }
        }
      }
    } else if (ts.isMethodDeclaration(node) && node.name) {
      const mName = node.name.getText(sf);
      if (["fetch", "alarm", "queue", "scheduled", "webSocketMessage"].includes(mName) && scopeName !== "<module>") {
        addFact("defines_symbol", file, `${scopeName}.${mName}`, file, lineOf(sf, node.getStart(sf)), {
          kind: "method",
          exported: false,
        });
      }
      ts.forEachChild(node, (ch) => visit(ch, `${scopeName}.${mName}`));
      return;
    } else if (ts.isPropertyAccessExpression(node)) {
      const targetText = node.expression.getText(sf);
      const isProcessEnv = targetText === "process.env" || targetText.endsWith(".process.env");
      if (!isProcessEnv && (targetText === "env" || targetText === "this.env" || targetText.endsWith(".env"))) {
        const key = node.name.text;
        const parent = node.parent;
        const accessedAsBinding = Boolean(
          parent && ts.isPropertyAccessExpression(parent) && parent.expression === node,
        );
        addFact("reads_env", file, key, file, lineOf(sf, node.getStart(sf)), {
          inSymbol: scopeName,
          accessedAsBinding,
        });
      }
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (/\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\b/i.test(node.text)) {
        const baseLine = lineOf(sf, node.getStart(sf));
        for (const created of extractCreateTables(node.text)) {
          addFact("defines_table", file, created.table, file, baseLine + created.line - 1, { inline: true });
        }
      }
    } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      const initText = node.initializer.getText(sf);
      if (initText === "env" || initText === "this.env") {
        for (const el of node.name.elements) {
          const prop = el.propertyName ? el.propertyName.getText(sf) : el.name.getText(sf);
          addFact("reads_env", file, prop, file, lineOf(sf, el.getStart(sf)), { inSymbol: scopeName });
        }
      }
    } else if (ts.isCallExpression(node)) {
      const calleeText = node.expression.getText(sf);
      const line = lineOf(sf, node.getStart(sf));
      if (calleeText === "eval" || calleeText === "globalThis.eval") {
        addFact("calls_symbol", file, "eval", file, line, { inSymbol: scopeName });
      } else if (calleeText.endsWith(".prepare") || calleeText.endsWith(".exec")) {
        const sqlArg = getStaticText(node.arguments[0]);
        if (sqlArg) {
          for (const created of extractCreateTables(sqlArg)) {
            addFact("defines_table", file, created.table, file, line, { inline: true });
          }
          for (const ref of extractSqlTableRefs(sqlArg)) {
            addFact("queries_table", file, ref.table, file, line, { operation: ref.op, inSymbol: scopeName });
          }
        }
      }
      if (calleeText === "require" && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
        const spec = node.arguments[0].text;
        addFact("imports_module", file, spec, file, line, {
          resolvedFile: resolveRelativeImport(file, spec, allFileSet),
          commonjs: true,
        });
      }
    } else if (ts.isNewExpression(node)) {
      const calleeText = node.expression.getText(sf);
      if (calleeText === "Function" || calleeText === "globalThis.Function") {
        addFact("calls_symbol", file, "new Function", file, lineOf(sf, node.getStart(sf)), { inSymbol: scopeName });
      }
    }

    ts.forEachChild(node, (ch) => visit(ch, scopeName));
  }

  visit(sf, "<module>");
}

export function buildFactGraph(input = {}) {
  const t0 = performance.now();
  let filesMap = {};
  if (input.rootDir) {
    filesMap = walkRepoFiles(input.rootDir, Number(input.maxFiles || 400));
  } else if (Array.isArray(input.files)) {
    for (const f of input.files) {
      filesMap[normalizeRel(f.path)] = String(f.content || "");
    }
  } else if (input.files && typeof input.files === "object") {
    for (const [k, v] of Object.entries(input.files)) {
      filesMap[normalizeRel(k)] = String(v || "");
    }
  } else if (typeof input.text === "string") {
    filesMap = extractProjectFilesFromText(input.text);
  }

  const fileNames = Object.keys(filesMap).sort();
  const allFileSet = new Set(fileNames);
  const facts = [];
  const nodes = new Map();

  function addNode(id, kind, meta = {}) {
    if (!nodes.has(id)) nodes.set(id, { id, kind, ...meta });
  }

  function addFact(kind, subject, object, file, line, meta = {}) {
    facts.push({ kind, subject, object, file, line, meta });
  }

  for (const file of fileNames) {
    const body = filesMap[file];
    if (/^wrangler\.jsonc?$/i.test(path.posix.basename(file))) {
      addNode(`file:${file}`, "wrangler", { path: file });
      extractWranglerFacts(file, body, addFact);
    } else if (/\.sql$/i.test(file)) {
      addNode(`file:${file}`, "sql", { path: file });
      for (const created of extractCreateTables(body)) {
        addNode(`table:${created.table.toLowerCase()}`, "table", { name: created.table });
        addFact("defines_table", file, created.table, file, created.line, { inline: false });
      }
    } else if (/\.(?:ts|tsx|mts|js|mjs)$/i.test(file)) {
      addNode(`file:${file}`, "module", { path: file });
      extractTsFacts(file, body, allFileSet, addFact);
    }
  }

  for (const f of facts) {
    if (f.kind === "declares_binding") {
      addNode(`binding:${f.object}`, "binding", { name: f.object, bindingKind: f.meta.kind });
    } else if (f.kind === "defines_symbol") {
      addNode(`sym:${f.file}:${f.object}`, "symbol", { name: f.object, symbolKind: f.meta.kind });
    } else if (f.kind === "defines_table") {
      addNode(`table:${f.object.toLowerCase()}`, "table", { name: f.object });
    }
  }

  const canonical = JSON.stringify(
    facts.map((f) => [f.kind, f.subject, f.object, f.file, f.line]),
  );
  const graphHash = crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 16);

  return {
    version: "1.0",
    graphHash,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    files: fileNames,
    nodes: [...nodes.values()],
    facts,
    summary: {
      files: fileNames.length,
      nodes: nodes.size,
      facts: facts.length,
      bindings: facts.filter((f) => f.kind === "declares_binding").length,
      tables: new Set(facts.filter((f) => f.kind === "defines_table").map((f) => f.object.toLowerCase())).size,
      imports: facts.filter((f) => f.kind === "imports_module").length,
    },
  };
}

function buildImportAdjacency(graph) {
  const adj = new Map();
  for (const f of graph.facts) {
    if (f.kind !== "imports_module") continue;
    const to = f.meta?.resolvedFile;
    if (!to) continue;
    if (!adj.has(f.subject)) adj.set(f.subject, []);
    adj.get(f.subject).push({ to, line: f.line, spec: f.object });
  }
  return adj;
}

function findReachablePath(adj, startFile, matchTarget) {
  const queue = [[startFile]];
  const visited = new Set([startFile]);
  while (queue.length > 0) {
    const curPath = queue.shift();
    const tail = curPath[curPath.length - 1];
    for (const edge of adj.get(tail) || []) {
      if (matchTarget(edge.to)) return [...curPath, edge.to];
      if (!visited.has(edge.to)) {
        visited.add(edge.to);
        queue.push([...curPath, edge.to]);
      }
    }
  }
  return null;
}

function findImportCycles(adj) {
  const cycles = [];
  const state = new Map();
  const stack = [];
  const seenKey = new Set();

  function dfs(u) {
    state.set(u, 1);
    stack.push(u);
    for (const edge of adj.get(u) || []) {
      const v = edge.to;
      const st = state.get(v) || 0;
      if (st === 1) {
        const idx = stack.indexOf(v);
        const cyc = [...stack.slice(idx), v];
        const key = cyc.slice(0, -1).sort().join("|");
        if (!seenKey.has(key)) {
          seenKey.add(key);
          cycles.push(cyc);
        }
      } else if (st === 0) {
        dfs(v);
      }
    }
    stack.pop();
    state.set(u, 2);
  }

  for (const node of [...adj.keys()].sort()) {
    if ((state.get(node) || 0) === 0) dfs(node);
  }
  return cycles;
}

export function verifyFactGraph(graph, options = {}) {
  const violations = [];
  const addViolation = (rule, file, line, message, severity = "error") => {
    violations.push({ rule, severity, file, line: Number(line || 1), message });
  };

  const hasWrangler = graph.files.some((f) => /^wrangler\.jsonc?$/i.test(path.posix.basename(f)));
  const declaredBindings = new Map();
  const doBindings = [];
  const doMigrations = new Set();
  const queueConsumers = [];
  const exportedClasses = new Set();
  const exportedHandlers = new Set();
  const envFields = new Map();
  const definedTables = new Set();
  const hasSqlMigrations = graph.files.some((f) => /\.sql$/i.test(f));

  for (const f of graph.facts) {
    if (f.kind === "wrangler_parse_error") {
      addViolation("wrangler_invalid_jsonc", f.file, f.line, `Invalid wrangler.jsonc: ${f.object}`);
    } else if (f.kind === "declares_binding") {
      declaredBindings.set(f.object, f);
      if (f.meta?.kind === "do" && f.meta?.className) {
        doBindings.push({ binding: f.object, className: f.meta.className, file: f.file });
      }
    } else if (f.kind === "declares_do_migration") {
      doMigrations.add(f.object);
    } else if (f.kind === "declares_queue_consumer") {
      queueConsumers.push(f);
    } else if (f.kind === "defines_symbol" && f.meta?.kind === "class" && f.meta?.exported) {
      exportedClasses.add(f.object);
    } else if (f.kind === "exports_handler") {
      exportedHandlers.add(f.object);
    } else if (f.kind === "declares_env_field") {
      envFields.set(f.object, f);
    } else if (f.kind === "defines_table") {
      definedTables.add(f.object.toLowerCase());
    }
  }

  const nonWorkerPathRe = /(?:^|\/)(?:scripts|test|tests|bench|benchmarks|tools|examples)\/|(?:^|\/)(?:vite|vitest|tailwind|postcss|eslint|playwright)\.config\./i;
  const allowedSecrets = new Set(options.allowedUnboundEnvKeys || []);
  const secretKeyRe = /(?:_KEY|_SECRET|_TOKEN|_PASSWORD|_API_KEY|_URL|_ENDPOINT|_EMAILS?|_ORIGIN|_SCOPE|_ISS|_AUD|_ID|_VERSION|_SQL)$/i;
  const seenMissingBindings = new Set();
  if (hasWrangler) {
    for (const f of graph.facts) {
      if (f.kind === "reads_env") {
        if (nonWorkerPathRe.test(f.file)) continue;
        const key = f.object;
        if (declaredBindings.has(key) || allowedSecrets.has(key)) continue;
        if (!f.meta?.accessedAsBinding && secretKeyRe.test(key)) continue;
        if (seenMissingBindings.has(`${f.file}:${key}`)) continue;
        seenMissingBindings.add(`${f.file}:${key}`);
        addViolation(
          "binding_missing_in_wrangler",
          f.file,
          f.line,
          `Code reads env.${key}, but "${key}" is not declared in wrangler.jsonc.`,
        );
      }
    }

    for (const [bName, bFact] of declaredBindings.entries()) {
      if (envFields.size > 0 && !envFields.has(bName)) {
        addViolation(
          "env_type_missing_for_binding",
          bFact.file,
          1,
          `wrangler.jsonc declares binding "${bName}", but interface Env does not declare "${bName}".`,
        );
      }
    }

    for (const dob of doBindings) {
      if (!exportedClasses.has(dob.className)) {
        addViolation(
          "do_class_not_exported",
          dob.file,
          1,
          `wrangler.jsonc binds Durable Object class "${dob.className}" (${dob.binding}), but no exported class ${dob.className} was found.`,
        );
      }
      if (!doMigrations.has(dob.className)) {
        addViolation(
          "do_missing_migration",
          dob.file,
          1,
          `wrangler.jsonc binds Durable Object class "${dob.className}", but migrations does not list "${dob.className}" in new_sqlite_classes or new_classes.`,
        );
      }
    }

    if (queueConsumers.length > 0 && !exportedHandlers.has("queue")) {
      addViolation(
        "queue_consumer_missing_handler",
        queueConsumers[0].file,
        1,
        `wrangler.jsonc declares queue consumer "${queueConsumers[0].object}", but no Worker exports a queue(batch, env) handler.`,
      );
    }
  }

  if (hasSqlMigrations || definedTables.size > 0) {
    const seenTables = new Set();
    for (const f of graph.facts) {
      if (f.kind !== "queries_table") continue;
      const lower = f.object.toLowerCase();
      if (definedTables.has(lower) || seenTables.has(`${f.file}:${lower}`)) continue;
      seenTables.add(`${f.file}:${lower}`);
      addViolation(
        "sql_table_missing_in_migrations",
        f.file,
        f.line,
        `SQL ${f.meta?.operation || "query"} references table "${f.object}", which has no CREATE TABLE in migrations or SQL init.`,
      );
    }
  }

  for (const f of graph.facts) {
    if (nonWorkerPathRe.test(f.file)) continue;
    if (f.kind === "calls_symbol" && (f.object === "eval" || f.object === "new Function")) {
      addViolation(
        "no_eval_in_worker",
        f.file,
        f.line,
        `Forbidden dynamic code execution "${f.object}" inside Worker source.`,
      );
    } else if (f.kind === "imports_module" && HOST_ONLY_NODE_MODULES.has(f.object)) {
      addViolation(
        "no_host_node_builtin",
        f.file,
        f.line,
        `Host-only Node builtin "${f.object}" is not available in Cloudflare Workers runtime.`,
      );
    }
  }

  const adj = buildImportAdjacency(graph);
  if (options.checkCycles !== false) {
    for (const cyc of findImportCycles(adj)) {
      addViolation(
        "import_cycle",
        cyc[0],
        1,
        `Circular module import cycle detected: ${cyc.join(" -> ")}.`,
      );
    }
  }

  for (const rule of options.forbidReachable || []) {
    const fromPrefix = normalizeRel(rule.fromPrefix || "");
    const toPrefix = normalizeRel(rule.toPrefix || "");
    const ruleName = rule.rule || "layer_boundary_violation";
    for (const file of graph.files) {
      if (!file.startsWith(fromPrefix)) continue;
      const chain = findReachablePath(adj, file, (target) => target.startsWith(toPrefix));
      if (chain) {
        addViolation(
          ruleName,
          file,
          1,
          rule.message || `Layer boundary violation (${fromPrefix} must not reach ${toPrefix}): ${chain.join(" -> ")}.`,
        );
      }
    }
  }

  for (const cp of options.envChokepoints || []) {
    const allowed = (cp.allowedPrefixes || []).map(normalizeRel);
    const ruleName = cp.rule || "env_chokepoint_violation";
    for (const f of graph.facts) {
      if (f.kind !== "reads_env" || f.object !== cp.envKey) continue;
      if (allowed.some((p) => f.file.startsWith(p))) continue;
      addViolation(
        ruleName,
        f.file,
        f.line,
        cp.message || `Only ${allowed.join(", ")} may read env.${cp.envKey} (found in ${f.file}:${f.line}).`,
      );
    }
  }

  const issues = violations.map(
    (v) => `FactGraph [${v.rule}] at ${v.file}:${v.line}: ${v.message}`,
  );

  return {
    ok: violations.length === 0,
    passed: violations.length === 0,
    graphHash: graph.graphHash,
    violations,
    issues,
    summary: graph.summary,
  };
}

export function formatFactGraphContext(graph, maxChars = 2400) {
  const bindings = graph.facts
    .filter((f) => f.kind === "declares_binding")
    .map((f) => `${f.object}:${f.meta.kind}${f.meta.className ? `(${f.meta.className})` : ""}`);
  const queueConsumers = graph.facts
    .filter((f) => f.kind === "declares_queue_consumer")
    .map((f) => f.object);
  const migrations = graph.facts
    .filter((f) => f.kind === "declares_do_migration")
    .map((f) => `${f.object}[${f.meta.mode}]`);
  const tables = [
    ...new Set(graph.facts.filter((f) => f.kind === "defines_table").map((f) => f.object)),
  ].sort();
  const classes = graph.facts
    .filter((f) => f.kind === "defines_symbol" && f.meta?.kind === "class" && f.meta?.exported)
    .map((f) => `${f.object}@${f.file}`);
  const handlers = graph.facts
    .filter((f) => f.kind === "exports_handler")
    .map((f) => `${f.object}@${f.file}`);
  const imports = graph.facts
    .filter((f) => f.kind === "imports_module" && f.meta?.resolvedFile)
    .map((f) => `${f.subject}->${f.meta.resolvedFile}`);

  const lines = [
    `PROJECT FACT GRAPH (hash=${graph.graphHash}, files=${graph.summary.files}, facts=${graph.summary.facts}):`,
    `- workspace files: ${graph.files.slice(0, 20).join(", ")}`,
    bindings.length ? `- wrangler bindings: ${bindings.join(", ")}` : "- wrangler bindings: none",
    queueConsumers.length
      ? `- queue consumers: ${queueConsumers.join(", ")} (Worker must export async queue(batch, env) and producers use env.<BINDING>.send(...))`
      : null,
    migrations.length ? `- DO migrations: ${migrations.join(", ")}` : null,
    tables.length ? `- SQL tables: ${tables.join(", ")}` : null,
    classes.length ? `- exported classes: ${classes.join(", ")}` : null,
    handlers.length ? `- exported handlers: ${handlers.join(", ")}` : null,
    imports.length ? `- internal edges: ${imports.slice(0, 16).join(", ")}` : null,
  ].filter(Boolean);

  return lines.join("\n").slice(0, maxChars);
}

export function exportFactGraphDatalog(graph) {
  const esc = (v) => JSON.stringify(String(v ?? ""));
  const lines = [];
  for (const f of graph.facts) {
    if (f.kind === "imports_module") {
      lines.push(`imports(${esc(f.subject)}, ${esc(f.meta?.resolvedFile || f.object)}, ${f.line}).`);
    } else if (f.kind === "declares_binding") {
      lines.push(`declares_binding(${esc(f.object)}, ${esc(f.meta?.kind || "unknown")}, ${esc(f.meta?.className || "")}).`);
    } else if (f.kind === "reads_env") {
      lines.push(`reads_env(${esc(f.file)}, ${esc(f.object)}, ${f.line}).`);
    } else if (f.kind === "defines_table") {
      lines.push(`defines_table(${esc(f.file)}, ${esc(f.object.toLowerCase())}, ${f.line}).`);
    } else if (f.kind === "queries_table") {
      lines.push(`queries_table(${esc(f.file)}, ${esc(f.object.toLowerCase())}, ${esc(f.meta?.operation || "SELECT")}, ${f.line}).`);
    } else if (f.kind === "calls_symbol") {
      lines.push(`calls(${esc(f.file)}, ${esc(f.object)}, ${f.line}).`);
    } else if (f.kind === "extends_class") {
      lines.push(`extends_class(${esc(f.subject)}, ${esc(f.object)}, ${esc(f.file)}, ${f.line}).`);
    }
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}
