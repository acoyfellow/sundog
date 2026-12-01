import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_LESSONS_PATH = path.join(os.homedir(), ".sundog", "lessons.jsonl");

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "when", "what",
  "how", "use", "using", "call", "return", "json", "provide", "exact", "cloudflare",
  "error", "http", "failed", "without", "api", "request", "response", "make", "code",
]);

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

export class LessonStore {
  constructor(opts = {}) {
    this.filePath = opts.filePath ?? DEFAULT_LESSONS_PATH;
    this.lessons = [];
    this.byId = new Map();
    if (opts.loadDefault !== false && this.filePath && fs.existsSync(this.filePath)) {
      this.loadJsonl(this.filePath);
    }
    if (Array.isArray(opts.seedCards)) {
      for (const c of opts.seedCards) this.addInMemory(c);
    }
  }

  normalize(raw) {
    const id = raw.id || `lesson-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const triggerText = [
      raw.id,
      raw.title,
      raw.trigger,
      raw.symptom,
      ...(Array.isArray(raw.keywords) ? raw.keywords : []),
      ...(Array.isArray(raw.tags) ? raw.tags : []),
    ]
      .filter(Boolean)
      .join(" ");
    return {
      id,
      title: raw.title || raw.id || "Verified lesson",
      symptom: raw.symptom || raw.trigger || "",
      rule: raw.rule || raw.fix || raw.workaround || "",
      sourceCore: raw.sourceCore || "seed",
      verified: raw.verified !== false,
      createdAt: raw.createdAt || new Date().toISOString(),
      tokens: new Set(tokenize(triggerText)),
    };
  }

  addInMemory(raw) {
    const item = this.normalize(raw);
    if (!item.rule) return null;
    this.byId.set(item.id, item);
    this.lessons = [...this.byId.values()];
    return item;
  }

  loadJsonl(filePath = this.filePath) {
    if (!filePath || !fs.existsSync(filePath)) return 0;
    const lines = fs.readFileSync(filePath, "utf8").trim().split("\n").filter(Boolean);
    let loaded = 0;
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (this.addInMemory(parsed)) loaded += 1;
      } catch {}
    }
    return loaded;
  }

  persist(raw) {
    const item = this.addInMemory(raw);
    if (!item) return null;
    if (this.filePath) {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const serializable = {
        id: item.id,
        title: item.title,
        symptom: item.symptom,
        rule: item.rule,
        sourceCore: item.sourceCore,
        verified: item.verified,
        createdAt: item.createdAt,
        keywords: [...item.tokens],
      };
      fs.appendFileSync(this.filePath, JSON.stringify(serializable) + "\n");
    }
    return item;
  }

  async promoteIfVerified(candidate, replayFn) {
    const check = await replayFn(candidate);
    if (!check?.passed) {
      return { promoted: false, reason: check?.reason || "replay_failed", check };
    }
    const saved = this.persist({ ...candidate, verified: true });
    return { promoted: true, lesson: saved, check };
  }

  match(queryText, opts = {}) {
    const limit = opts.limit ?? 3;
    const minScore = opts.minScore ?? 2;
    const qToks = new Set(tokenize(queryText));
    const qLower = String(queryText || "").toLowerCase();
    if (qToks.size === 0 || this.lessons.length === 0) return [];

    const scored = [];
    for (const lesson of this.lessons) {
      let score = 0;
      for (const tok of lesson.tokens) {
        if (qToks.has(tok)) {
          score += /^\d{3,8}$/.test(tok) || tok.includes("/") ? 3 : 1;
        } else if (tok.length >= 5 && qLower.includes(tok)) {
          score += 1;
        }
      }
      if (score >= minScore) scored.push({ lesson, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.lesson);
  }

  formatBlock(matched) {
    if (!matched || matched.length === 0) return "";
    return [
      "[Sundog Verified Lessons]",
      ...matched.map((l) => `- ${l.title}: ${l.rule}`),
      "Apply any matching rule above strictly.",
    ].join("\n");
  }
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
