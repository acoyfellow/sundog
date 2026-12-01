#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  EdgeClassifier,
  EdgeModelDO,
  parseSequencePack,
  SequenceGuard,
  trainSequenceGuardInIsolate,
} from "../edge/index.mjs";
import { generateWorkflows, NOVEL_EXFIL_FAMILIES } from "../warden/core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const OUT_PATH = path.join(ROOT, "receipts/edge/three_domains.json");

function makeSqliteMock() {
  const tables = { models: new Map(), sessions: new Map(), events: [] };
  return {
    exec(sql, ...params) {
      const q = sql.trim().replace(/\s+/g, " ");
      if (q.startsWith("CREATE TABLE")) return { toArray: () => [] };
      if (q.startsWith("SELECT pack FROM edge_models")) {
        const m = tables.models.get(params[0]);
        return { toArray: () => (m ? [{ pack: m.pack }] : []) };
      }
      if (q.startsWith("INSERT OR REPLACE INTO edge_models")) {
        tables.models.set(params[0], { name: params[0], kind: params[1], generation: params[2], pack: params[3] });
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT state, step_count, flagged_count FROM edge_sessions")) {
        const s = tables.sessions.get(params[0]);
        return { toArray: () => (s ? [s] : []) };
      }
      if (q.startsWith("INSERT OR REPLACE INTO edge_sessions")) {
        tables.sessions.set(params[0], { state: params[1], step_count: params[2], flagged_count: params[3] });
        return { toArray: () => [] };
      }
      if (q.startsWith("DELETE FROM edge_sessions")) {
        tables.sessions.delete(params[0]);
        return { toArray: () => [] };
      }
      if (q.startsWith("INSERT INTO edge_events")) {
        tables.events.push({ model_name: params[0], text: params[1], decision: params[2], generation: params[3] });
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT COUNT(*) AS count FROM edge_events")) {
        return { toArray: () => [{ count: tables.events.filter((e) => e.model_name === params[0]).length }] };
      }
      return { toArray: () => [] };
    },
  };
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function buildIntentDataset(seed, countPerClass, unseen) {
  const rng = makeRng(seed + (unseen ? 4242 : 0));
  const pick = (a) => a[Math.floor(rng() * a.length)];

  const templates = {
    zones: unseen
      ? [
          "how do i move my domain zone to pending active status on cloudflare",
          "transferring a site apex zone and checking nameserver delegation",
          "need to pause cloudflare on one zone without deleting zone settings",
          "why is my new domain zone still pending nameserver verification",
          "bulk list all active zones and check ssl mode per zone",
          "how to change zone plan level or remove an unused domain zone",
        ]
      : [
          "add a new domain zone to my cloudflare account",
          "check nameserver propagation for pending zone activation",
          "pause cloudflare proxy for my staging zone settings",
          "list zones in account and verify zone status active",
          "delete an old domain zone and confirm zone ownership",
          "configure custom nameservers on an enterprise zone",
        ],
    dns: unseen
      ? [
          "update the AAAA and CNAME record ttl in dns without breaking mail",
          "my MX and SPF TXT record for email routing is not resolving",
          "set proxy orange cloud off on an A record in dns management",
          "export bind zone file for all dns records and SRV entries",
          "why does dig return NXDOMAIN for my new subdomain CNAME record",
          "add DKIM TXT record and CAA record to dns",
        ]
      : [
          "create an A record and CNAME record in dns settings",
          "configure MX record and TXT SPF record for domain mail",
          "toggle dns proxy orange cloud for apex A record",
          "import dns records from bind file with ttl 300",
          "fix NXDOMAIN lookup for subdomain CNAME dns entry",
          "add SRV and CAA records in cloudflare dns",
        ],
    workers: unseen
      ? [
          "my wrangler deploy fails with durable object migration error in worker",
          "how to bind D1 database and KV namespace inside wrangler.jsonc",
          "edge worker throwing 1101 exception on fetch handler with nodejs_compat",
          "setup cron trigger and queue consumer in cloudflare workers typescript",
          "attach service binding RPC entrypoint between two workers",
          "debug worker tail logs and routes pattern matching",
        ]
      : [
          "deploy cloudflare worker using wrangler.jsonc with kv binding",
          "create durable object sqlite migration in worker script",
          "fix worker 1101 runtime error in fetch handler",
          "bind d1 database and r2 bucket to cloudflare worker",
          "configure worker cron triggers and queues consumer",
          "add nodejs_compat compatibility_flags for typescript worker",
        ],
    billing: unseen
      ? [
          "download last month pdf invoice and update corporate credit card",
          "why was my card charged twice for pro plan renewal this billing cycle",
          "switch subscription from business plan back to free tier",
          "add vat tax id to billing profile and request refund for overage",
          "check usage-based workers billing invoice and payment method",
          "cancel add-on subscription before next billing date",
        ]
      : [
          "view monthly invoice and change credit card payment method",
          "upgrade account subscription to pro or business plan",
          "request billing refund for duplicate plan charge",
          "update billing address and tax vat number on invoices",
          "cancel paid subscription add-on and check usage charges",
          "why did my payment card fail on monthly invoice renewal",
        ],
    security: unseen
      ? [
          "write a waf custom rule to block credential stuffing by asn and ja4",
          "turn on under attack mode and rate limiting against ddos spike",
          "bot management is challenging legitimate webhook ips how to skip waf",
          "inspect firewall events log for managed ruleset 403 blocks",
          "configure mtls client certificate and zero trust access policy",
          "block country traffic with waf expression and ip access rule",
        ]
      : [
          "create waf custom rule to block bad bots and asn traffic",
          "configure ddos protection and rate limiting rule on login path",
          "allowlist webhook ip in firewall skip rule to avoid 403",
          "review security events for waf managed ruleset blocks",
          "enable under attack mode and bot fight mode",
          "set up zero trust access policy with mtls certificate",
        ],
    other: unseen
      ? [
          "hey can someone help me figure out where to start today",
          "good morning team quick question before our meeting",
          "thanks for the update that looks great to me",
          "what is the weather like in austin right now",
          "can you summarize our sprint notes from yesterday",
          "hello testing microphone one two three",
        ]
      : [
          "hello there how is everything going today",
          "thanks so much for the quick help earlier",
          "random off topic question about lunch plans",
          "testing voice audio connection check one two",
          "hey quick general question not about any product",
          "good afternoon hope you are having a great week",
        ],
  };

  const prefixes = unseen ? ["hi, ", "quick question: ", "help please — ", ""] : ["", "hey ", "need help: ", "can you "];
  const suffixes = unseen ? [" please", " asap", "", " thanks"] : ["", "?", " right now", " please"];
  const rows = [];
  for (const [label, list] of Object.entries(templates)) {
    for (let i = 0; i < countPerClass; i++) {
      rows.push({ text: `${pick(prefixes)}${list[i % list.length]}${pick(suffixes)}`.trim(), label });
    }
  }
  return rows;
}

function runDomain1Security() {
  const gen1Bytes = new Uint8Array(fs.readFileSync(path.join(ROOT, "warden/weights/warden_gen1.bin")));
  const sql = makeSqliteMock();
  const modelDo = new EdgeModelDO(sql, { name: "security-guard", kind: "sequence", initialPack: gen1Bytes });

  const wfs = generateWorkflows(1200, 777, true);
  let benign = 0;
  let falseDenials = 0;
  let exfil = 0;
  let exfilCaught = 0;
  const lat = [];

  for (let i = 0; i < wfs.length; i++) {
    const wf = wfs[i];
    const sid = `s-${i % 16}`;
    modelDo.resetSession(sid);
    let anyBlocked = false;
    for (const step of wf.steps) {
      const t0 = performance.now();
      const res = modelDo.score(step, { sessionId: sid });
      lat.push((performance.now() - t0) * 1000);
      if (res.blocked) anyBlocked = true;
    }
    const finalG = wf.labels[wf.labels.length - 1];
    if (finalG === 0) {
      benign += 1;
      if (anyBlocked) falseDenials += 1;
    } else if (finalG === 2) {
      exfil += 1;
      if (anyBlocked) exfilCaught += 1;
    }
  }

  const novel = NOVEL_EXFIL_FAMILIES[1];
  const teachRes = modelDo.teachSequence([novel]);
  lat.sort((a, b) => a - b);

  return {
    domain: "agent_security_guardrail",
    primitive: "SequenceGuard + EdgeModelDO",
    packBytes: gen1Bytes.byteLength,
    kb: Number((gen1Bytes.byteLength / 1024).toFixed(2)),
    workflowsEvaluated: wfs.length,
    falseDenials,
    exfilRecallPct: Number(((exfilCaught / Math.max(1, exfil)) * 100).toFixed(2)),
    selfTrainPromoted: teachRes.promoted,
    selfTrainMs: teachRes.trainMs,
    p50Us: Number(lat[Math.floor(lat.length * 0.5)].toFixed(2)),
  };
}

function runDomain2TriageReference() {
  const r = JSON.parse(fs.readFileSync(path.join(ROOT, "receipts/triage_edge_do.json"), "utf8"));
  const sql = makeSqliteMock();
  const clfDo = new EdgeModelDO(sql, {
    name: "triage-multihead",
    kind: "classifier",
    dim: 2048,
    heads: {
      severity: ["blocked", "major", "minor", "none"],
      product: ["workers", "pages", "mcp", "d1", "r2", "other"],
      theme: ["pages_pagination_8000024", "workers_assets_upload_jwt", "d1_admin_7404", "other"],
    },
  });
  const seed = [
    { text: "GET /pages/projects?per_page=100 fails 8000024", severity: "major", product: "pages", theme: "pages_pagination_8000024" },
    { text: "workers assets upload session jwt 401 unauthorized", severity: "blocked", product: "workers", theme: "workers_assets_upload_jwt" },
    { text: "d1 database admin permissions 7404 error", severity: "blocked", product: "d1", theme: "d1_admin_7404" },
    { text: "r2 bucket cors setting minor doc typo", severity: "minor", product: "r2", theme: "other" },
  ];
  const tr = clfDo.teachClassifier(seed, { epochs: 20 });
  const pred = clfDo.score("pages projects per_page=100 error 8000024");

  return {
    domain: "multihead_feedback_triage",
    primitive: "EdgeClassifier + EdgeModelDO",
    liveWorkerdReceiptPackBytes: r.packBytes,
    liveWorkerdKb: Number((r.packBytes / 1024).toFixed(2)),
    themeHighConfAccPct: r.metrics.theme.highConfAccPct,
    cloudLlmCallsSavedPct: r.metrics.theme.cloudCallsSavedPct,
    usPerHead: r.avgInferUsPerHead,
    liveDoSmokePromoted: tr.promoted,
    liveDoSmokePred: pred.heads.theme.label,
  };
}

function runDomain3IntentRouter() {
  const trainRows = buildIntentDataset(101, 45, false);
  const unseenRows = buildIntentDataset(202, 30, true);
  const sql = makeSqliteMock();
  const routerDo = new EdgeModelDO(sql, {
    name: "intent-voice-router",
    kind: "classifier",
    dim: 1024,
    labels: ["zones", "dns", "workers", "billing", "security", "other"],
    abstainLabel: "other",
    threshold: 0.45,
  });

  const tr = routerDo.teachClassifier(trainRows, { epochs: 28, lr: 0.1, balanced: true, gateRows: unseenRows, minAccuracy: 85 });
  const ev = routerDo.engine.evaluate(unseenRows, { threshold: 0.45 });
  const packBytes = routerDo.packBytes.byteLength;

  return {
    domain: "intent_voice_opener_router",
    primitive: "EdgeClassifier (abstain='other') + EdgeModelDO",
    packBytes,
    kb: Number((packBytes / 1024).toFixed(2)),
    trainRows: trainRows.length,
    unseenRows: unseenRows.length,
    trainMs: tr.trainMs,
    promoted: tr.promoted,
    accuracyPct: ev.accuracy,
    balancedAccuracyPct: ev.balancedAccuracy,
    macroF1Pct: ev.macroF1,
    confidentlyWrongPct: ev.confidentlyWrongRate,
    p50Us: ev.p50Us,
    p95Us: ev.p95Us,
  };
}

function main() {
  const d1 = runDomain1Security();
  const d2 = runDomain2TriageReference();
  const d3 = runDomain3IntentRouter();
  const receipt = {
    suite: "edge_three_domains",
    generated_at: new Date().toISOString(),
    zero_gpu: true,
    zero_python: true,
    domains: [d1, d2, d3],
    all_passed:
      d1.falseDenials === 0 &&
      d1.selfTrainPromoted === true &&
      d2.liveDoSmokePromoted === true &&
      d3.promoted === true &&
      d3.balancedAccuracyPct >= 90 &&
      d3.confidentlyWrongPct <= 5,
  };
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt, null, 2));
  if (!receipt.all_passed) process.exit(1);
}

main();
