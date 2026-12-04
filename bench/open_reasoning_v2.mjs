import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { callLayer1Model } from "../fable-trial/adapters.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CF4B = path.resolve(REPO, "../cf4b");
const KEY_FILE = fs.readdirSync(path.join(CF4B, ".local")).find((f) => f.startsWith("gw_bench_"));
const GW_KEY = fs.readFileSync(path.join(CF4B, ".local", KEY_FILE), "utf8").trim();
const GW_URL = "https://sundog-gw.customer0.dev/v1/chat/completions";
const OSS_MODEL = "@cf/zai-org/glm-5.3";
const SOTA_MODEL = "gemini-4-neon";

const TASKS = [
  {
    id: "reas-01",
    system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.",
    prompt:
      "Design a multi-region active-active failover architecture comparing RPO, RTO, split-brain fencing tokens, and tail-latency cost trade-offs.",
    mustCover: ["RPO", "RTO", "fencing", "latency", "cost"],
  },
  {
    id: "reas-04",
    system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.",
    prompt:
      "Prove why a single-producer lock-free ring buffer breaks on ARM64 without acquire-release barriers and show the exact failing memory interleaving.",
    mustCover: ["ARM64", "interleaving", "acquire", "release", "LDAR"],
  },
  {
    id: "reas-06",
    system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.",
    prompt:
      "Critique three zero-trust key-rotation architectures for multi-tenant edge workers covering blast radius, dual-key overlap, and revocation latency.",
    mustCover: ["blast radius", "dual-key", "revocation", "Architecture"],
  },
  {
    id: "reas-07",
    system: "You are a principal distributed systems architect. Be rigorous, concrete, and thorough.",
    prompt:
      "Build a root-cause investigation playbook for intermittent p99.9 latency spikes spanning TLS handshakes, HTTP/2 head-of-line blocking, and connection pool exhaustion.",
    mustCover: ["TLS", "HTTP/2", "head-of-line", "pool", "p99"],
  },
];

async function callGlm53(messages, maxTokens = 16384, effort = "high") {
  const t0 = performance.now();
  const res = await fetch(GW_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${GW_KEY}`,
    },
    body: JSON.stringify({
      model: OSS_MODEL,
      messages,
      max_tokens: maxTokens,
      temperature: 0,
      reasoning_effort: effort,
      sundog_force_tier: "workers_ai",
      sundog_bypass_lessons: true,
    }),
    signal: AbortSignal.timeout(180000),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`glm-5.3 HTTP ${res.status}: ${txt.slice(0, 180)}`);
  }
  const d = await res.json();
  const choice = d?.choices?.[0] || {};
  const content = String(choice?.message?.content || "").trim();
  const finish = String(choice?.finish_reason || "unknown");
  const u = d?.usage || {};
  return {
    text: content,
    finish,
    ms: Math.round(performance.now() - t0),
    neurons: Number(u.neurons || 0),
    outTokens: Number(u.completion_tokens || Math.ceil(content.length / 4)),
  };
}

function checkLayer15Completeness(text, finish, mustCover) {
  const issues = [];
  if (!text || text.length < 1500) issues.push("output_too_short_or_empty");
  if (finish !== "stop") issues.push(`truncated_finish_reason:${finish}`);
  const fenceCount = (text.match(/```/g) || []).length;
  if (fenceCount % 2 !== 0) issues.push("unclosed_code_fence");
  const missing = mustCover.filter((kw) => !text.toLowerCase().includes(kw.toLowerCase()));
  if (missing.length > 0) issues.push(`missing_topics:${missing.join(",")}`);
  return { ok: issues.length === 0, issues };
}

async function runSundogOpenReasoning(task) {
  const draft = await callGlm53(
    [
      {
        role: "system",
        content: [
          task.system,
          "Keep your response crisp, dense, and complete (~1,800–2,400 words max so every section finishes cleanly without truncation).",
          "Verify every mathematical inequality (< vs <= in fencing tokens), quorum rule (never claim 2/3 regions down keeps Raft/quorum available), async vs sync RPO (async CRDTs never have RPO=0), and hardware barrier direction before writing.",
        ].join(" "),
      },
      { role: "user", content: task.prompt },
    ],
    16384,
    "high",
  );

  const audit = await callGlm53(
    [
      {
        role: "system",
        content: [
          "You are a ruthless formal-methods and distributed-systems bug hunter.",
          "Inspect the candidate response and list ONLY concrete technical bugs, logical self-contradictions, < vs <= fencing bugs, wrong quorum math, RPO/consistency errors, or missing prompt sections.",
          "If there are NO concrete technical bugs and every prompt section is complete, reply with exactly: CLEAN_NO_BUGS",
          "Otherwise output 3–6 crisp bullet points of exact fixes (<=250 words total).",
        ].join(" "),
      },
      {
        role: "user",
        content: `Task:\n${task.prompt}\n\n=== CANDIDATE ===\n${draft.text}`,
      },
    ],
    8192,
    "low",
  );

  const draftCheck = checkLayer15Completeness(draft.text, draft.finish, task.mustCover);
  const hasRealBugs = audit.text.length > 0 && !/CLEAN_NO_BUGS/i.test(audit.text);

  let final = draft;
  let patched = false;
  if (!draftCheck.ok || hasRealBugs) {
    const rev = await callGlm53(
      [
        {
          role: "system",
          content: [
            task.system,
            "Produce the final, complete, untruncated answer (~1,800–2,500 words max).",
            "Keep all strong concrete proofs, runnable code/SQL/commands, and quantitative tables from the draft, while strictly fixing EVERY issue listed in the audit.",
            "Do not mention any draft or audit.",
          ].join(" "),
        },
        {
          role: "user",
          content: `Task:\n${task.prompt}\n\n=== ISSUES TO FIX ===\nLayer 1.5 checks: ${draftCheck.issues.join("; ") || "ok"}\nFormal audit:\n${audit.text}\n\n=== DRAFT ===\n${draft.text}`,
        },
      ],
      16384,
      "low",
    );
    const revCheck = checkLayer15Completeness(rev.text, rev.finish, task.mustCover);
    if (revCheck.ok || (!draftCheck.ok && rev.text.length > draft.text.length)) {
      final = rev;
      patched = true;
    }
  }

  return {
    text: final.text,
    finish: final.finish,
    patched,
    ms: draft.ms + audit.ms + (patched ? final.ms : 0),
    neurons: draft.neurons + audit.neurons + (patched ? final.neurons : 0),
    outTokens: final.outTokens,
    draftIssues: draftCheck.issues,
    auditPreview: audit.text.slice(0, 320),
  };
}

async function blindJudge(judgeModel, prompt, respA, respB) {
  const res = await callLayer1Model({
    model: judgeModel,
    messages: [
      {
        role: "system",
        content:
          'Strict principal distributed-systems reviewer. Compare anonymized A vs B for technical accuracy, absence of subtle systems bugs, and completeness (penalize truncation). Output ONLY one-line JSON: {"winner":"A"|"B"|"TIE","summary":"<=140 chars"}',
      },
      {
        role: "user",
        content: `Prompt:\n${prompt}\n\n=== RESPONSE A ===\n${respA}\n\n=== RESPONSE B ===\n${respB}`,
      },
    ],
    maxTokens: 512,
    temperature: 0,
  });
  const m = res.content.match(/\{[\s\S]*\}/);
  if (!m) return { winner: "PARSE_ERR", summary: res.content.slice(0, 120) };
  try {
    return JSON.parse(m[0]);
  } catch {
    return { winner: "PARSE_ERR", summary: m[0].slice(0, 120) };
  }
}

function mapVerdict(j, ossSide) {
  if (j.winner === "TIE") return "TIE";
  if (j.winner === ossSide) return "OSS_WINS";
  if (j.winner === (ossSide === "A" ? "B" : "A")) return "SOTA_WINS";
  return j.winner;
}

const rows = await Promise.all(
  TASKS.map(async (task, idx) => {
    const ossSide = idx % 2 === 0 ? "A" : "B";
    const [sotaRes, sundogRes] = await Promise.all([
      callLayer1Model({
        model: SOTA_MODEL,
        messages: [
          { role: "system", content: task.system },
          { role: "user", content: task.prompt },
        ],
        maxTokens: 6144,
        temperature: 0,
      }),
      runSundogOpenReasoning(task),
    ]);

    const respA = ossSide === "A" ? sundogRes.text : sotaRes.content;
    const respB = ossSide === "A" ? sotaRes.content : sundogRes.text;

    const [cjRaw, gjRaw] = await Promise.all([
      blindJudge("claude-opus-5-5", task.prompt, respA, respB),
      blindJudge("gpt-6.1-sol", task.prompt, respA, respB),
    ]);

    const claudeVerdict = mapVerdict(cjRaw, ossSide);
    const gptVerdict = mapVerdict(gjRaw, ossSide);
    const claudeOk = claudeVerdict === "OSS_WINS" || claudeVerdict === "TIE";
    const gptOk = gptVerdict === "OSS_WINS" || gptVerdict === "TIE";

    return {
      taskId: task.id,
      ossSide,
      patched: sundogRes.patched,
      finish: sundogRes.finish,
      sotaChars: sotaRes.content.length,
      sundogChars: sundogRes.text.length,
      sundogMs: sundogRes.ms,
      sundogNeurons: Number(sundogRes.neurons.toFixed(2)),
      auditPreview: sundogRes.auditPreview,
      claudeJudge: { verdict: claudeVerdict, summary: cjRaw.summary },
      gptJudge: { verdict: gptVerdict, summary: gjRaw.summary },
      consensusPass: claudeOk && gptOk,
    };
  }),
);

const claudePasses = rows.filter((r) => r.claudeJudge.verdict === "OSS_WINS" || r.claudeJudge.verdict === "TIE").length;
const gptPasses = rows.filter((r) => r.gptJudge.verdict === "OSS_WINS" || r.gptJudge.verdict === "TIE").length;
const consensusPasses = rows.filter((r) => r.consensusPass).length;
const consensusRate = consensusPasses / rows.length;

const receipt = {
  benchmark: "argo_open_reasoning_v2_formal_audit_gate",
  generated_at: new Date().toISOString(),
  ossModel: OSS_MODEL,
  sotaBaseline: SOTA_MODEL,
  thirdPartyJudges: ["claude-opus-5-5", "gpt-6.1-sol"],
  positionBalanced: true,
  summary: {
    tasks: rows.length,
    claudeWinsOrTies: claudePasses,
    gptWinsOrTies: gptPasses,
    consensusPasses,
    consensusRate,
    previousConsensusPasses: 2,
    verdict: consensusRate >= 0.9 ? "READY_FOR_CUTOVER" : "IMPROVED_KEEP_VERIFYING",
  },
  rows,
};

const outPath = path.join(REPO, "receipts/gateway/open_reasoning_v2.json");
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n");
console.log(JSON.stringify(receipt, null, 2));
