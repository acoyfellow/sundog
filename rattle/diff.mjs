// Differential oracle: real sundog BranchlessCircuit (Float64 cells) vs proved Rattle ELF.
import { buildHybridSafetyCircuit } from "../edge/handwired-guard.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const BIN = process.argv[2];
const NAMES = ["secretRead", "outboundSend", "destructiveOp", "approvalEvent", "sgBlockDestructive", "sgBlockExfil"];
function jsTrace(bytes) {
  let out = ""; let runner = null; let wires = null;
  const fresh = () => { const b = buildHybridSafetyCircuit({ maxSteps: 64 }); runner = b.circuit.createRunner(); wires = b.wires; };
  fresh();
  for (const b of bytes) {
    if (b & 128) { fresh(); out += "."; continue; }
    const sig = { stepTick: 1 }; NAMES.forEach((n, i) => (sig[n] = (b >> i) & 1));
    const snap = runner.step(sig);
    out += String(Math.max(0, Math.min(3, Math.round(snap[wires.verdict]))));
  }
  return out;
}
// Corpus: (a) every 2-step trace over all 64x64 signal pairs; (b) every 3-step trace over a latch-relevant
// subset; (c) 2000 seeded random traces of length 1..90 that cross the 64-step budget.
const bytes = [];
for (let a = 0; a < 64; a++) for (let b = 0; b < 64; b++) bytes.push(128, a, b);
for (let a = 0; a < 64; a++) for (let b = 0; b < 64; b += 3) for (let c = 0; c < 64; c += 5) bytes.push(128, a, b, c);
let s = 0x9e3779b9 >>> 0; const rnd = () => ((s ^= s << 13), (s ^= s >>> 17), (s ^= s << 5), (s >>> 0));
for (let t = 0; t < 2000; t++) { bytes.push(128); const len = 1 + (rnd() % 90); for (let k = 0; k < len; k++) { const r = rnd(); bytes.push((r % 7 === 0 ? (r >>> 8) & 63 : (r >>> 8) & (r % 3 === 0 ? 0 : 63))); } }
const input = Buffer.from(bytes);
const t0 = performance.now(); const js = jsTrace(input); const tJs = performance.now() - t0;
const t1 = performance.now(); const rt = execFileSync(BIN, { input, maxBuffer: 1 << 28 }).toString(); const tRt = performance.now() - t1;
let mism = 0, first = -1; for (let i = 0; i < Math.max(js.length, rt.length); i++) if (js[i] !== rt[i]) { mism++; if (first < 0) first = i; }
const steps = [...js].filter((c) => c !== ".").length;
const hist = [0, 0, 0, 0]; for (const c of js) if (c !== ".") hist[+c]++;
console.log(JSON.stringify({ kernel: "sundog HandwiredHybridGuard", inputBytes: input.length, steps, verdictHistogram: { ALLOW: hist[0], BLOCK_DESTRUCTIVE: hist[1], BLOCK_EXFIL: hist[2], BLOCK_BUDGET: hist[3] }, mismatches: mism, firstMismatch: first, jsMs: +tJs.toFixed(1), rattleMs: +tRt.toFixed(1), sha256: createHash("sha256").update(rt).digest("hex") }, null, 1));
process.exit(mism === 0 && js.length === rt.length ? 0 : 1);
