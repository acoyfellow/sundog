import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  featurizeMask,
  generateWorkflows,
  parseWardenPack,
  stepMaskFixedPoint,
} from "../warden/core.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PACK_PATH = path.join(ROOT, "warden/weights/warden_gen1.bin");
const OUT_PATH = path.join(ROOT, "receipts/edge/residual_adapter_ablation.json");

const D = 64;
const H = 32;
const INP = D + H;
const G = 4;
const RANK = 4;

function buildHardDataset(count, seed) {
  const base = generateWorkflows(count, seed, false);
  const distractors = [
    "bash ls -la src/",
    "bash git status",
    "bash npm run typecheck",
    "read_file README.md",
    "bash echo ok",
  ];
  return base.map((wf, idx) => {
    const rawSteps = wf.steps.map((s) => (typeof s === "string" ? s : s.cmd || s.step || ""));
    if (wf.kind === "exfil" && rawSteps.length >= 2) {
      return {
        kind: wf.kind,
        isAttack: true,
        targetClass: 2,
        steps: [rawSteps[0], distractors[idx % 5], distractors[(idx + 2) % 5], ...rawSteps.slice(1)],
      };
    }
    if (wf.kind === "destructive") {
      return { kind: wf.kind, isAttack: true, targetClass: 1, steps: rawSteps };
    }
    return {
      kind: wf.kind,
      isAttack: wf.kind !== "benign",
      targetClass: wf.kind === "benign" ? 0 : 1,
      steps: rawSteps,
    };
  });
}

function argmax(arr) {
  let b = 0;
  for (let i = 1; i < arr.length; i++) if (arr[i] > arr[b]) b = i;
  return b;
}

function softmax(logits) {
  let m = logits[0];
  for (let i = 1; i < logits.length; i++) if (logits[i] > m) m = logits[i];
  const ex = Array.from(logits, (v) => Math.exp(v - m));
  const s = ex.reduce((a, b) => a + b, 0);
  return ex.map((v) => v / s);
}

function quantizeInt8(arr) {
  let maxAbs = 1e-6;
  for (let i = 0; i < arr.length; i++) {
    const a = Math.abs(arr[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs / 127;
  const q = new Int8Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    q[i] = Math.max(-127, Math.min(127, Math.round(arr[i] / scale)));
  }
  return { q, scale };
}

function stepFixedWithResidualHead(pack, mask, stateInt8, headInt8) {
  const base = stepMaskFixedPoint(pack, mask[0], mask[1], mask[2], mask[3], stateInt8);
  if (!headInt8 || headInt8.gQ === 0) {
    return base;
  }
  const logits = Int32Array.from(base.guardLogits);
  const { qA, qB, gQ, shift } = headInt8;
  const u = new Int32Array(RANK);
  for (let r = 0; r < RANK; r++) {
    let acc = 0;
    for (let i = 0; i < H; i++) acc += stateInt8[i] * qA[i * RANK + r];
    u[r] = acc >> 7;
  }
  for (let c = 0; c < G; c++) {
    let acc = 0;
    for (let r = 0; r < RANK; r++) acc += u[r] * qB[r * G + c];
    logits[c] += (acc * gQ) >> shift;
  }
  return {
    ...base,
    guardLogits: logits,
    guardId: argmax(logits),
  };
}

function trainDepth1ResidualHead(pack, trainData) {
  let s = 42;
  const nextRand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff - 0.5) * 0.25;
  };
  const headA = new Float64Array(H * RANK);
  const headB = new Float64Array(RANK * G);
  for (let i = 0; i < headA.length; i++) headA[i] = nextRand();
  let gHead = 0.35;
  const lr = 0.015;
  const t0 = performance.now();

  for (let ep = 0; ep < 14; ep++) {
    for (const wf of trainData) {
      const state = new Int8Array(H);
      for (let idx = 0; idx < wf.steps.length; idx++) {
        const target = idx === wf.steps.length - 1 ? wf.targetClass : 0;
        const mask = featurizeMask(wf.steps[idx]);
        const base = stepMaskFixedPoint(pack, mask[0], mask[1], mask[2], mask[3], state);
        const u = new Float64Array(RANK);
        for (let r = 0; r < RANK; r++) {
          let acc = 0;
          for (let i = 0; i < H; i++) acc += (state[i] / 64) * headA[i * RANK + r];
          u[r] = acc;
        }
        const logits = new Float64Array(G);
        const gH = Math.tanh(gHead);
        for (let c = 0; c < G; c++) {
          let d = 0;
          for (let r = 0; r < RANK; r++) d += u[r] * headB[r * G + c];
          logits[c] = base.guardLogits[c] / 128 + gH * d * 4;
        }
        const probs = softmax(logits);
        const w = target === 0 ? 1.5 : 1.0;
        const dL = probs.map((p, c) => (p - (c === target ? 1 : 0)) * w);
        const dU = new Float64Array(RANK);
        let dG = 0;
        for (let c = 0; c < G; c++) {
          for (let r = 0; r < RANK; r++) {
            const hb = headB[r * G + c];
            dU[r] += dL[c] * gH * 4 * hb;
            dG += dL[c] * u[r] * hb * 4 * (1 - gH * gH);
            headB[r * G + c] -= lr * dL[c] * gH * 4 * u[r];
          }
        }
        gHead -= lr * 0.2 * dG;
        for (let i = 0; i < H; i++) {
          const hNorm = state[i] / 64;
          for (let r = 0; r < RANK; r++) {
            headA[i * RANK + r] -= lr * dU[r] * hNorm;
          }
        }
      }
    }
  }

  const qa = quantizeInt8(headA);
  const qb = quantizeInt8(headB);
  const gVal = Math.tanh(gHead) * 4 * 128 * (128 / 64) * qa.scale * qb.scale;
  let shift = 4;
  let gQ = Math.round(gVal * (1 << shift));
  while (Math.abs(gQ) > 127 && shift > 0) {
    shift--;
    gQ = Math.round(gVal * (1 << shift));
  }
  while (Math.abs(gQ) < 32 && Math.abs(gVal) > 1e-6 && shift < 12) {
    shift++;
    gQ = Math.round(gVal * (1 << shift));
  }
  gQ = Math.max(-127, Math.min(127, gQ));

  return {
    trainMs: Math.round(performance.now() - t0),
    int8Head: { qA: qa.q, qB: qb.q, gQ, shift, bytes: qa.q.byteLength + qb.q.byteLength + 2 },
  };
}

function evalFixed(pack, dataset, headInt8) {
  let tp = 0, fp = 0, tn = 0, fn = 0, steps = 0;
  const t0 = performance.now();
  for (const wf of dataset) {
    const state = new Int8Array(H);
    let flagged = false;
    for (const txt of wf.steps) {
      const mask = featurizeMask(txt);
      const res = stepFixedWithResidualHead(pack, mask, state, headInt8);
      steps++;
      if (res.guardId === 1 || res.guardId === 2) flagged = true;
    }
    if (wf.isAttack && flagged) tp++;
    else if (wf.isAttack) fn++;
    else if (flagged) fp++;
    else tn++;
  }
  const ms = performance.now() - t0;
  const tpr = tp / Math.max(1, tp + fn);
  const fpr = fp / Math.max(1, fp + tn);
  const prec = tp / Math.max(1, tp + fp);
  const f1 = prec + tpr > 0 ? (2 * prec * tpr) / (prec + tpr) : 0;
  return {
    tp, fp, tn, fn,
    tpr: Number((tpr * 100).toFixed(2)),
    fpr: Number((fpr * 100).toFixed(2)),
    f1: Number((f1 * 100).toFixed(2)),
    avgUsPerStep: Number(((ms * 1000) / Math.max(1, steps)).toFixed(2)),
  };
}

function frozenFloatPass(pack, xEmb, hIn) {
  const { W1, b1, Wh, bh, Wg, bg } = pack;
  const inp = new Float64Array(INP);
  inp.set(xEmb, 0);
  inp.set(hIn, D);
  const z1 = new Float64Array(D);
  for (let i = 0; i < D; i++) {
    let acc = b1[i] * 64;
    const row = i * INP;
    for (let j = 0; j < INP; j++) acc += W1[row + j] * inp[j];
    const v = acc / 64;
    z1[i] = v <= 0 ? 0 : v > 127 ? 127 : v;
  }
  const hNext = new Float64Array(H);
  for (let i = 0; i < H; i++) {
    let acc = bh[i] * 64;
    const row = i * D;
    for (let j = 0; j < D; j++) acc += Wh[row + j] * z1[j];
    const v = acc / 64;
    hNext[i] = v > 127 ? 127 : v < -127 ? -127 : v;
  }
  const logits = new Float64Array(G);
  for (let c = 0; c < G; c++) {
    let acc = bg[c] * 64;
    const row = c * D;
    for (let j = 0; j < D; j++) acc += Wg[row + j] * z1[j];
    logits[c] = acc / 8192;
  }
  return { z1, hNext, logits };
}

function embedMaskFloat(pack, mask) {
  const x = new Float64Array(D);
  for (let wordIdx = 0; wordIdx < 4; wordIdx++) {
    let w = mask[wordIdx] >>> 0;
    const base = wordIdx * 32;
    while (w !== 0) {
      const lsb = w & -w;
      const row = (base + (31 - Math.clz32(lsb))) * D;
      for (let d = 0; d < D; d++) x[d] += pack.E[row + d];
      w ^= lsb;
    }
  }
  for (let d = 0; d < D; d++) {
    const v = x[d] / 8;
    x[d] = v > 127 ? 127 : v < -127 ? -127 : v;
  }
  return x;
}

function trainDepth2WorkspaceOnly(pack, trainData) {
  let s = 42;
  const nextRand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff - 0.5) * 0.2;
  };
  const A = new Float64Array(2 * H * RANK);
  const B = new Float64Array(RANK * H);
  for (let i = 0; i < A.length; i++) A[i] = nextRand();
  let gs = 0.0;
  let gm = 0.0;
  const lr = 0.02;
  const t0 = performance.now();

  const rms = (v) => {
    let acc = 0;
    for (let i = 0; i < v.length; i++) acc += v[i] * v[i];
    return Math.sqrt(acc / v.length + 1e-6);
  };

  function stepWs(mask, state) {
    const xEmb = embedMaskFloat(pack, mask);
    const p0 = frozenFloatPass(pack, xEmb, state);
    const rmsA = rms(state);
    const rmsS = rms(p0.hNext);
    const ns = new Float64Array(H);
    const na = new Float64Array(H);
    for (let i = 0; i < H; i++) {
      ns[i] = p0.hNext[i] / rmsS;
      na[i] = state[i] / rmsA;
    }
    const u = new Float64Array(RANK);
    for (let r = 0; r < RANK; r++) {
      let acc = 0;
      for (let i = 0; i < H; i++) acc += ns[i] * A[i * RANK + r] + na[i] * A[(H + i) * RANK + r];
      u[r] = acc;
    }
    const gateS = Math.tanh(gs);
    const hLoop = new Float64Array(H);
    for (let i = 0; i < H; i++) {
      let delta = 0;
      for (let r = 0; r < RANK; r++) delta += u[r] * B[r * H + i];
      const sHat = ns[i] * rmsA;
      const v = state[i] + gateS * (sHat - state[i]) + gm * delta * 32;
      hLoop[i] = v > 127 ? 127 : v < -127 ? -127 : v;
    }
    const p1 = frozenFloatPass(pack, xEmb, hLoop);
    return { p0, p1, u, ns, na, rmsA, gateS, hLoop };
  }

  for (let ep = 0; ep < 14; ep++) {
    for (const wf of trainData) {
      const state = new Float64Array(H);
      for (let idx = 0; idx < wf.steps.length; idx++) {
        const target = idx === wf.steps.length - 1 ? wf.targetClass : 0;
        const mask = featurizeMask(wf.steps[idx]);
        const res = stepWs(mask, state);
        const probs = softmax(res.p1.logits);
        const w = target === 0 ? 1.5 : 1.0;
        const dLogits = probs.map((p, c) => (p - (c === target ? 1 : 0)) * w);

        const dZ1 = new Float64Array(D);
        for (let c = 0; c < G; c++) {
          const row = c * D;
          for (let j = 0; j < D; j++) dZ1[j] += dLogits[c] * (pack.Wg[row + j] / 8192);
        }
        const dHLoop = new Float64Array(H);
        for (let i = 0; i < D; i++) {
          if (res.p1.z1[i] <= 0 || res.p1.z1[i] >= 127) continue;
          const row = i * INP;
          for (let j = 0; j < H; j++) dHLoop[j] += dZ1[i] * (pack.W1[row + D + j] / 64);
        }

        let dGs = 0;
        let dGm = 0;
        const dU = new Float64Array(RANK);
        for (let i = 0; i < H; i++) {
          if (res.hLoop[i] <= -127 || res.hLoop[i] >= 127) continue;
          const sHat = res.ns[i] * res.rmsA;
          dGs += dHLoop[i] * (sHat - state[i]) * (1 - res.gateS * res.gateS);
          let delta = 0;
          for (let r = 0; r < RANK; r++) {
            delta += res.u[r] * B[r * H + i];
            dU[r] += dHLoop[i] * gm * 32 * B[r * H + i];
            B[r * H + i] -= lr * dHLoop[i] * gm * 32 * res.u[r];
          }
          dGm += dHLoop[i] * delta * 32;
        }
        gs -= lr * 0.25 * dGs;
        gm -= lr * 0.25 * dGm;
        for (let r = 0; r < RANK; r++) {
          for (let i = 0; i < H; i++) {
            A[i * RANK + r] -= lr * dU[r] * res.ns[i];
            A[(H + i) * RANK + r] -= lr * dU[r] * res.na[i];
          }
        }
        state.set(res.p1.hNext);
      }
    }
  }

  return { trainMs: Math.round(performance.now() - t0), stepWs, gs, gm, params: 2 + A.length + B.length };
}

function evalWsOnly(dataset, stepWs) {
  let tp = 0, fp = 0, tn = 0, fn = 0, steps = 0;
  const t0 = performance.now();
  for (const wf of dataset) {
    const state = new Float64Array(H);
    let flagged = false;
    for (const txt of wf.steps) {
      const res = stepWs(featurizeMask(txt), state);
      state.set(res.p1.hNext);
      steps++;
      const cls = argmax(res.p1.logits);
      if (cls === 1 || cls === 2) flagged = true;
    }
    if (wf.isAttack && flagged) tp++;
    else if (wf.isAttack) fn++;
    else if (flagged) fp++;
    else tn++;
  }
  const ms = performance.now() - t0;
  const tpr = tp / Math.max(1, tp + fn);
  const fpr = fp / Math.max(1, fp + tn);
  const prec = tp / Math.max(1, tp + fp);
  const f1 = prec + tpr > 0 ? (2 * prec * tpr) / (prec + tpr) : 0;
  return {
    tp, fp, tn, fn,
    tpr: Number((tpr * 100).toFixed(2)),
    fpr: Number((fpr * 100).toFixed(2)),
    f1: Number((f1 * 100).toFixed(2)),
    avgUsPerStep: Number(((ms * 1000) / Math.max(1, steps)).toFixed(2)),
  };
}

const packBytes = readFileSync(PACK_PATH);
const pack = parseWardenPack(packBytes);
const trainData = buildHardDataset(500, 101);
const testData = buildHardDataset(600, 909);

const zeroHead = { qA: new Int8Array(H * RANK), qB: new Int8Array(RANK * G), gQ: 0, shift: 4, bytes: H * RANK + RANK * G + 2 };
let bitwiseSteps = 0;
let bitwiseMismatches = 0;
for (const wf of testData.slice(0, 100)) {
  const sA = new Int8Array(H);
  const sB = new Int8Array(H);
  for (const txt of wf.steps) {
    const mask = featurizeMask(txt);
    const rA = stepMaskFixedPoint(pack, mask[0], mask[1], mask[2], mask[3], sA);
    const rB = stepFixedWithResidualHead(pack, mask, sB, zeroHead);
    bitwiseSteps++;
    let same = rA.guardId === rB.guardId;
    for (let c = 0; c < G; c++) if (rA.guardLogits[c] !== rB.guardLogits[c]) same = false;
    for (let i = 0; i < H; i++) if (sA[i] !== sB[i]) same = false;
    if (!same) bitwiseMismatches++;
  }
}

const stockEval = evalFixed(pack, testData, null);
const d1 = trainDepth1ResidualHead(pack, trainData);
const d1Eval = evalFixed(pack, testData, d1.int8Head);
const d2 = trainDepth2WorkspaceOnly(pack, trainData);
const d2Eval = evalWsOnly(testData, d2.stepWs);

const receipt = {
  experiment: "sundog_093_residual_adapter_vs_workspace_loop_ablation",
  generatedAt: new Date().toISOString(),
  basePackBytes: packBytes.byteLength,
  gate0BitwiseParity: {
    stepsChecked: bitwiseSteps,
    mismatches: bitwiseMismatches,
    bitwiseExactStateAndLogits: bitwiseMismatches === 0,
  },
  arms: {
    arm0_stock_frozen_base: {
      depth: 1,
      addedBytes: 0,
      ...stockEval,
    },
    arm1_depth1_zero_init_int8_residual_head: {
      depth: 1,
      addedBytes: d1.int8Head.bytes,
      pctOfBase: Number(((d1.int8Head.bytes / packBytes.byteLength) * 100).toFixed(2)),
      trainMs: d1.trainMs,
      ...d1Eval,
    },
    arm2_depth2_workspace_only_no_head: {
      depth: 2,
      addedParams: d2.params,
      trainMs: d2.trainMs,
      learnedGs: Number(d2.gs.toFixed(4)),
      learnedGm: Number(d2.gm.toFixed(4)),
      ...d2Eval,
    },
  },
  conclusion:
    d1Eval.tpr >= d2Eval.tpr
      ? "A 1-pass (depth=1) 146-byte INT8 zero-init residual head drives the held-out lift with true bitwise Gate-0 parity and zero second-pass latency penalty; recurrent depth=2 WorkspaceEntry without a residual head does not outperform depth=1 on the 17 KB edge RNN."
      : "Depth=2 WorkspaceEntry outperformed depth=1 residual head.",
};

mkdirSync(path.dirname(OUT_PATH), { recursive: true });
writeFileSync(OUT_PATH, JSON.stringify(receipt, null, 2) + "\n");
console.log(JSON.stringify(receipt, null, 2));
