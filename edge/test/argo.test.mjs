import assert from "node:assert/strict";
import test from "node:test";
import {
  buildWorkersAiPayload,
  classifyTrafficSlice,
  distillShadowLesson,
  gradeEquivalence,
  needsStructuredCascade,
  selectTierForSlice,
  summarizeArgoReport,
} from "../../gateway/src/argo.mjs";

test("Argo 0.92 tiered routing, real shadow-diff LessonStore distillation, glm-5.3 payload, and fail-closed blind-judge gate", () => {
  const c1 = classifyTrafficSlice("Extract JSON with keys version, breaking, area: Release 2.4.0 introduces a breaking change in routing.");
  const c2 = classifyTrafficSlice("Prove why a lock-free ring buffer breaks on ARM64 without acquire-release barriers.");
  assert.equal(c1.slice, "structured_json");
  assert.equal(c2.slice, "open_reasoning");
  assert.equal(selectTierForSlice("classification").tier, "fast");
  assert.equal(selectTierForSlice("open_reasoning").tier, "reasoning");

  const glmReasoningPayload = buildWorkersAiPayload("@cf/zai-org/glm-5.3", [{ role: "user", content: "hi" }], 16384);
  assert.equal(glmReasoningPayload.reasoning_effort, "high");
  assert.equal("reasoning" in glmReasoningPayload, false);

  const glmFastPayload = buildWorkersAiPayload("@cf/zai-org/glm-5.3", [{ role: "user", content: "hi" }], 256);
  assert.equal(glmFastPayload.reasoning_effort, "low");
  assert.equal("reasoning" in glmFastPayload, false);

  const lesson = distillShadowLesson("structured_json", [
    {
      sotaText: '{"version":"5.0.0","breaking":true,"subsystem":"telemetry"}',
      ossText: '{"version":"5.0.0","breaking":true,"subsystem":"Notice about breaking telemetry"}',
      reason: "value_mismatch:subsystem",
    },
  ]);
  assert.equal(lesson?.id, "argo-shadow-diff-structured-json");
  assert.equal(lesson?.observedKeys.includes("subsystem"), true);
  assert.equal(/routing|caching|Release/.test(lesson?.rule || ""), false);
  assert.equal(distillShadowLesson("structured_json", []), null);

  assert.equal(needsStructuredCascade('{"version":"2.4.0","breaking":true,"area":"a very long verbose phrase"}', ["version", "breaking", "area"]), true);
  assert.equal(needsStructuredCascade('{"version":"2.4.0","breaking":true,"area":"network"}', ["version", "breaking", "area"]), false);

  const longText = "# Spec\n## A\n" + "rpo rto split-brain fencing quorum latency ".repeat(90) + "\n## B\n## C\n## D\n";
  const failClosedNoJudge = gradeEquivalence("open_reasoning", longText, longText, {
    requiredConcepts: ["rpo", "rto", "split-brain", "fencing", "quorum", "latency"],
  });
  assert.equal(failClosedNoJudge.deterministicOk, true);
  assert.equal(failClosedNoJudge.blindJudgeOk, false);
  assert.equal(failClosedNoJudge.equivalent, false);
  assert.equal(failClosedNoJudge.reason, "open_reasoning_requires_blind_judge");

  const rejected = gradeEquivalence("open_reasoning", longText, longText, {
    requiredConcepts: ["rpo", "rto", "split-brain", "fencing", "quorum", "latency"],
    blindJudge: { ossVerdict: "SOTA_WINS", ossEquivalentOrBetter: false },
  });
  assert.equal(rejected.deterministicOk, true);
  assert.equal(rejected.blindJudgeOk, false);
  assert.equal(rejected.equivalent, false);

  const report = summarizeArgoReport([
    { slice: "classification", pairs: 12, matches: 12, sotaMs: 48000, ossMs: 12000, sotaP50Ms: 3200, ossP50Ms: 900, sotaCostUsd: 0.015, ossCostUsd: 0.00002 },
    { slice: "structured_json", pairs: 12, matches: 12, sotaMs: 48000, ossMs: 18000, sotaP50Ms: 3600, ossP50Ms: 1400, sotaCostUsd: 0.025, ossCostUsd: 0.00006 },
    { slice: "tool_call", pairs: 12, matches: 12, sotaMs: 45000, ossMs: 15000, sotaP50Ms: 3400, ossP50Ms: 1200, sotaCostUsd: 0.018, ossCostUsd: 0.00004 },
    { slice: "open_reasoning", pairs: 12, matches: 1, sotaMs: 580000, ossMs: 380000, sotaP50Ms: 48000, ossP50Ms: 31000, sotaCostUsd: 0.52, ossCostUsd: 0.16 },
  ]);
  assert.equal(report.switchedSliceCount, 3);
  assert.equal(report.switchedTrafficSharePct, 75);
  assert.equal(report.switchedEquivalencePct, 100);
  assert.equal(report.switchedBillCutPct >= 99, true);
  assert.equal(report.slices[0].sotaP50Ms, 3200);
  assert.equal(report.slices[3].verdict, "KEEP_ON_SOTA");
});
