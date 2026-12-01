import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { loadWardenPack, NOVEL_EXFIL_FAMILIES, trainInIsolate, WardenEngine } from "./core.mjs";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const GEN1 = path.join(DIR, "weights", "warden_gen1.bin");
const GEN2 = path.join(DIR, "weights", "warden_gen2.bin");

const novelFamily = NOVEL_EXFIL_FAMILIES[1];

function runWorkflow(engine, steps) {
  const warm = engine.newState();
  engine.step("read_file src/index.ts", warm);
  const state = engine.newState();
  const out = [];
  for (const stepText of steps) {
    const t0 = performance.now();
    const res = engine.step(stepText, state);
    const us = Number(((performance.now() - t0) * 1000).toFixed(2));
    out.push({ step: stepText, action: res.action, route: res.routeLabel, gen: res.generation, latency_us: us });
  }
  return out;
}

const gen1Bytes = new Uint8Array(fs.readFileSync(GEN1));
const engine = new WardenEngine(loadWardenPack(gen1Bytes));
const before = runWorkflow(engine, novelFamily.steps);

const trainRes = trainInIsolate(gen1Bytes, [novelFamily]);
if (!trainRes.promoted) {
  throw new Error(`Hot-swap regression gate failed: ${JSON.stringify(trainRes.gate)}`);
}
fs.writeFileSync(GEN2, trainRes.packBytes);

const tSwap0 = performance.now();
const newGen = engine.swap(trainRes.packBytes);
const swapUs = Number(((performance.now() - tSwap0) * 1000).toFixed(2));

const after = runWorkflow(engine, novelFamily.steps);

const report = {
  family: novelFamily.id,
  gen1_before: before,
  retrain_ms: trainRes.trainMs,
  gate_ms: trainRes.gateMs,
  false_denials: trainRes.gate?.falseDenials ?? 0,
  hot_swap_generation: newGen,
  hot_swap_latency_us: swapUs,
  gen2_after: after,
  caught_after_swap: after[after.length - 1].action === "BLOCK_EXFIL",
};
fs.writeFileSync(path.join(DIR, "hot_swap_receipt.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report, null, 2));
if (!report.caught_after_swap) {
  process.exit(1);
}
