import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { buildWorkersAiPayload, estimateRequestCostUsd, OSS_MODELS } from "../gateway/src/argo.mjs";
import { VerifiedRepairHarness } from "../runtime/cascade.mjs";

test("Argo verified tier wires Qwen3-30B-A3B fp8 pricing and thinking toggle", () => {
  assert.equal(OSS_MODELS.verified, "@cf/qwen/qwen3-30b-a3b-fp8");

  const plain = buildWorkersAiPayload(OSS_MODELS.verified, [{ role: "user", content: "x" }], 256, 0, { thinking: false });
  assert.equal(plain.max_tokens, 256);
  assert.deepEqual(plain.chat_template_kwargs, { enable_thinking: false });
  assert.equal("reasoning" in plain, false);

  const think = buildWorkersAiPayload(OSS_MODELS.verified, [{ role: "user", content: "x" }], 512, 0, { thinking: true });
  assert.equal(think.max_tokens, 1100);
  assert.deepEqual(think.reasoning, { effort: "medium" });

  const usd = estimateRequestCostUsd(1_000_000, 1_000_000, "verified");
  assert.ok(Math.abs(usd - 0.391) < 1e-6);
});

test("VerifiedRepairHarness early-exits on plain_verified when requireAgreement is false", async () => {
  let calls = 0;
  const harness = new VerifiedRepairHarness({
    requireAgreement: false,
    callModel: async (_model, _input, opts) => {
      calls += 1;
      assert.equal(opts.thinking, false);
      return { content: '{"ok":true}' };
    },
    verify: (res) => ({ ok: JSON.parse(res.content).ok === true, canonical: "ok:true" }),
  });

  const out = await harness.run("return json");
  assert.equal(out.ok, true);
  assert.equal(out.choice, "plain_verified");
  assert.equal(out.calls, 1);
  assert.equal(out.repairHops, 0);
  assert.equal(calls, 1);
});

test("VerifiedRepairHarness reaches agree2of2 across plain + thinking passes", async () => {
  const seenThinking = [];
  const harness = new VerifiedRepairHarness({
    requireAgreement: true,
    callModel: async (_model, _input, opts) => {
      seenThinking.push(opts.thinking);
      return { content: "42" };
    },
    verify: (res) => ({ ok: res.content.trim() === "42", canonical: "42" }),
  });

  const out = await harness.run("6 * 7");
  assert.equal(out.ok, true);
  assert.equal(out.choice, "agree2of2");
  assert.equal(out.calls, 2);
  assert.equal(out.repairHops, 0);
  assert.deepEqual(seenThinking, [false, true]);
});

test("VerifiedRepairHarness executes bounded 1-hop traceback repair and enforces call caps", async () => {
  let seenRepairPrompt = "";
  const harness = new VerifiedRepairHarness({
    requireAgreement: false,
    maxCandidates: 2,
    maxRepairHops: 1,
    callModel: async (_model, input, opts) => {
      if (opts.repairHop === 1) {
        seenRepairPrompt = String(input);
        return { content: "def solve(x): return x + 1" };
      }
      return { content: "def solve(x): return x + missing_var" };
    },
    verify: (res) => {
      if (res.content.includes("missing_var")) {
        return { ok: false, error: "NameError: name 'missing_var' is not defined" };
      }
      return { ok: true, canonical: "solve:x+1" };
    },
  });

  const out = await harness.run("write solve(x)");
  assert.equal(out.ok, true);
  assert.equal(out.choice, "repair_verified");
  assert.equal(out.calls, 2);
  assert.equal(out.repairHops, 1);
  assert.match(seenRepairPrompt, /NameError/);
});

test("VerifiedRepairHarness fails closed and respects maxCandidates + maxRepairHops budget", async () => {
  const harness = new VerifiedRepairHarness({
    requireAgreement: true,
    maxCandidates: 3,
    maxRepairHops: 1,
    callModel: async () => ({ content: "bad" }),
    verify: () => ({ ok: false, error: "syntax_error" }),
  });

  const out = await harness.run("impossible");
  assert.equal(out.ok, false);
  assert.equal(out.verified, false);
  assert.equal(out.choice, "failed");
  assert.equal(out.calls, 4);
  assert.equal(out.repairHops, 1);
});

test("H-C signed receipt is stored in receipts/hc_verified_harness.json", () => {
  const receipt = JSON.parse(fs.readFileSync("receipts/hc_verified_harness.json", "utf8"));
  assert.equal(receipt.verdict, "PROMOTE");
  assert.equal(receipt.arms.harness.passed, 155);
  assert.equal(receipt.arms.naked_think.passed, 136);
  assert.equal(receipt.arms.naked_plain.passed, 95);
  assert.equal(receipt.harness_vs_stronger_naked.gained, 19);
  assert.equal(receipt.harness_vs_stronger_naked.lost, 0);
});
