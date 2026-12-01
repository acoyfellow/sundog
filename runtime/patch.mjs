import fs from "node:fs";
import path from "node:path";

export function extractFaultLine(errorText, filePath = "") {
  const txt = String(errorText || "");
  const base = filePath ? path.basename(filePath) : "";
  if (base) {
    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mNamed = txt.match(new RegExp(`${escaped}[(:](\\d+)`));
    if (mNamed) return Number(mNamed[1]);
  }
  const mParen = txt.match(/\.([cm]?[jt]sx?)\((\d+),\d+\):/);
  if (mParen) return Number(mParen[2]);
  const mColon = txt.match(/\.([cm]?[jt]sx?):(\d+):(\d+)/);
  if (mColon) return Number(mColon[2]);
  return null;
}

export function formatLineWindow(content, centerLine = null, radius = 18) {
  const lines = String(content || "").split("\n");
  if (!centerLine || lines.length <= radius * 2 + 10) {
    return lines.map((l, idx) => `${idx + 1}: ${l}`).join("\n");
  }
  const start = Math.max(1, centerLine - radius);
  const end = Math.min(lines.length, centerLine + radius);
  const out = [];
  if (start > 1) out.push(`... (${start - 1} lines above) ...`);
  for (let i = start; i <= end; i++) {
    out.push(`${i}: ${lines[i - 1]}`);
  }
  if (end < lines.length) out.push(`... (${lines.length - end} lines below) ...`);
  return out.join("\n");
}

export function buildSurgicalPatchPrompt({ filePath, content, taskPrompt, errorText, faultLine = null, radius = 24 }) {
  const line = faultLine || extractFaultLine(errorText, filePath);
  const lines = String(content || "").split("\n");
  let snippet = content;
  if (line && lines.length > radius * 2 + 10) {
    const start = Math.max(0, line - 1 - radius);
    const end = Math.min(lines.length, line - 1 + radius);
    snippet = lines.slice(start, end).join("\n");
  }
  return [
    `File: ${filePath}`,
    taskPrompt ? `Goal: ${taskPrompt}` : "",
    errorText ? `Verifier failure:\n${String(errorText).slice(0, 1400)}` : "",
    `Relevant file excerpt:\n\`\`\`\n${snippet}\n\`\`\``,
    "Reply with ONLY one or more exact SEARCH/REPLACE blocks (no prose, no line numbers, no full-file rewrite):",
    `<<<SEARCH ${filePath}`,
    "<exact verbatim lines copied from the excerpt above>",
    "===",
    "<replacement lines>",
    ">>>REPLACE",
    "Rules: Copy the SEARCH block verbatim (exact indentation and characters). Keep untouched code out of the block.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function parseSurgicalPatches(rawText) {
  const cleaned = String(rawText || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```[a-z0-9_-]*\r?\n/gi, "")
    .replace(/```/g, "")
    .trim();

  const patches = [];
  const headerRe = /(?:^|\n)\s*PATCH\s+([^\s]+)\s+L?(\d+)(?:\s*-\s*L?(\d+))?\s*(?:\r?\n|$)/g;
  const headers = [];
  let m;
  while ((m = headerRe.exec(cleaned)) !== null) {
    headers.push({
      file: m[1].trim(),
      start: Number(m[2]),
      end: m[3] ? Number(m[3]) : Number(m[2]),
      bodyStart: m.index + m[0].length,
      matchStart: m.index,
    });
  }

  for (let i = 0; i < headers.length; i++) {
    const cur = headers[i];
    const nextStart = i + 1 < headers.length ? headers[i + 1].matchStart : cleaned.length;
    let body = cleaned.slice(cur.bodyStart, nextStart);
    const endIdx = body.search(/\r?\n\s*END_PATCH\b/);
    if (endIdx >= 0) {
      body = body.slice(0, endIdx);
    } else if (/^\s*END_PATCH\b/.test(body)) {
      body = "";
    }
    body = body.replace(/^\r?\n/, "").replace(/\r?\n\s*$/, "");
    const bodyLines = body.split("\n");
    const nonEmpty = bodyLines.filter((l) => l.trim().length > 0);
    if (nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*\d+:\s?/.test(l))) {
      body = bodyLines.map((l) => l.replace(/^\s*\d+:\s?/, "")).join("\n");
    }
    if (cur.start >= 1 && cur.end >= cur.start) {
      patches.push({
        kind: "lines",
        file: cur.file,
        start: cur.start,
        end: cur.end,
        replacement: body,
      });
    }
  }
  if (patches.length > 0) return patches;

  const srRe = /<{3,}\s*SEARCH(?:\s+([^\r\n]+))?\r?\n([\s\S]*?)\r?\n={3,}\s*\r?\n([\s\S]*?)\r?\n>{3,}\s*REPLACE/g;
  while ((m = srRe.exec(cleaned)) !== null) {
    patches.push({
      kind: "search_replace",
      file: (m[1] || "").trim(),
      search: m[2],
      replacement: m[3],
    });
  }
  return patches;
}

export function applySurgicalPatches(repoDir, patches, defaultFile = null, opts = {}) {
  if (!Array.isArray(patches) || patches.length === 0) {
    return { applied: 0, files: [], error: "No valid PATCH blocks found" };
  }

  const byFile = new Map();
  for (const p of patches) {
    const rel = p.file || defaultFile;
    if (!rel) continue;
    const list = byFile.get(rel) || [];
    list.push(p);
    byFile.set(rel, list);
  }

  const touched = [];
  let applied = 0;

  for (const [rel, list] of byFile.entries()) {
    const full = path.resolve(repoDir, rel);
    if (!full.startsWith(path.resolve(repoDir))) {
      return { applied, files: touched, error: `Refusing out-of-repo path: ${rel}` };
    }
    if (!fs.existsSync(full)) {
      return { applied, files: touched, error: `File not found: ${rel}` };
    }
    let text = fs.readFileSync(full, "utf8");
    const linePatches = list.filter((p) => p.kind === "lines").sort((a, b) => b.start - a.start);
    const srPatches = list.filter((p) => p.kind === "search_replace");

    if (linePatches.length > 0) {
      const lines = text.split("\n");
      for (const lp of linePatches) {
        if (lp.start > lines.length + 1) {
          return { applied, files: touched, error: `Line range L${lp.start}-L${lp.end} out of bounds (${lines.length} lines)` };
        }
        const repLines = lp.replacement === "" ? [] : lp.replacement.split("\n");
        const deleteCount = Math.max(0, Math.min(lines.length, lp.end) - lp.start + 1);
        lines.splice(lp.start - 1, deleteCount, ...repLines);
        applied += 1;
      }
      text = lines.join("\n");
    }

    for (const sp of srPatches) {
      if (!text.includes(sp.search)) {
        return { applied, files: touched, error: `SEARCH block not found in ${rel}` };
      }
      text = text.replace(sp.search, sp.replacement);
      applied += 1;
    }

    if (!opts.dryRun) fs.writeFileSync(full, text);
    touched.push(rel);
  }

  return { applied, files: touched, error: null };
}
