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

export function extractFirstDivergence(errorText, filePath = "", content = "") {
  const err = String(errorText || "").trim();
  if (!err) return null;
  const line = extractFaultLine(err, filePath);
  const expAct = err.match(/expected\s+([^\n,]+?)[\s,]+(?:got|actual|received)\s+([^\n]+)/i);
  const errLines = err.split("\n").map((l) => l.trim()).filter(Boolean);
  const syntaxM = err.match(/(SyntaxError|ReferenceError|TypeError|AssertionError|ERR_[A-Z_]+|Error):\s*([^\n]+)/);
  const meaningfulLine =
    errLines.find((l) => /(Error|FAIL|not found|missing|refused|expected|did not)/i.test(l)) ||
    errLines[errLines.length - 1] ||
    err.slice(0, 180);

  let codeLine = null;
  if (line && content) {
    const lines = String(content).split("\n");
    if (line >= 1 && line <= lines.length) codeLine = lines[line - 1];
  }

  return {
    line,
    codeLine,
    kind: syntaxM ? syntaxM[1] : expAct ? "AssertionMismatch" : "VerifierFailure",
    expected: expAct ? expAct[1].trim() : null,
    actual: expAct ? expAct[2].trim() : null,
    clue: syntaxM ? `${syntaxM[1]}: ${syntaxM[2]}`.slice(0, 240) : meaningfulLine.slice(0, 240),
  };
}

export async function replayGroundCandidate({ beforeVerify, applyCandidate, afterVerify, rollback }) {
  const before = await beforeVerify();
  if (before.ok) {
    return { grounded: false, reason: "already_passing_before_patch", before, after: null };
  }
  const applied = await applyCandidate();
  if (!applied.ok) {
    if (rollback) await rollback();
    return { grounded: false, reason: "patch_apply_failed", before, after: null, applyError: applied.error };
  }
  const after = await afterVerify();
  if (!after.ok) {
    return { grounded: false, reason: "still_failing_after_patch", before, after };
  }
  return { grounded: true, reason: "verified_fail_to_pass", before, after };
}

export function autoLocateFocusLine(content, taskPrompt) {
  const prompt = String(taskPrompt || "");
  if (!prompt || !content) return null;
  const lines = String(content).split("\n");
  const targets = [];
  for (const m of prompt.matchAll(/`([^`]{3,60})`/g)) {
    const raw = m[1].trim();
    const sym = raw.match(/^([A-Za-z_/$][A-Za-z0-9_/$:-]{2,40})/);
    if (sym) targets.push({ needle: sym[1], weight: 4 });
  }
  for (const m of prompt.matchAll(/(\/[a-z0-9_/-]{3,40})/gi)) {
    targets.push({ needle: m[1], weight: 5 });
  }
  for (const m of prompt.matchAll(/\b([a-z]+[A-Z][A-Za-z0-9_]*|[A-Z][A-Z0-9_]{4,})\b/g)) {
    targets.push({ needle: m[1], weight: 2 });
  }
  if (targets.length === 0) return null;

  let bestLine = null;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    let score = 0;
    for (const t of targets) {
      if (ln.includes(t.needle)) score += t.weight;
    }
    if (score > 0 && /^\s*(?:export\s+)?(?:async\s+)?(?:function\s|const\s|class\s|if\s*\(|[a-zA-Z_][a-zA-Z0-9_]*\s*\()/.test(ln)) {
      score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = i + 1;
    }
  }
  return bestScore >= 3 ? bestLine : null;
}

export function buildSurgicalPatchPrompt({ filePath, content, taskPrompt, errorText, faultLine = null, radius = 24, firstDivergence = null }) {
  const div = firstDivergence || (errorText ? extractFirstDivergence(errorText, filePath, content) : null);
  const line = div?.line || extractFaultLine(errorText, filePath) || autoLocateFocusLine(content, taskPrompt) || faultLine;
  const lines = String(content || "").split("\n");
  let snippet = content;
  if (line && lines.length > radius * 2 + 10) {
    const start = Math.max(0, line - 1 - radius);
    const end = Math.min(lines.length, line - 1 + radius);
    snippet = lines.slice(start, end).join("\n");
  }
  const divergenceBlock = div
    ? [
        `First divergence (${div.kind}): ${div.clue}`,
        div.line ? `Fault line ${div.line}: ${div.codeLine ?? ""}` : "",
        div.expected && div.actual ? `Expected: ${div.expected} | Actual: ${div.actual}` : "",
      ]
        .filter(Boolean)
        .join("\n")
    : errorText
      ? `Verifier failure:\n${String(errorText).slice(0, 900)}`
      : "";

  return [
    `File: ${filePath}`,
    taskPrompt ? `Goal: ${taskPrompt}` : "",
    divergenceBlock,
    `Relevant file excerpt:\n\`\`\`\n${snippet}\n\`\`\``,
    "Reply with ONLY one or more exact SEARCH/REPLACE blocks (no prose, no line numbers):",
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

  const srRe = /<{3,}\s*SEARCH(?:\s+([^\r\n]+))?\r?\n([\s\S]*?)\r?\n={3,}\s*\r?\n([\s\S]*?)(?:\r?\n>{3,}\s*REPLACE|$)/g;
  while ((m = srRe.exec(cleaned)) !== null) {
    if (m[2].trim().length === 0) continue;
    patches.push({
      kind: "search_replace",
      file: (m[1] || "").trim(),
      search: m[2],
      replacement: m[3].replace(/\r?\n>{3,}\s*REPLACE\s*$/, ""),
    });
  }
  return patches;
}

function findUniqueTrimmedMatch(text, search) {
  const fileLines = text.split("\n");
  const searchLines = search.split("\n").map((l) => l.trim());
  while (searchLines.length > 0 && searchLines[0] === "") searchLines.shift();
  while (searchLines.length > 0 && searchLines[searchLines.length - 1] === "") searchLines.pop();
  if (searchLines.length === 0) return null;

  const hits = [];
  for (let i = 0; i <= fileLines.length - searchLines.length; i++) {
    let ok = true;
    for (let j = 0; j < searchLines.length; j++) {
      if (fileLines[i + j].trim() !== searchLines[j]) {
        ok = false;
        break;
      }
    }
    if (ok) hits.push(i);
  }
  if (hits.length === 1) return { startIdx: hits[0], count: searchLines.length, fileLines };

  const nonEmptySearch = searchLines.filter((l) => l.length > 0);
  if (nonEmptySearch.length >= 2) {
    const neHits = [];
    for (let i = 0; i < fileLines.length; i++) {
      if (fileLines[i].trim() !== nonEmptySearch[0]) continue;
      let sIdx = 1;
      let endIdx = i;
      for (let k = i + 1; k < fileLines.length && sIdx < nonEmptySearch.length; k++) {
        const t = fileLines[k].trim();
        if (t === "") continue;
        if (t === nonEmptySearch[sIdx]) {
          sIdx += 1;
          endIdx = k;
        } else {
          break;
        }
      }
      if (sIdx === nonEmptySearch.length) {
        neHits.push({ startIdx: i, count: endIdx - i + 1 });
      }
    }
    if (neHits.length === 1) return { ...neHits[0], fileLines };
  }
  return null;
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
      if (text.includes(sp.search)) {
        text = text.replace(sp.search, sp.replacement);
        applied += 1;
      } else {
        const tm = findUniqueTrimmedMatch(text, sp.search);
        if (!tm) {
          return { applied, files: touched, error: `SEARCH block not found in ${rel}` };
        }
        tm.fileLines.splice(tm.startIdx, tm.count, ...sp.replacement.split("\n"));
        text = tm.fileLines.join("\n");
        applied += 1;
      }
    }

    if (!opts.dryRun) fs.writeFileSync(full, text);
    touched.push(rel);
  }

  return { applied, files: touched, error: null };
}
