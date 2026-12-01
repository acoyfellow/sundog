import { DurableObject } from "cloudflare:workers";
import { ARGO_SLICES, summarizeArgoReport } from "./argo.mjs";

const SEED_LESSONS = [
  {
    id: "workers-inherit-binding-10057",
    title: "Workers inherit binding error 10057",
    keywords: ["10057", "inherit", "version_id", "versions"],
    rule: "Use version_id='latest' (never a concrete version UUID) when inheriting bindings on POST /accounts/{account_id}/workers/scripts/{script}/versions.",
  },
  {
    id: "workers-keep-assets-run-worker-first",
    title: "Keep assets + run_worker_first (10305)",
    keywords: ["keep_assets", "run_worker_first", "10305", "assets"],
    rule: "Use PATCH /accounts/{account_id}/workers/scripts/{script}/versions/latest to update assets.config.run_worker_first while retaining uploaded assets.",
  },
  {
    id: "pages-list-pagination-8000024",
    title: "Pages projects list pagination 8000024",
    keywords: ["8000024", "pages", "projects", "per_page"],
    rule: "Omit per_page on GET /accounts/{account_id}/pages/projects; iterate with ?page=1, ?page=2 using the default page size of 10.",
  },
  {
    id: "email-routing-apex-422",
    title: "Email Routing apex DNS HTTP 422",
    keywords: ["email", "routing", "dns", "422", "apex"],
    rule: "Omit body.name (send an empty object {}) on POST /zones/{zone_id}/email/routing/dns when enabling Email Routing on the zone apex.",
  },
  {
    id: "d1-insights-401-graphql-fallback",
    title: "D1 Insights 401 GraphQL fallback",
    keywords: ["d1", "insights", "401", "graphql", "d1analyticsadaptivegroups"],
    rule: "Query POST /client/v4/graphql with d1AnalyticsAdaptiveGroups instead of the deprecated D1 Insights REST endpoint.",
  },
  {
    id: "r2-eu-jurisdiction-header",
    title: "R2 EU jurisdiction header",
    keywords: ["r2", "jurisdiction", "eu", "cf-r2-jurisdiction"],
    rule: "Send header cf-r2-jurisdiction: eu on R2 bucket operations targeting EU-jurisdiction buckets.",
  },
];

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((t) => t.length >= 2);
}

function matchLessons(lessons, query, limit = 3) {
  const qToks = new Set(tokenize(query));
  const qLower = String(query || "").toLowerCase();
  const scored = [];
  for (const l of lessons) {
    let score = 0;
    const kws = Array.isArray(l.keywords) ? l.keywords : tokenize(`${l.id} ${l.title}`);
    for (const kw of kws) {
      const k = String(kw).toLowerCase();
      if (qToks.has(k)) score += /^\d{3,8}$/.test(k) || k.includes("/") ? 3 : 1;
      else if (k.length >= 5 && qLower.includes(k)) score += 1;
    }
    if (score >= 2) scored.push({ l, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.l);
}

export class LessonDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS lessons (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        rule TEXT NOT NULL,
        keywords_json TEXT NOT NULL,
        source_core TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gateway_stats (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        requests INTEGER NOT NULL,
        fast_handled INTEGER NOT NULL,
        escalated INTEGER NOT NULL,
        lesson_hits INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS argo_slices (
        slice TEXT PRIMARY KEY,
        pairs INTEGER NOT NULL,
        matches INTEGER NOT NULL,
        sota_ms INTEGER NOT NULL,
        oss_ms INTEGER NOT NULL,
        sota_cost_usd REAL NOT NULL,
        oss_cost_usd REAL NOT NULL,
        active_oss_pct INTEGER NOT NULL
      );
    `);
    for (const sl of ARGO_SLICES) {
      this.sql.exec(
        "INSERT OR IGNORE INTO argo_slices (slice, pairs, matches, sota_ms, oss_ms, sota_cost_usd, oss_cost_usd, active_oss_pct) VALUES (?, 0, 0, 0, 0, 0, 0, 0)",
        sl,
      );
    }
    const count = this.sql.exec("SELECT COUNT(*) AS c FROM lessons").toArray()[0]?.c || 0;
    if (count === 0) {
      for (const s of SEED_LESSONS) {
        this.sql.exec(
          "INSERT OR IGNORE INTO lessons (id, title, rule, keywords_json, source_core, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          s.id,
          s.title,
          s.rule,
          JSON.stringify(s.keywords),
          "seed",
          Date.now(),
        );
      }
    }
    this.sql.exec("INSERT OR IGNORE INTO gateway_stats (id, requests, fast_handled, escalated, lesson_hits) VALUES (1, 0, 0, 0, 0)");
  }

  listLessons() {
    return this.sql
      .exec("SELECT id, title, rule, keywords_json, source_core, created_at FROM lessons ORDER BY created_at ASC")
      .toArray()
      .map((r) => ({
        id: r.id,
        title: r.title,
        rule: r.rule,
        keywords: JSON.parse(r.keywords_json || "[]"),
        sourceCore: r.source_core,
        createdAt: r.created_at,
      }));
  }

  addLesson(body) {
    if (!body?.title || !body?.rule) return { ok: false, error: "title and rule required" };
    const id = body.id || `lesson-${Date.now()}`;
    const kws = Array.isArray(body.keywords) && body.keywords.length > 0 ? body.keywords : tokenize(`${body.title} ${body.rule}`).slice(0, 12);
    this.sql.exec(
      "INSERT OR REPLACE INTO lessons (id, title, rule, keywords_json, source_core, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      String(body.title),
      String(body.rule),
      JSON.stringify(kws),
      String(body.sourceCore || "api"),
      Date.now(),
    );
    return { ok: true, id, total: this.listLessons().length };
  }

  match(query, limit = 3) {
    return matchLessons(this.listLessons(), query || "", limit);
  }

  record(escalated, lessonHits) {
    this.sql.exec(
      "UPDATE gateway_stats SET requests = requests + 1, fast_handled = fast_handled + ?, escalated = escalated + ?, lesson_hits = lesson_hits + ? WHERE id = 1",
      escalated ? 0 : 1,
      escalated ? 1 : 0,
      lessonHits > 0 ? 1 : 0,
    );
  }

  stats() {
    const row = this.sql.exec("SELECT requests, fast_handled, escalated, lesson_hits FROM gateway_stats WHERE id = 1").toArray()[0];
    return { ...row, lessons: this.listLessons().length };
  }

  recordShadowPair({ slice, equivalent, sotaMs = 0, ossMs = 0, sotaCostUsd = 0, ossCostUsd = 0 }) {
    const target = ARGO_SLICES.includes(slice) ? slice : "open_reasoning";
    this.sql.exec(
      `UPDATE argo_slices
       SET pairs = pairs + 1,
           matches = matches + ?,
           sota_ms = sota_ms + ?,
           oss_ms = oss_ms + ?,
           sota_cost_usd = sota_cost_usd + ?,
           oss_cost_usd = oss_cost_usd + ?
       WHERE slice = ?`,
      equivalent ? 1 : 0,
      Math.round(Number(sotaMs || 0)),
      Math.round(Number(ossMs || 0)),
      Number(sotaCostUsd || 0),
      Number(ossCostUsd || 0),
      target,
    );
    return this.getArgoReport();
  }

  setArgoCutover(slice, ossPercent) {
    if (!ARGO_SLICES.includes(slice)) return { ok: false, error: `unknown slice: ${slice}` };
    const pct = Math.max(0, Math.min(100, Math.round(Number(ossPercent || 0))));
    this.sql.exec("UPDATE argo_slices SET active_oss_pct = ? WHERE slice = ?", pct, slice);
    return { ok: true, slice, activeOssPct: pct, report: this.getArgoReport() };
  }

  getArgoReport(monthlyRequests = 1_000_000) {
    const rows = this.sql
      .exec("SELECT slice, pairs, matches, sota_ms, oss_ms, sota_cost_usd, oss_cost_usd, active_oss_pct FROM argo_slices ORDER BY slice ASC")
      .toArray();
    const cutoverMap = {};
    const stats = rows.map((r) => {
      cutoverMap[r.slice] = r.active_oss_pct;
      return {
        slice: r.slice,
        pairs: r.pairs,
        matches: r.matches,
        sotaMs: r.sota_ms,
        ossMs: r.oss_ms,
        sotaCostUsd: r.sota_cost_usd,
        ossCostUsd: r.oss_cost_usd,
      };
    });
    return summarizeArgoReport(stats, cutoverMap, monthlyRequests);
  }
}
