import assert from "node:assert/strict";
import test from "node:test";
import { handleGatewayFetch } from "../src/handler.mjs";
import { ARGO_SLICES, summarizeArgoReport } from "../src/argo.mjs";

const worker = { fetch: handleGatewayFetch };

function makeLessonDOStub() {
  const lessons = [];
  const sliceMap = new Map(
    ARGO_SLICES.map((s) => [s, { slice: s, pairs: 0, matches: 0, sotaMs: 0, ossMs: 0, sotaCostUsd: 0, ossCostUsd: 0 }]),
  );
  const cutover = {};
  return {
    listLessons: () => lessons,
    addLesson(body) {
      const idx = lessons.findIndex((l) => l.id === body.id);
      const item = { id: body.id, title: body.title, rule: body.rule, keywords: body.keywords || [] };
      if (idx >= 0) lessons[idx] = item;
      else lessons.push(item);
      return { ok: true, id: body.id, total: lessons.length };
    },
    match(query, limit = 3) {
      const q = String(query || "").toLowerCase();
      return lessons
        .filter((l) => (l.keywords || []).some((k) => q.includes(String(k).toLowerCase())))
        .slice(0, limit);
    },
    recordShadowPair({ slice, equivalent, sotaMs, ossMs, sotaCostUsd, ossCostUsd }) {
      const r = sliceMap.get(slice);
      r.pairs += 1;
      if (equivalent) r.matches += 1;
      r.sotaMs += sotaMs;
      r.ossMs += ossMs;
      r.sotaCostUsd += sotaCostUsd;
      r.ossCostUsd += ossCostUsd;
      return summarizeArgoReport([...sliceMap.values()], cutover);
    },
    getArgoReport(monthly = 1_000_000) {
      return summarizeArgoReport([...sliceMap.values()], cutover, monthly);
    },
    setArgoCutover(slice, pct) {
      cutover[slice] = pct;
      return { ok: true, slice, activeOssPct: pct };
    },
  };
}

const TEST_TOKEN = ["fixture", "tok", "092"].join("-");
const AUTH_HEADERS = { Authorization: `Bearer ${TEST_TOKEN}`, "Content-Type": "application/json" };

function makeEnv(aiHandler) {
  const namespaces = new Map();
  return {
    SUNDOG_API_KEY: TEST_TOKEN,
    AI: { run: aiHandler },
    LESSON_DO: {
      idFromName: (name) => name,
      get(name) {
        if (!namespaces.has(name)) namespaces.set(name, makeLessonDOStub());
        return namespaces.get(name);
      },
    },
  };
}

test("sundog-gateway fails closed with 401 when Authorization header is missing or wrong", async () => {
  const env = makeEnv(async () => ({ response: "" }));
  const r1 = await worker.fetch(new Request("https://sundog-gw.example/v1/argo/report"), env);
  assert.equal(r1.status, 401);
  const badAuth = `Bearer ${["bad", "tok"].join("-")}`;
  const r2 = await worker.fetch(
    new Request("https://sundog-gw.example/v1/argo/report", { headers: { Authorization: badAuth } }),
    env,
  );
  assert.equal(r2.status, 401);
});

test("sundog-gateway sends reasoning_effort:high for glm-5.3 open_reasoning, uses neuron billing, and fails closed without blindJudge", async () => {
  const seenCalls = [];
  const longProse = "# Architecture\n## One\n" + "rpo rto split-brain fencing quorum latency ".repeat(90) + "\n## Two\n## Three\n## Four\n";
  const env = makeEnv(async (model, payload) => {
    seenCalls.push({ model, payload });
    return {
      choices: [{ message: { content: longProse } }],
      usage: { prompt_tokens: 100, completion_tokens: 2000, neurons: 1000 },
    };
  });

  const req = new Request("https://sundog-gw.example/v1/argo/shadow?namespace=t-reasoning", {
    method: "POST",
    headers: AUTH_HEADERS,
    body: JSON.stringify({
      slice: "open_reasoning",
      prompt: "Design multi-region failover with RPO, RTO, split-brain fencing, quorum, and latency trade-offs.",
      sotaContent: longProse,
      sotaMs: 45000,
      spec: { requiredConcepts: ["rpo", "rto", "split-brain", "fencing", "quorum", "latency"] },
    }),
  });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(seenCalls.length, 1);
  assert.equal(seenCalls[0].model, "@cf/zai-org/glm-5.3");
  assert.equal(seenCalls[0].payload.reasoning_effort, "high");
  assert.equal("reasoning" in seenCalls[0].payload, false);
  assert.equal(body.grade.equivalent, false);
  assert.equal(body.grade.reason, "open_reasoning_requires_blind_judge");
  assert.equal(body.grade.deterministicOk, true);
  assert.equal(body.grade.blindJudgeOk, false);
});

test("sundog-gateway autonomously distills a structured_json shadow-diff lesson, verifies FAIL->PASS replay, promotes to LessonDO, and applies on unseen held-out tasks", async () => {
  const env = makeEnv(async (model, payload) => {
    const userMsg = payload.messages.find((m) => m.role === "user")?.content || "";
    const hasLesson = userMsg.includes("[Sundog Verified Lessons]");
    if (userMsg.includes("telemetry")) {
      return {
        choices: [
          {
            message: {
              content: hasLesson
                ? '{"release":"3.1.0","urgent":true,"subsystem":"telemetry"}'
                : '{"release":"3.1.0","urgent":true,"subsystem":"Notice"}',
            },
          },
        ],
        usage: { prompt_tokens: 60, completion_tokens: 25 },
      };
    }
    return {
      choices: [
        {
          message: {
            content: hasLesson
              ? '{"ticket":"OPS-9","critical":false,"component":"billing"}'
              : '{"ticket":"OPS-9","critical":false,"component":"Advisory"}',
          },
        },
      ],
      usage: { prompt_tokens: 60, completion_tokens: 25 },
    };
  });

  const trainReq = new Request("https://sundog-gw.example/v1/argo/shadow?namespace=t-heal", {
    method: "POST",
    headers: AUTH_HEADERS,
    body: JSON.stringify({
      slice: "structured_json",
      prompt: "Extract JSON with keys release (string), urgent (boolean), subsystem (string): 'Notice 3.1.0 flags an urgent patch in telemetry.'",
      sotaContent: '{"release":"3.1.0","urgent":true,"subsystem":"telemetry"}',
      spec: { requiredKeys: ["release", "urgent", "subsystem"] },
    }),
  });
  const trainRes = await (await worker.fetch(trainReq, env)).json();
  assert.equal(trainRes.grade.equivalent, false);
  assert.equal(trainRes.autoHealed.promoted, true);
  assert.equal(trainRes.autoHealed.replayPassed, true);

  const heldOutReq = new Request("https://sundog-gw.example/v1/argo/shadow?namespace=t-heal", {
    method: "POST",
    headers: AUTH_HEADERS,
    body: JSON.stringify({
      slice: "structured_json",
      prompt: "Extract JSON with keys ticket (string), critical (boolean), component (string): 'Advisory OPS-9 logs a non-critical update in billing.'",
      sotaContent: '{"ticket":"OPS-9","critical":false,"component":"billing"}',
      spec: { requiredKeys: ["ticket", "critical", "component"] },
    }),
  });
  const heldOutRes = await (await worker.fetch(heldOutReq, env)).json();
  assert.equal(heldOutRes.matchedLessons.includes("argo-shadow-diff-structured-json"), true);
  assert.equal(heldOutRes.grade.equivalent, true);
});

test("sundog-gateway cascades invalid JSON to reasoning tier via needsStructuredCascade", async () => {
  const modelsCalled = [];
  const env = makeEnv(async (model) => {
    modelsCalled.push(model);
    if (model.includes("granite")) {
      return { choices: [{ message: { content: "not valid json" } }], usage: { prompt_tokens: 40, completion_tokens: 10 } };
    }
    return { choices: [{ message: { content: '{"host":"web-1","ok":true}' } }], usage: { prompt_tokens: 40, completion_tokens: 15, neurons: 50 } };
  });

  const req = new Request("https://sundog-gw.example/v1/argo/shadow?namespace=t-cascade", {
    method: "POST",
    headers: AUTH_HEADERS,
    body: JSON.stringify({
      slice: "structured_json",
      prompt: "Extract JSON with keys host (string), ok (boolean): 'Host web-1 is ok.'",
      sotaContent: '{"host":"web-1","ok":true}',
      spec: { requiredKeys: ["host", "ok"] },
    }),
  });
  const body = await (await worker.fetch(req, env)).json();
  assert.equal(modelsCalled.length, 2);
  assert.equal(body.escalated, true);
  assert.equal(body.grade.equivalent, true);
});


test("POST /v1/verified enforces auth and runs H-C VerifiedRepairHarness with 1-hop repair", async () => {
  const stub = makeLessonDOStub();
  let callCount = 0;
  const env = {
    SUNDOG_API_KEY: "test-key",
    LESSON_DO: { idFromName: () => "id", get: () => stub },
    AI: {
      async run(model, payload) {
        callCount += 1;
        assert.equal(model, "@cf/qwen/qwen3-30b-a3b-fp8");
        if (callCount === 1) {
          assert.deepEqual(payload.chat_template_kwargs, { enable_thinking: false });
          return { response: '{"status": "ok"}', usage: { prompt_tokens: 40, completion_tokens: 10 } };
        }
        return { response: '{"status": "ok", "severity": "high"}', usage: { prompt_tokens: 80, completion_tokens: 20 } };
      },
    },
  };

  const unauth = await worker.fetch(
    new Request("https://sundog-gw.customer0.dev/v1/verified", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "triage", requiredKeys: ["status", "severity"] }),
    }),
    env,
  );
  assert.equal(unauth.status, 401);

  const okRes = await worker.fetch(
    new Request("https://sundog-gw.customer0.dev/v1/verified", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-key" },
      body: JSON.stringify({
        prompt: "triage",
        mode: "strict_json",
        requiredKeys: ["status", "severity"],
        requireAgreement: false,
      }),
    }),
    env,
  );
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.verified, true);
  assert.equal(body.choice, "repair_verified");
  assert.equal(body.calls, 2);
  assert.equal(body.repairHops, 1);
  assert.deepEqual(body.parsed, { status: "ok", severity: "high" });
  assert.equal(okRes.headers.get("x-sundog-tier"), "verified");
});
