export function stripJsoncComments(raw) {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

export function extractFirstJsonStrict(text) {
  const s = String(text || "").trim();
  const fenced = [...s.matchAll(/```(?:jsonc?|)\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  for (const cand of [...fenced, s]) {
    const cleaned = stripJsoncComments(cand).trim();
    if (!cleaned) continue;
    try {
      return JSON.parse(cleaned);
    } catch {}
    if (cleaned.startsWith("[")) return null;
    const a = cleaned.indexOf("{");
    const b = cleaned.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(cleaned.slice(a, b + 1));
      } catch {}
    }
  }
  return null;
}

export function sanitizeWorkersSource(rawText, ambientTypes) {
  let out = String(rawText || "");
  let changed = false;

  const hasFileMarkers = /^[ \t]*===\s*(?:FILE:\s*)?(?:(?:src|test|migrations)\/[^\s=]+|wrangler\.jsonc)\s*===[ \t]*$/m.test(out);
  out = out.replace(
    /^[ \t]*===\s*(?:FILE:\s*)?((?:src|test|migrations)\/[^\s=]+|wrangler\.jsonc)\s*===[ \t]*$/gm,
    (full, filePath) => {
      const want = `=== FILE: ${filePath} ===`;
      if (full.trim() !== want) changed = true;
      return want;
    },
  );
  if (hasFileMarkers) {
    out = out.replace(/^[ \t]*===\s*END(?:\s+FILE)?\s*===[ \t]*\n?/gim, () => {
      changed = true;
      return "";
    });
  }

  out = out.replace(
    /^[ \t]*import(?:\s+type)?\s*\{[^}]+\}\s*from\s*["']@cloudflare\/workers-types["']\s*;?[ \t]*\n?/gm,
    () => {
      changed = true;
      return "";
    },
  );

  out = out.replace(
    /^[ \t]*import(?:\s+type)?\s*\{([^}]+)\}\s*from\s*["']cloudflare:workers["']\s*;?[ \t]*\n?/gm,
    (full, specList) => {
      const specs = specList
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const kept = specs.filter((spec) => {
        const clean = spec.replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
        return !ambientTypes.has(clean);
      });
      if (kept.length === specs.length) return full;
      changed = true;
      if (kept.length === 0) return "";
      return `import { ${kept.join(", ")} } from "cloudflare:workers";\n`;
    },
  );

  const needsDO =
    /\bextends\s+DurableObject\b/.test(out) &&
    !/import\s*\{[^}]*\bDurableObject\b[^}]*\}\s*from\s*["']cloudflare:workers["']/.test(out);
  if (needsDO) {
    changed = true;
    if (/===\s*FILE:\s*src\/index\.ts\s*===\s*\n/.test(out)) {
      out = out.replace(
        /(===\s*FILE:\s*src\/index\.ts\s*===\s*\n(?:```[a-zA-Z0-9_-]*\s*\n)?)/,
        `$1import { DurableObject } from "cloudflare:workers";\n`,
      );
    } else if (/```(?:ts|typescript)\s*\n/.test(out)) {
      out = out.replace(/(```(?:ts|typescript)\s*\n)/, `$1import { DurableObject } from "cloudflare:workers";\n`);
    } else {
      out = `import { DurableObject } from "cloudflare:workers";\n` + out;
    }
  }

  if (/@alchemy\.run\/domain/.test(out)) {
    const fixedDomain = out
      .replace(/\b(cmd|command|e|ev|event)\.(?:input|payload)\.([a-zA-Z_$][a-zA-Z0-9_$]*)/g, "$1.$2")
      .replace(
        /\bnew\s+(OpenAccount|Deposit|Withdraw|InitQuota|ConsumeQuota)\s*\(\s*\{\s*target\s*:[^,]+,\s*input\s*:\s*(\{[^}]*\})\s*\}\s*\)/g,
        "new $1($2)",
      )
      .replace(
        /\bnew\s+(CloseAccount)\s*\(\s*\{\s*target\s*:[^}]+\}\s*\)/g,
        "new $1()",
      )
      .replace(
        /(\b_tag\s*:\s*)(["'](?:Unopened|Open|Closed|Unset|Active|Paused|Exhausted|Unscheduled|Empty|Stocked|None|Pending|Confirmed)["'])(?!\s+as\s+const)/g,
        "$1$2 as const",
      );
    if (fixedDomain !== out) {
      out = fixedDomain;
      changed = true;
    }
  }

  return { text: out, sanitized: changed };
}

export function extractProjectFiles(text) {
  const s = String(text || "");
  const files = {};
  const matches = [
    ...s.matchAll(/===\s*FILE:\s*([^\s=]+)\s*===\s*\n([\s\S]*?)(?=(?:\n===\s*FILE:|$))/gi),
  ];
  for (const m of matches) {
    const filePath = m[1]
      .trim()
      .replace(new RegExp("\\\\", "g"), "/")
      .replace(new RegExp("^\\.?/+"), "");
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

export function attachLessonsTail(messages, matchedLessons) {
  if (!Array.isArray(messages) || !matchedLessons || matchedLessons.length === 0) {
    return messages;
  }
  const block = [
    "[Sundog Verified Lessons]",
    ...matchedLessons.map((l) => `- ${l.title}: ${l.rule}`),
    "Apply any matching rule above strictly.",
  ].join("\n");

  const out = messages.map((m) => ({ ...m }));
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].role === "user") {
      const content = typeof out[i].content === "string" ? out[i].content : JSON.stringify(out[i].content);
      if (!content.includes("[Sundog Verified Lessons]")) {
        out[i] = { ...out[i], content: `${block}\n\n${content}` };
      }
      return out;
    }
  }
  out.push({ role: "user", content: block });
  return out;
}
