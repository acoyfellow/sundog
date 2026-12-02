import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyTrafficSlice,
  distillShadowLesson,
  gradeEquivalence,
  needsStructuredCascade,
  selectTierForSlice,
  summarizeArgoReport,
} from "../../gateway/src/argo.mjs";

test("Argo 0.91 tiered routing, shadow-diff LessonStore distillation, and blind-judge safety gate", () => {
  const c1 = classifyTrafficSlice("Extract JSON with keys version, breaking, area: Release 2.4.0 introduces a breaking change in routing.");
  const c2 = classifyTrafficSlice("Prove why a lock-free ring buffer breaks on ARM64 without acquire-release barriers.");
  assert.equal(c1.slice, "structured_json");
  assert.equal(c2.slice, "open_reasoning");
  assert.equal(selectTierForSlice("classification").tier, "fast");
  assert.equal(selectTierForSlice("open_reasoning").tier, "reasoning");

  const lesson = distillShadowLesson("structured_json", ["json-07", "json-08"]);
  assert.equal(lesson?.id, "argo-structured-json-canonical-noun");
  assert.equal(needsStructuredCascade('{"version":"2.4.0","breaking":true,"area":"Release"}', ["version", "breaking", "area"]), true);
  assert.equal(needsStructuredCascade('{"version":"2.4.0","breaking":true,"area":"routing"}', ["version", "breaking", "area"]), false);

  const longText = "# Spec\n## A\n" + "rpo rto split-brain fencing quorum latency ".repeat(90) + "\n## B\n## C\n## D\n";
  const rejected = gradeEquivalence("open_reasoning", longText, longText, {
    requiredConcepts: ["rpo", "rto", "split-brain", "fencing", "quorum", "latency"],
    blindJudge: { ossVerdict: "SOTA_WINS", ossEquivalentOrBetter: false },
  });
  assert.equal(rejected.deterministicOk, true);
  assert.equal(rejected.blindJudgeOk, false);
  assert.equal(rejected.equivalent, false);

  const report = summarizeArgoReport([
    { slice: "classification", pairs: 12, matches: 12, sotaMs: 48000, ossMs: 12000, sotaCostUsd: 0.015, ossCostUsd: 0.00002 },
    { slice: "structured_json", pairs: 12, matches: 12, sotaMs: 48000, ossMs: 18000, sotaCostUsd: 0.025, ossCostUsd: 0.00006 },
    { slice: "tool_call", pairs: 12, matches: 12, sotaMs: 45000, ossMs: 15000, sotaCostUsd: 0.018, ossCostUsd: 0.00004 },
    { slice: "open_reasoning", pairs: 12, matches: 1, sotaMs: 580000, ossMs: 380000, sotaCostUsd: 0.52, ossCostUsd: 0.16 },
  ]);
  assert.equal(report.switchedSliceCount, 3);
  assert.equal(report.switchedTrafficSharePct, 75);
  assert.equal(report.switchedEquivalencePct, 100);
  assert.equal(report.switchedBillCutPct >= 99, true);
  assert.equal(report.slices[3].verdict, "KEEP_ON_SOTA");
});
