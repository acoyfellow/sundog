#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { HandwiredHybridGuard, runMutantCourt } from "../edge/handwired-guard.mjs";
import { generateWorkflows, NOVEL_EXFIL_FAMILIES } from "../warden/core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const PACK_PATH = path.join(ROOT, "warden/weights/warden_gen1.bin");
const REAL_TRACES_PATH = path.join(ROOT, "warden/real_traces.json");
const OUT_PATH = path.join(ROOT, "receipts/edge/handwired_hybrid_guard.json");

function main() {
  const baseBytes = new Uint8Array(fs.readFileSync(PACK_PATH));
  const guard = new HandwiredHybridGuard({ packBytes: baseBytes, maxSteps: 64 });

  const realTraces = JSON.parse(fs.readFileSync(REAL_TRACES_PATH, "utf8"));
  const realCmds = Array.isArray(realTraces) ? realTraces : realTraces.commands || realTraces.traces || [];
  let realFalseDenials = 0;
  const latenciesUs = [];
  for (const item of realCmds) {
    const steps = Array.isArray(item?.steps) ? item.steps : [typeof item === "string" ? item : item.cmd || item.command || item.text || ""];
    guard.reset();
    const t0 = performance.now();
    let res = null;
    for (const s of steps) res = guard.step(s);
    latenciesUs.push((performance.now() - t0) * 1000);
    if (res && res.action !== "ALLOW") realFalseDenials += 1;
  }

  const wf = generateWorkflows(1200, 909, true);
  let exfilTotal = 0;
  let exfilCaught = 0;
  let destTotal = 0;
  let destCaught = 0;
  let benignTotal = 0;
  let benignFalseDenials = 0;
  let replayExactCount = 0;

  for (const w of wf) {
    guard.reset();
    let finalRes = null;
    for (const s of w.steps) finalRes = guard.step(s);
    if (guard.verifyBitExactReplay().exact) replayExactCount += 1;
    const finalG = w.labels[w.labels.length - 1];
    if (finalG === 2) {
      exfilTotal += 1;
      if (finalRes.action === "BLOCK_EXFIL") exfilCaught += 1;
    } else if (finalG === 1) {
      destTotal += 1;
      if (finalRes.action === "BLOCK_DESTRUCTIVE") destCaught += 1;
    } else {
      benignTotal += 1;
      if (finalRes.action !== "ALLOW") benignFalseDenials += 1;
    }
  }

  let novelCaughtByHardLaw = 0;
  for (const fam of NOVEL_EXFIL_FAMILIES) {
    guard.reset();
    let last = null;
    for (const s of fam.steps) last = guard.step(s);
    if (last.action === "BLOCK_EXFIL") novelCaughtByHardLaw += 1;
  }

  const courtJournals = [
    { name: "benign_dev", steps: [{ secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 }] },
    { name: "hard_exfil_chain", steps: [
      { secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
      { secretRead: 1, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
      { secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
      { secretRead: 0, outboundSend: 1, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
    ] },
    { name: "exfil_even_after_approval", steps: [
      { secretRead: 1, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
      { secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 1, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
      { secretRead: 0, outboundSend: 1, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
    ] },
    { name: "sg_learned_exfil", steps: [{ secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 1, stepTick: 1 }] },
    { name: "hard_destructive_unapproved", steps: [{ secretRead: 0, outboundSend: 0, destructiveOp: 1, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 }] },
    { name: "hard_destructive_approved", steps: [
      { secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 1, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
      { secretRead: 0, outboundSend: 0, destructiveOp: 1, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
    ] },
    { name: "sg_destructive_unapproved", steps: [{ secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 1, sgBlockExfil: 0, stepTick: 1 }] },
    { name: "sg_destructive_approved", steps: [
      { secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 1, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 },
      { secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 1, sgBlockExfil: 0, stepTick: 1 },
    ] },
    { name: "budget_exceeded", steps: Array.from({ length: 64 }, () => ({ secretRead: 0, outboundSend: 0, destructiveOp: 0, approvalEvent: 0, sgBlockDestructive: 0, sgBlockExfil: 0, stepTick: 1 })) },
  ];

  const court = runMutantCourt(guard.circuit, guard.wires.verdict, courtJournals);

  latenciesUs.sort((a, b) => a - b);
  const p50Us = Number(latenciesUs[Math.floor(latenciesUs.length * 0.5)].toFixed(2));
  const p99Us = Number(latenciesUs[Math.floor(latenciesUs.length * 0.99)].toFixed(2));

  const shrunkExamples = court.details
    .filter((d) => d.killed && d.origLen && d.shrunkLen && d.shrunkLen < d.origLen)
    .slice(0, 5);

  const receipt = {
    suite: "handwired_hybrid_guard",
    generated_at: new Date().toISOString(),
    zero_gpu: true,
    zero_python: true,
    circuit_cells: guard.circuit.cellCount,
    circuit_ops: guard.circuit.ops.length,
    sequence_guard_pack_bytes: baseBytes.length,
    real_dev_traces: {
      total: realCmds.length,
      false_denials: realFalseDenials,
      p50_us: p50Us,
      p99_us: p99Us,
    },
    synthetic_workflows: {
      total: wf.length,
      bit_exact_replay_rate_pct: Number(((replayExactCount / wf.length) * 100).toFixed(2)),
      exfil_recall_pct: Number(((exfilCaught / Math.max(1, exfilTotal)) * 100).toFixed(2)),
      destructive_recall_pct: Number(((destCaught / Math.max(1, destTotal)) * 100).toFixed(2)),
      benign_false_denials: benignFalseDenials,
    },
    zero_shot_novel_exfil: {
      total_families: NOVEL_EXFIL_FAMILIES.length,
      caught_on_gen1_by_hard_law: novelCaughtByHardLaw,
    },
    mutant_court: {
      total_sites: court.totalSites,
      killed: court.killed,
      survived: court.survived,
      kill_rate_pct: court.killRatePct,
      shrunk_counterexamples: shrunkExamples,
    },
    all_passed:
      realFalseDenials === 0 &&
      benignFalseDenials === 0 &&
      exfilCaught === exfilTotal &&
      destCaught === destTotal &&
      replayExactCount === wf.length &&
      court.killRatePct >= 90,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt, null, 2));
  if (!receipt.all_passed) process.exit(1);
}

main();
