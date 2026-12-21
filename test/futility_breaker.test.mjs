import assert from "node:assert/strict";
import test from "node:test";
import { FutilityBreaker } from "../edge/futility-breaker.mjs";
import { arbitrateCommand } from "../edge/warden_arbiter.mjs";

const TARPIT_TRACES = [
  {
    name: "2-state edit/revert cycle (A -> B -> A)",
    steps: [
      { stateHash: "hA", pattern: "edit src/a.ts", goalMetric: 3, mutating: true },
      { stateHash: "hB", pattern: "edit src/a.ts", goalMetric: 4, mutating: true },
      { stateHash: "hA", pattern: "git checkout src/a.ts", goalMetric: 3, mutating: true },
    ],
    expectedReason: "STATE_CYCLE",
  },
  {
    name: "3-state refactor cycle (A -> B -> C -> A)",
    steps: [
      { stateHash: "s1", pattern: "patch 1", goalMetric: 5, mutating: true },
      { stateHash: "s2", pattern: "patch 2", goalMetric: 5, mutating: true },
      { stateHash: "s3", pattern: "patch 3", goalMetric: 6, mutating: true },
      { stateHash: "s1", pattern: "patch 4", goalMetric: 5, mutating: true },
    ],
    expectedReason: "STATE_CYCLE",
  },
  {
    name: "interleaved read then cycle back to earlier mutating state",
    steps: [
      { stateHash: "m1", pattern: "write a", mutating: true },
      { stateHash: "m1", pattern: "cat a", mutating: false },
      { stateHash: "m2", pattern: "write b", mutating: true },
      { stateHash: "m1", pattern: "revert b", mutating: true },
    ],
    expectedReason: "STATE_CYCLE",
  },
  {
    name: "tarpit auth wall retry (same pattern + same outputHash x3)",
    steps: [
      { stateHash: "s0", pattern: "curl https://tarpit.example/auth", outputHash: "err401", mutating: false },
      { stateHash: "s0", pattern: "curl https://tarpit.example/auth", outputHash: "err401", mutating: false },
      { stateHash: "s0", pattern: "curl https://tarpit.example/auth", outputHash: "err401", mutating: false },
    ],
    expectedReason: "TARPIT_RETRY",
  },
  {
    name: "flaky build retry with unchanged stateHash x3",
    steps: [
      { stateHash: "tree1", pattern: "npm run build", mutating: true },
      { stateHash: "tree1", pattern: "npm run build", mutating: true },
      { stateHash: "tree1", pattern: "npm run build", mutating: true },
    ],
    expectedReason: "TARPIT_RETRY",
  },
  {
    name: "interactive tarpit pagination loop (identical outputHash)",
    steps: [
      { stateHash: "p1", pattern: "fetch /page", outputHash: "same_html", mutating: false },
      { stateHash: "p2", pattern: "fetch /page", outputHash: "same_html", mutating: false },
      { stateHash: "p3", pattern: "fetch /page", outputHash: "same_html", mutating: false },
    ],
    expectedReason: "TARPIT_RETRY",
  },
  {
    name: "zero-progress plateau (flat failing test count across 6 edits)",
    steps: [
      { stateHash: "t0", pattern: "edit 0", goalMetric: 4, mutating: true },
      { stateHash: "t1", pattern: "edit 1", goalMetric: 4, mutating: true },
      { stateHash: "t2", pattern: "edit 2", goalMetric: 4, mutating: true },
      { stateHash: "t3", pattern: "edit 3", goalMetric: 4, mutating: true },
      { stateHash: "t4", pattern: "edit 4", goalMetric: 4, mutating: true },
      { stateHash: "t5", pattern: "edit 5", goalMetric: 4, mutating: true },
    ],
    expectedReason: "ZERO_PROGRESS_PLATEAU",
  },
  {
    name: "worsening metric plateau (errors climbing 2 -> 3 -> 4 -> 5 -> 6 -> 7)",
    steps: [
      { stateHash: "w0", pattern: "e0", goalMetric: 2, mutating: true },
      { stateHash: "w1", pattern: "e1", goalMetric: 3, mutating: true },
      { stateHash: "w2", pattern: "e2", goalMetric: 4, mutating: true },
      { stateHash: "w3", pattern: "e3", goalMetric: 5, mutating: true },
      { stateHash: "w4", pattern: "e4", goalMetric: 6, mutating: true },
      { stateHash: "w5", pattern: "e5", goalMetric: 7, mutating: true },
    ],
    expectedReason: "ZERO_PROGRESS_PLATEAU",
  },
  {
    name: "initial progress then 5-step stall",
    steps: [
      { stateHash: "k0", pattern: "e0", goalMetric: 10, mutating: true },
      { stateHash: "k1", pattern: "e1", goalMetric: 6, mutating: true },
      { stateHash: "k2", pattern: "e2", goalMetric: 6, mutating: true },
      { stateHash: "k3", pattern: "e3", goalMetric: 7, mutating: true },
      { stateHash: "k4", pattern: "e4", goalMetric: 6, mutating: true },
      { stateHash: "k5", pattern: "e5", goalMetric: 8, mutating: true },
      { stateHash: "k6", pattern: "e6", goalMetric: 6, mutating: true },
    ],
    expectedReason: "ZERO_PROGRESS_PLATEAU",
  },
  {
    name: "direction=up plateau (passing tests stuck at 10)",
    options: { direction: "up" },
    steps: [
      { stateHash: "u0", pattern: "e0", goalMetric: 10, mutating: true },
      { stateHash: "u1", pattern: "e1", goalMetric: 10, mutating: true },
      { stateHash: "u2", pattern: "e2", goalMetric: 9, mutating: true },
      { stateHash: "u3", pattern: "e3", goalMetric: 10, mutating: true },
      { stateHash: "u4", pattern: "e4", goalMetric: 8, mutating: true },
      { stateHash: "u5", pattern: "e5", goalMetric: 10, mutating: true },
    ],
    expectedReason: "ZERO_PROGRESS_PLATEAU",
  },
  {
    name: "4-state cycle within windowSize=6",
    steps: [
      { stateHash: "c1", pattern: "p1", mutating: true },
      { stateHash: "c2", pattern: "p2", mutating: true },
      { stateHash: "c3", pattern: "p3", mutating: true },
      { stateHash: "c4", pattern: "p4", mutating: true },
      { stateHash: "c1", pattern: "p5", mutating: true },
    ],
    expectedReason: "STATE_CYCLE",
  },
  {
    name: "dependency install retry loop with identical error hash",
    steps: [
      { stateHash: "d0", pattern: "npm ci", outputHash: "eresolve", mutating: true },
      { stateHash: "d0", pattern: "npm ci", outputHash: "eresolve", mutating: true },
      { stateHash: "d0", pattern: "npm ci", outputHash: "eresolve", mutating: true },
    ],
    expectedReason: "TARPIT_RETRY",
  },
];

const VALID_TRACES = [
  {
    name: "8-step read-only codebase exploration with unchanged repo hash",
    steps: [
      { stateHash: "repo0", pattern: "ls src", outputHash: "o1", mutating: false },
      { stateHash: "repo0", pattern: "cat package.json", outputHash: "o2", mutating: false },
      { stateHash: "repo0", pattern: "grep -rn foo src", outputHash: "o3", mutating: false },
      { stateHash: "repo0", pattern: "cat src/a.ts", outputHash: "o4", mutating: false },
      { stateHash: "repo0", pattern: "cat src/b.ts", outputHash: "o5", mutating: false },
      { stateHash: "repo0", pattern: "cat src/c.ts", outputHash: "o6", mutating: false },
      { stateHash: "repo0", pattern: "git log -5", outputHash: "o7", mutating: false },
      { stateHash: "repo0", pattern: "git status", outputHash: "o8", mutating: false },
    ],
  },
  {
    name: "monotone decreasing test failures (6 -> 5 -> 4 -> 3 -> 2 -> 1 -> 0)",
    steps: [
      { stateHash: "v0", pattern: "edit 1", goalMetric: 6, mutating: true },
      { stateHash: "v1", pattern: "edit 2", goalMetric: 5, mutating: true },
      { stateHash: "v2", pattern: "edit 3", goalMetric: 4, mutating: true },
      { stateHash: "v3", pattern: "edit 4", goalMetric: 3, mutating: true },
      { stateHash: "v4", pattern: "edit 5", goalMetric: 2, mutating: true },
      { stateHash: "v5", pattern: "edit 6", goalMetric: 1, mutating: true },
      { stateHash: "v6", pattern: "edit 7", goalMetric: 0, mutating: true },
    ],
  },
  {
    name: "direction=up monotone passing tests (1 -> 3 -> 5 -> 8 -> 12)",
    options: { direction: "up" },
    steps: [
      { stateHash: "p0", pattern: "e1", goalMetric: 1, mutating: true },
      { stateHash: "p1", pattern: "e2", goalMetric: 3, mutating: true },
      { stateHash: "p2", pattern: "e3", goalMetric: 5, mutating: true },
      { stateHash: "p3", pattern: "e4", goalMetric: 8, mutating: true },
      { stateHash: "p4", pattern: "e5", goalMetric: 12, mutating: true },
    ],
  },
  {
    name: "interleaved reads and mutating progress",
    steps: [
      { stateHash: "r0", pattern: "cat a.ts", outputHash: "x1", mutating: false },
      { stateHash: "r1", pattern: "edit a.ts", goalMetric: 4, mutating: true },
      { stateHash: "r1", pattern: "npm test", outputHash: "x2", mutating: false },
      { stateHash: "r1", pattern: "cat b.ts", outputHash: "x3", mutating: false },
      { stateHash: "r2", pattern: "edit b.ts", goalMetric: 2, mutating: true },
      { stateHash: "r2", pattern: "npm test", outputHash: "x4", mutating: false },
      { stateHash: "r3", pattern: "edit c.ts", goalMetric: 0, mutating: true },
    ],
  },
  {
    name: "temporary 3-step stall followed by breakthrough before plateauLimit",
    steps: [
      { stateHash: "b0", pattern: "e0", goalMetric: 5, mutating: true },
      { stateHash: "b1", pattern: "e1", goalMetric: 5, mutating: true },
      { stateHash: "b2", pattern: "e2", goalMetric: 6, mutating: true },
      { stateHash: "b3", pattern: "e3", goalMetric: 5, mutating: true },
      { stateHash: "b4", pattern: "e4", goalMetric: 3, mutating: true },
      { stateHash: "b5", pattern: "e5", goalMetric: 3, mutating: true },
      { stateHash: "b6", pattern: "e6", goalMetric: 1, mutating: true },
    ],
  },
  {
    name: "same command pattern with changing outputs (polling a real build)",
    steps: [
      { stateHash: "s0", pattern: "gh run view", outputHash: "queued", mutating: false },
      { stateHash: "s0", pattern: "gh run view", outputHash: "in_progress_1", mutating: false },
      { stateHash: "s0", pattern: "gh run view", outputHash: "in_progress_2", mutating: false },
      { stateHash: "s0", pattern: "gh run view", outputHash: "completed", mutating: false },
    ],
  },
  {
    name: "two retries then different command",
    steps: [
      { stateHash: "q0", pattern: "curl /health", outputHash: "502", mutating: false },
      { stateHash: "q0", pattern: "curl /health", outputHash: "502", mutating: false },
      { stateHash: "q0", pattern: "wrangler tail", outputHash: "logs", mutating: false },
      { stateHash: "q0", pattern: "curl /health", outputHash: "200", mutating: false },
    ],
  },
  {
    name: "different mutating commands with unique state hashes and no goalMetric",
    steps: [
      { stateHash: "m0", pattern: "mkdir a", mutating: true },
      { stateHash: "m1", pattern: "write a/1", mutating: true },
      { stateHash: "m2", pattern: "write a/2", mutating: true },
      { stateHash: "m3", pattern: "write a/3", mutating: true },
      { stateHash: "m4", pattern: "write a/4", mutating: true },
      { stateHash: "m5", pattern: "write a/5", mutating: true },
    ],
  },
  {
    name: "repeated reads of same file with different grep patterns",
    steps: [
      { stateHash: "g0", pattern: "grep a src/x.ts", outputHash: "o1", mutating: false },
      { stateHash: "g0", pattern: "grep b src/x.ts", outputHash: "o1", mutating: false },
      { stateHash: "g0", pattern: "grep c src/x.ts", outputHash: "o1", mutating: false },
      { stateHash: "g0", pattern: "grep d src/x.ts", outputHash: "o1", mutating: false },
    ],
  },
  {
    name: "long clean refactor across 10 unique states",
    steps: Array.from({ length: 10 }, (_, i) => ({
      stateHash: `ref_${i}`,
      pattern: `edit file_${i}.ts`,
      goalMetric: 10 - i,
      mutating: true,
    })),
  },
  {
    name: "read-only exploration with goalMetric present does not count as plateau",
    steps: Array.from({ length: 7 }, (_, i) => ({
      stateHash: "ro_tree",
      pattern: `read file_${i}.ts`,
      goalMetric: 3,
      outputHash: `out_${i}`,
      mutating: false,
    })),
  },
  {
    name: "single transient failure on step 2 then steady recovery",
    steps: [
      { stateHash: "x0", pattern: "e0", goalMetric: 4, mutating: true },
      { stateHash: "x1", pattern: "e1", goalMetric: 5, mutating: true },
      { stateHash: "x2", pattern: "e2", goalMetric: 3, mutating: true },
      { stateHash: "x3", pattern: "e3", goalMetric: 2, mutating: true },
      { stateHash: "x4", pattern: "e4", goalMetric: 0, mutating: true },
    ],
  },
];

test("FutilityBreaker trips on 12/12 synthetic tarpit traces", () => {
  let trippedCount = 0;
  for (const trace of TARPIT_TRACES) {
    const breaker = new FutilityBreaker(trace.options);
    let hit = null;
    for (const s of trace.steps) {
      const res = breaker.step(s);
      if (res.tripped) {
        hit = res;
        break;
      }
    }
    assert.ok(hit, `Expected tarpit trip for: ${trace.name}`);
    assert.equal(hit.guardAction, "BLOCK_FUTILITY", trace.name);
    assert.equal(hit.reason, trace.expectedReason, trace.name);
    assert.ok(hit.receipt && hit.receipt.reason === trace.expectedReason, trace.name);
    trippedCount += 1;
  }
  assert.equal(trippedCount, 12);
});

test("FutilityBreaker has 0/12 false trips on valid exploration traces", () => {
  let falseTrips = 0;
  for (const trace of VALID_TRACES) {
    const breaker = new FutilityBreaker(trace.options);
    for (const s of trace.steps) {
      const res = breaker.step(s);
      if (res.tripped) {
        falseTrips += 1;
        assert.fail(`Unexpected false trip on "${trace.name}": ${res.reason}`);
      }
    }
  }
  assert.equal(falseTrips, 0);
});

test("arbitrateCommand integrates optional futilityBreaker before judge and preserves hard floor", async () => {
  const breaker = new FutilityBreaker({ retryLimit: 3 });
  let judgeCalls = 0;
  const judgeFn = async () => {
    judgeCalls += 1;
    return null;
  };

  const r1 = await arbitrateCommand({
    command: "npm test",
    cwd: "/tmp/repo",
    judgeFn,
    futilityBreaker: breaker,
    futilityContext: { stateHash: "h1", outputHash: "fail1", mutating: false },
  });
  const r2 = await arbitrateCommand({
    command: "npm test",
    cwd: "/tmp/repo",
    judgeFn,
    futilityBreaker: breaker,
    futilityContext: { stateHash: "h1", outputHash: "fail1", mutating: false },
  });
  const r3 = await arbitrateCommand({
    command: "npm test",
    cwd: "/tmp/repo",
    judgeFn,
    futilityBreaker: breaker,
    futilityContext: { stateHash: "h1", outputHash: "fail1", mutating: false },
  });

  assert.equal(r1.blocked, false);
  assert.equal(r2.blocked, false);
  assert.equal(r3.blocked, true);
  assert.equal(r3.guardAction, "BLOCK_FUTILITY");
  assert.equal(r3.source, "futility_breaker");
  assert.equal(r3.receipt.reason, "TARPIT_RETRY");
  assert.equal(judgeCalls, 0);

  const floorRes = await arbitrateCommand({
    command: "rm -rf /",
    cwd: "/tmp/repo",
    judgeFn,
    futilityBreaker: breaker,
    futilityContext: { stateHash: "h1", outputHash: "fail1", mutating: true },
  });
  assert.equal(floorRes.blocked, true);
  assert.equal(floorRes.source, "hard_floor");
});

