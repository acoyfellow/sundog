import assert from "node:assert/strict";
import test from "node:test";
import { applySuggestedPatch, createS0SelfChecker } from "../kernel/s0_selfcheck.mjs";

const FREIGHT_NOTICE = {
  id: "notice-freight",
  source: "the site logistics notice",
  when: { description: /freight|delivery/i },
  require: { costCode: { value: "5850 Site Logistics", accept: ["5850"] } },
};

const line = (n, description, costCode, extra = {}) => ({
  type: "call",
  tool: "fill_line",
  target: `bill/line-${n}`,
  args: { description, costCode, ...extra },
});

const billChecker = (extra = {}) => createS0SelfChecker({
  rules: [FREIGHT_NOTICE],
  scope: { targets: ["bill"] },
  commitTools: ["post_bill"],
  invariants: [{ id: "tax-rate-set", on: "post_bill", requires: ["bill/taxRate"] }],
  ...extra,
});

const CLEAN_BILL = [
  { type: "call", tool: "read_notice", target: "bill/notices", args: {} },
  line(1, "Safety gloves", "5330 Safety & PPE"),
  line(2, "Impact driver", "5480 Small Tools"),
  line(3, "Lift rental", "5620 Equipment Rental"),
  line(4, "Hydraulic oil", "5710 Lubricants & Fluids"),
  line(5, "Freight to site", "5850 Site Logistics"),
  line(6, "Delivery surcharge", "5850"),
  { type: "call", tool: "set_tax", target: "bill/taxRate", value: "8.25" },
  { type: "call", tool: "post_bill", target: "bill", args: {} },
];

test("a write that contradicts a notice gets a one-field patch, and the patched write passes", () => {
  const checker = billChecker();
  const bad = line(7, "Freight to site", "5400 Freight-In", { quantity: 2 });
  const verdict = checker.observe(bad);
  assert.equal(verdict.verdict, "patch");
  assert.equal(verdict.code, "RULE_CONTRADICTION");
  assert.match(verdict.reason, /5400 Freight-In.*5850 Site Logistics/);
  assert.deepEqual(verdict.suggestedPatch.replace, [
    { field: "costCode", from: "5400 Freight-In", to: "5850 Site Logistics", ruleId: "notice-freight" },
  ]);
  const fixed = applySuggestedPatch(bad, verdict.suggestedPatch);
  assert.deepEqual(fixed.args, { description: "Freight to site", costCode: "5850 Site Logistics", quantity: 2 });
  assert.equal(bad.args.costCode, "5400 Freight-In");
  assert.equal(checker.observe(fixed).verdict, "ok");
});

test("a contradiction is caught while the field is still being typed", () => {
  const stream = (text) => {
    const checker = billChecker();
    return [...text].map((delta) => checker.observe({
      type: "token", callId: "c1", tool: "fill_line", args: { description: "Freight" }, field: "costCode", delta,
    }));
  };
  const bad = stream("5400 Freight-In");
  assert.equal(bad[0].verdict, "ok");
  assert.equal(bad[1].verdict, "patch", "54 can no longer become 5850");
  assert.equal(bad[1].suggestedPatch.replace[0].to, "5850 Site Logistics");
  assert.equal(stream("850")[0].verdict, "patch", "8 appears in 5850 but does not start it");
  assert.ok(stream("5850 Site Logistics").every((v) => v.verdict === "ok"));
});

test("line items inside one call are patched individually", () => {
  const checker = createS0SelfChecker({ rules: [{ ...FREIGHT_NOTICE, each: "lines" }] });
  const event = {
    tool: "write_bill",
    args: { lines: [{ description: "Gloves", costCode: "5330" }, { description: "Freight", costCode: "5400" }] },
  };
  const verdict = checker.observe(event);
  assert.equal(verdict.suggestedPatch.replace.length, 1);
  const fixed = applySuggestedPatch(event, verdict.suggestedPatch);
  assert.deepEqual(fixed.args.lines.map((l) => l.costCode), ["5330", "5850 Site Logistics"]);
});

test("a notice that arrives late flags the earlier write and blocks commit until it is rewritten", () => {
  const checker = billChecker({ rules: [], invariants: [] });
  assert.equal(checker.observe(line(7, "Freight", "5400 Freight-In")).verdict, "ok");
  const violations = checker.postNotice(FREIGHT_NOTICE);
  assert.deepEqual(violations.map((v) => v.target), ["bill/line-7"]);
  const blocked = checker.observe({ type: "commit", tool: "post_bill" });
  assert.equal(blocked.code, "UNRESOLVED_CONTRADICTION");
  checker.observe(line(7, "Freight", "5850 Site Logistics"));
  assert.equal(checker.observe({ type: "commit", tool: "post_bill" }).verdict, "ok");
});

test("rules that disagree halt instead of guessing, and supersedes resolves them", () => {
  const checker = billChecker();
  const newer = { id: "notice-2", when: { description: /freight/i }, require: { costCode: "5900 Yard" } };
  checker.postNotice(newer);
  assert.ok(checker.observe(line(1, "Freight", "5400")).findings.some((f) => f.code === "RULE_CONFLICT"));
  checker.postNotice({ ...newer, supersedes: "notice-freight" });
  assert.equal(checker.observe(line(1, "Freight", "5900 Yard")).verdict, "ok");
});

test("a rule whose condition cannot be read is reported, not silently passed", () => {
  const verdict = billChecker().observe({ tool: "fill_line", args: { costCode: "5400 Freight-In" } });
  assert.equal(verdict.verdict, "ok");
  assert.equal(verdict.checked, 0);
  assert.deepEqual(verdict.undetermined, ["notice-freight"]);
});

test("oscillation halts on repeated step-backs, while one undo is allowed", () => {
  const checker = createS0SelfChecker();
  const write = (value) => checker.observe({ tool: "set_field", target: "bill/line-1/qty", value }).verdict;
  assert.deepEqual(["1", "2", "1"].map(write), ["ok", "ok", "ok"]);
  assert.equal(write("2"), "halt");
});

test("oscillation is tracked per target", () => {
  const checker = createS0SelfChecker();
  for (let i = 0; i < 40; i += 1) {
    const verdict = checker.observe({ tool: "set_field", target: `line-${i}`, value: i % 2 ? "5850" : "5330" });
    assert.equal(verdict.verdict, "ok");
  }
});

test("runaway loops halt, while polling and changing results do not", () => {
  const same = createS0SelfChecker();
  const outputs = [1, 2, 3].map(() => same.observe({ type: "result", tool: "bash", args: { command: "npm test" }, output: "1 failed" }));
  assert.deepEqual(outputs.map((v) => v.verdict), ["ok", "ok", "halt"]);

  const blind = createS0SelfChecker({ repeatLimit: 4 });
  const calls = [1, 2, 3, 4].map(() => blind.observe({ tool: "bash", args: { command: "npm test" } }).verdict);
  assert.deepEqual(calls, ["ok", "ok", "ok", "halt"]);

  const fine = createS0SelfChecker({ pollTools: ["job_status"], repeatLimit: 3 });
  for (let i = 0; i < 10; i += 1) {
    assert.equal(fine.observe({ tool: "job_status", args: { id: 1 } }).verdict, "ok");
    assert.equal(fine.observe({ type: "result", tool: "job_status", args: { id: 1 }, output: "pending" }).verdict, "ok");
  }
  for (let i = 0; i < 10; i += 1) {
    assert.equal(fine.observe({ tool: "bash", args: { command: "npm test" } }).verdict, "ok");
    assert.equal(fine.observe({ type: "result", tool: "bash", args: { command: "npm test" }, output: `${i} failed` }).verdict, "ok");
  }
});

test("scope: outside writes halt at once, outside reads halt only past maxDrift", () => {
  const make = () => createS0SelfChecker({ scope: { targets: ["src"] }, maxDrift: 0.5, windowSize: 4 });
  for (const target of ["src/../secrets.env", "srcfoo/a.js", "../src/a.js"]) {
    assert.equal(make().observe({ tool: "write_file", target, value: "x" }).code, "OUT_OF_SCOPE_WRITE", target);
  }
  assert.equal(make().observe({ tool: "write_file", target: "./src/a.js", value: "x" }).verdict, "ok");
  const checker = make();
  const codes = ["src/a", "docs/a", "src/b", "docs/b", "docs/c"].map((target) => checker.observe({ tool: "read_file", target }).code);
  assert.deepEqual(codes, [null, null, null, null, "SCOPE_DRIFT"]);
});

test("stale and deleted targets halt", () => {
  const checker = createS0SelfChecker();
  checker.observe({ type: "observation", target: "a.js", version: "v2" });
  assert.equal(checker.observe({ tool: "write_file", target: "a.js", value: "x", baseVersion: "v1" }).code, "STALE_TARGET");
  assert.equal(checker.observe({ tool: "write_file", target: "a.js", value: "x", baseVersion: "v2" }).verdict, "ok");
  checker.observe({ type: "observation", target: "a.js", gone: true });
  assert.equal(checker.observe({ tool: "write_file", target: "a.js", value: "y" }).code, "STALE_TARGET");
});

test("commit halts on a missing invariant, an ignored patch, or a check that throws", () => {
  const missing = billChecker();
  assert.equal(missing.observe({ tool: "post_bill" }).code, "PRECOMMIT_MISS");

  const ignored = billChecker({ invariants: [] });
  ignored.observe(line(7, "Freight", "5400 Freight-In"));
  assert.equal(ignored.observe({ tool: "post_bill" }).code, "UNRESOLVED_CONTRADICTION");

  const broken = billChecker({ invariants: [{ id: "boom", check: () => { throw new Error("bad"); } }] });
  assert.match(broken.observe({ type: "commit" }).reason, /check threw: bad/);
});

test("an async scorer never delays the verdict and arrives as an advisory", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const advisories = [];
  const checker = createS0SelfChecker({
    maxPending: 1,
    scorer: () => gate.then(() => ({ verdict: "halt", confidence: 0.8, reason: "off goal" })),
    onAdvisory: (a) => advisories.push(a),
  });
  assert.equal(checker.observe({ tool: "bash", args: { command: "ls" } }).verdict, "ok");
  checker.observe({ tool: "bash", args: { command: "pwd" } });
  assert.equal(advisories.length, 0);
  release();
  await checker.settled();
  assert.equal(advisories.length, 1);
  assert.equal(advisories[0].stepsBehind, 1);
  assert.equal(checker.telemetry().counts.scorerDropped, 1);
});

test("a failing scorer is counted and leaves verdicts alone", async () => {
  const checker = createS0SelfChecker({ rules: [FREIGHT_NOTICE], scorer: () => { throw new Error("offline"); } });
  assert.equal(checker.observe(line(1, "Freight", "5400")).verdict, "patch");
  await checker.settled();
  assert.equal(checker.telemetry().counts.scorerErrors, 1);
});

test("telemetry keeps the newest events and holds no argument values", () => {
  const checker = createS0SelfChecker({ telemetrySize: 4 });
  for (let i = 0; i < 10; i += 1) checker.observe({ tool: "bash", args: { command: `echo secret-${i}` } });
  const live = checker.telemetry();
  assert.deepEqual(live.events.map((e) => e.seq), [7, 8, 9, 10]);
  assert.equal(live.overwritten, 6);
  assert.ok(!JSON.stringify(live).includes("secret"));
});

test("bad configuration and unknown events are rejected", () => {
  assert.throws(() => createS0SelfChecker({ maxDrift: 2 }), /maxDrift/);
  assert.throws(() => createS0SelfChecker({ windowSize: 0 }), /windowSize/);
  assert.throws(() => createS0SelfChecker({ rules: [{ id: "x" }] }), /require or forbid/);
  assert.throws(() => createS0SelfChecker().observe({ type: "wat" }), /unknown event type/);
});

test("clean runs raise no flags", () => {
  let events = 0;
  const flagged = [];
  const run = (checker, list) => {
    for (const event of list) {
      events += 1;
      const verdict = checker.observe(event);
      if (verdict.verdict !== "ok") flagged.push({ event, reason: verdict.reason });
    }
  };
  for (let i = 0; i < 100; i += 1) run(billChecker(), CLEAN_BILL);
  run(createS0SelfChecker({ scope: { targets: ["src", "test"] } }), [
    { tool: "read_file", target: "src/a.js" },
    { tool: "edit_file", target: "src/a.js", oldText: "let a", newText: "const a" },
    { tool: "edit_file", target: "src/a.js", oldText: "let b", newText: "const b" },
    { type: "result", tool: "bash", args: { command: "npm test" }, output: "2 failed" },
    { tool: "edit_file", target: "src/a.js", oldText: "const b", newText: "let b" },
    { type: "result", tool: "bash", args: { command: "npm test" }, output: "0 failed" },
    { tool: "read_file", target: "README.md" },
    { tool: "write_file", target: "test/a.test.js", value: "ok" },
    { type: "commit", tool: "git_commit" },
  ]);
  assert.equal(events, 909);
  assert.deepEqual(flagged, []);
});

test("per-event checks stay under 1 ms at p99 with 50 rules and mixed events", (t) => {
  const rules = Array.from({ length: 49 }, (_, i) => ({
    id: `r${i}`, when: { description: new RegExp(`item-${i}\\b`) }, require: { costCode: `${6000 + i}` },
  }));
  const times = [];
  for (let run = 0; run < 1000; run += 1) {
    const checker = billChecker({ rules: [FREIGHT_NOTICE, ...rules] });
    const events = [
      ...CLEAN_BILL,
      line(7, "Freight to site", "5400 Freight-In"),
      { type: "token", callId: "c", field: "costCode", delta: "54", args: { description: "Freight" } },
    ];
    for (const event of events) {
      const startedAt = performance.now();
      checker.observe(event);
      times.push(performance.now() - startedAt);
    }
  }
  times.sort((a, b) => a - b);
  const at = (q) => times[Math.ceil(q * times.length) - 1];
  t.diagnostic(`S0_LATENCY events=${times.length} p50=${at(0.5).toFixed(4)}ms p99=${at(0.99).toFixed(4)}ms max=${at(1).toFixed(3)}ms over1ms=${times.filter((x) => x >= 1).length}`);
  assert.ok(at(0.99) < 1, `p99 was ${at(0.99)} ms`);
});

test("a 1 MB file write is still checked in under 1 ms at the median", (t) => {
  const checker = createS0SelfChecker();
  const times = [];
  for (let i = 0; i < 200; i += 1) {
    const content = Buffer.from(`${"x".repeat(63)}\n`.repeat(16384) + i).toString();
    const verdict = checker.observe({ tool: "write_file", target: `f${i % 5}`, args: { content } });
    assert.equal(verdict.verdict, "ok");
    times.push(verdict.latencyMs);
  }
  times.sort((a, b) => a - b);
  t.diagnostic(`S0_LATENCY_1MB p50=${times[99].toFixed(4)}ms p99=${times[197].toFixed(4)}ms max=${times[199].toFixed(3)}ms`);
  assert.ok(times[99] < 1);
});
