import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const RECEIPT_PATH = path.resolve(ROOT, "receipts/triage_edge_do.json");
const PRIVATE_DIR = path.resolve(ROOT, "..", "cf4b", ".local", "feedback_private");
const SPORE_WRANGLER = path.resolve(ROOT, "..", "spore", "node_modules", ".bin", "wrangler");
const WRANGLER = process.env.WRANGLER_BIN || (fs.existsSync(SPORE_WRANGLER) ? SPORE_WRANGLER : "npx");
const PORT = Number(process.env.TRIAGE_DO_PORT || 8793);
const BASE = `http://127.0.0.1:${PORT}`;

function buildSyntheticFallbackRows() {
  const templates = [
    { product: "pages", severity: "blocked", theme: "pages_direct_upload_jwt", txt: "pages direct upload asset check-missing upload-token jwt overridden by session token http 403 error 8000013 blocked" },
    { product: "workers", severity: "blocked", theme: "workers_assets_upload_jwt", txt: "workers static assets upload endpoint /workers/assets/upload requires cfwau upload session jwt http 401 code 10001 blocked" },
    { product: "mcp", severity: "blocked", theme: "mcp_oauth_missing_scope", txt: "default mcp oauth grant omits page.read analytics.read rulesets waf access scopes http 403 reconnect blocked" },
    { product: "r2", severity: "blocked", theme: "r2_eu_jurisdiction_header", txt: "r2 rest object endpoint eu jurisdiction bucket returns http 404 without cf-r2-jurisdiction eu header blocked" },
    { product: "pages", severity: "major", theme: "pages_pagination_8000024", txt: "pages projects list endpoint rejects per_page=100 and per_page=20 with http 400 error 8000024 worked_around omitting per_page" },
    { product: "workers", severity: "major", theme: "other", txt: "workers versions upload inherit binding concrete version_id rejected with error 10057 worked_around using latest" },
    { product: "email", severity: "minor", theme: "other", txt: "email routing dns post apex domain name field returns http 422 subdomain required docs worked_around omitting body" },
    { product: "d1", severity: "major", theme: "d1_admin_7404", txt: "d1 database visible in listing returns http 404 code 7404 on admin query endpoint or 401 insights" },
    { product: "workers", severity: "blocked", theme: "workers_builds_500", txt: "workers builds trigger patch returns http 500 error 12001 12002 repository connection stale blocked" },
    { product: "radar", severity: "minor", theme: "radar_filter_or_500", txt: "radar http summary post_quantum browserFamily filter ignored or returns http 500 error 2005 worked_around" },
  ];
  const rows = [];
  for (let i = 0; i < 600; i++) {
    const t = templates[i % templates.length];
    rows.push({
      received_at: `2026-11-${String(20 + Math.floor(i / 60)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00Z`,
      text: `${t.txt} variant_${i % 17} retry_${i % 5}`,
      product: t.product,
      severity: t.severity,
      theme: t.theme,
    });
  }
  return { mode: "synthetic_zero_pii_fallback", rows, headSpecs: null };
}

function loadChronologicalRows() {
  const rawPath = path.join(PRIVATE_DIR, "prod_feedback_raw.json");
  const labPath = path.join(PRIVATE_DIR, "triage_report_labels_raw.json");
  if (!fs.existsSync(rawPath) || !fs.existsSync(labPath)) {
    return buildSyntheticFallbackRows();
  }
  const raw = JSON.parse(fs.readFileSync(rawPath, "utf8"));
  const labels = JSON.parse(fs.readFileSync(labPath, "utf8"));
  const rawById = new Map(raw.map((r) => [r.submission_id, r]));
  const joined = [];
  for (const l of labels) {
    const r = rawById.get(l.submission_id);
    if (!r) continue;
    const text = [
      r.source || "",
      r.type || "",
      r.impact || "",
      r.product || "",
      r.command || "",
      r.http_status ? `http_${r.http_status}` : "",
      r.error_codes || "",
      r.message || "",
      r.task || "",
      r.expected || "",
      r.actual || "",
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    joined.push({
      received_at: r.received_at,
      text,
      product: (l.product || "other").toLowerCase(),
      severity: (l.severity || "minor").toLowerCase(),
      themeRaw: l.theme_title || "other",
    });
  }
  joined.sort((a, b) => a.received_at.localeCompare(b.received_at));
  const splitIdx = Math.floor(joined.length * 0.8);
  const counts = new Map();
  for (let i = 0; i < splitIdx; i++) {
    const th = joined[i].themeRaw;
    if (th && th !== "other") counts.set(th, (counts.get(th) || 0) + 1);
  }
  const top12Raw = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k]) => k);
  const rawToCode = new Map(top12Raw.map((k, idx) => [k, `theme_${String(idx + 1).padStart(2, "0")}`]));
  const productClasses = ["workers", "pages", "mcp", "browser-rendering", "r2", "d1", "workers-ai", "access", "analytics", "email", "security", "dns", "other"];
  const severityClasses = ["blocked", "major", "minor", "none"];
  const themeClasses = [...rawToCode.values(), "other"];

  const rows = joined.map((d) => ({
    received_at: d.received_at,
    text: d.text,
    product: productClasses.includes(d.product) ? d.product : "other",
    severity: severityClasses.includes(d.severity) ? d.severity : "minor",
    theme: rawToCode.get(d.themeRaw) || "other",
  }));
  return {
    mode: "real_chronological_quarantined",
    rows,
    headSpecs: {
      severity: severityClasses,
      product: productClasses,
      theme: themeClasses,
    },
  };
}

function evalPredictions(preds, truth) {
  const heads = ["theme", "product", "severity"];
  const stats = {};
  for (const h of heads) {
    let ok = 0;
    let hc = 0;
    let hcOk = 0;
    for (let i = 0; i < truth.length; i++) {
      const p = preds[i].heads[h];
      const match = p.label === truth[i][h];
      if (match) ok++;
      if (p.highConf) {
        hc++;
        if (match) hcOk++;
      }
    }
    stats[h] = {
      allAccPct: Number(((ok / truth.length) * 100).toFixed(2)),
      highConfCoveragePct: Number(((hc / truth.length) * 100).toFixed(2)),
      highConfAccPct: hc ? Number(((hcOk / hc) * 100).toFixed(2)) : 0,
      cloudCallsSavedPct: Number(((hc / truth.length) * 100).toFixed(2)),
    };
  }
  return stats;
}

const args = WRANGLER === "npx"
  ? ["wrangler", "dev", "--local", "--port", String(PORT), "--inspector-port", "0"]
  : ["dev", "--local", "--port", String(PORT), "--inspector-port", "0"];

const proc = spawn(WRANGLER, args, {
  cwd: __dirname,
  stdio: ["ignore", "pipe", "pipe"],
});

let logs = "";
proc.stdout.on("data", (d) => (logs += d.toString()));
proc.stderr.on("data", (d) => (logs += d.toString()));

try {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/triage/status?do=boot`);
      if (r.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }

  const { mode, rows, headSpecs } = loadChronologicalRows();
  const doId = `triage-e2e-${Date.now()}`;
  const resetRes = await fetch(`${BASE}/triage/reset?do=${doId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ headSpecs }),
  }).then((r) => r.json());
  assert.equal(resetRes.ok, true);

  const splitIdx = Math.floor(rows.length * 0.8);
  const trainAll = rows.slice(0, splitIdx);
  const testFuture = rows.slice(splitIdx);

  const WAVES = 4;
  const waveSize = Math.floor(trainAll.length / WAVES);
  const waves = [];

  for (let w = 0; w < WAVES; w++) {
    const batch = w === WAVES - 1 ? trainAll.slice(w * waveSize) : trainAll.slice(w * waveSize, (w + 1) * waveSize);
    const trRes = await fetch(`${BASE}/triage/train?do=${doId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        rows: batch,
        epochs: w === 0 ? 16 : 12,
        lr: w === 0 ? 0.08 : 0.05,
        warmStart: w > 0,
      }),
    }).then((r) => r.json());
    assert.equal(trRes.ok, true);
    waves.push({
      wave: w + 1,
      generation: trRes.generation,
      batchRows: trRes.trainRows,
      inDoTrainMs: trRes.trainMs,
      packBytes: trRes.packBytes,
    });
  }

  const tBatch0 = performance.now();
  const predRes = await fetch(`${BASE}/triage/predict?do=${doId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      texts: testFuture.map((r) => r.text),
      benchRounds: 10,
      marginThresholds: { theme: 2.0, product: 2.0, severity: 2.0 },
    }),
  }).then((r) => r.json());
  const edgeWallMs = Math.round(performance.now() - tBatch0);
  assert.equal(predRes.ok, true);
  assert.equal(predRes.count, testFuture.length);

  const metrics = evalPredictions(predRes.preds, testFuture);
  const finalPackBytes = predRes.packBytes;
  const avgInferUs = predRes.avgUsPerRow ?? Number(((predRes.totalMs * 1000) / testFuture.length).toFixed(2));
  const avgInferUsPerHead = predRes.avgUsPerHead ?? Number((avgInferUs / 3).toFixed(2));

  assert.ok(finalPackBytes <= 65536, `Pack ${finalPackBytes} B exceeded 64 KB cap`);
  assert.ok(metrics.theme.cloudCallsSavedPct >= 80.0, `Theme coverage ${metrics.theme.cloudCallsSavedPct}% < 80%`);
  assert.ok(metrics.theme.highConfAccPct >= 90.0, `Theme high-conf acc ${metrics.theme.highConfAccPct}% < 90%`);

  const summary = {
    suite: "triage_edge_do",
    mode,
    totalRows: rows.length,
    trainRows: trainAll.length,
    testRowsFuture: testFuture.length,
    continualWaves: waves.length,
    finalGeneration: predRes.generation,
    packBytes: finalPackBytes,
    packKb: Number((finalPackBytes / 1024).toFixed(2)),
    inDoTotalTrainMs: waves.reduce((a, b) => a + b.inDoTrainMs, 0),
    inDoPredictTotalMs: predRes.totalMs,
    avgInferUsPerRow: avgInferUs,
    avgInferUsPerHead,
    edgeHttpWallMs: edgeWallMs,
    metrics,
    waves,
    allPassed: true,
  };

  if (mode === "real_chronological_quarantined") {
    fs.writeFileSync(RECEIPT_PATH, JSON.stringify(summary, null, 2) + "\n");
  }
  console.log(JSON.stringify(summary, null, 2));
} catch (err) {
  console.error("TRIAGE_DO_E2E_FAILED:", err);
  console.error(logs.slice(-1500));
  process.exitCode = 1;
} finally {
  proc.kill("SIGTERM");
}
