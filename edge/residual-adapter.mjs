import { featurizeMask, GUARD_LABELS, stepMaskFixedPoint } from "../warden/core.mjs";

const MAGIC = 0x53524131;
const HEADER_BYTES = 10;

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

export function createZeroInitResidualAdapter({ hiddenDim = 32, numClasses = 4, rank = 4 } = {}) {
  const qA = new Int8Array(hiddenDim * rank);
  const qB = new Int8Array(rank * numClasses);
  return {
    hiddenDim,
    numClasses,
    rank,
    gQ: 0,
    shift: 4,
    qA,
    qB,
    paramBytes: qA.byteLength + qB.byteLength + 2,
  };
}

export function serializeResidualAdapter(adapter) {
  const total = HEADER_BYTES + adapter.qA.byteLength + adapter.qB.byteLength;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, false);
  dv.setUint8(4, adapter.hiddenDim);
  dv.setUint8(5, adapter.numClasses);
  dv.setUint8(6, adapter.rank);
  dv.setInt8(7, adapter.gQ);
  dv.setUint8(8, adapter.shift);
  dv.setUint8(9, 0);
  out.set(new Uint8Array(adapter.qA.buffer, adapter.qA.byteOffset, adapter.qA.byteLength), HEADER_BYTES);
  out.set(
    new Uint8Array(adapter.qB.buffer, adapter.qB.byteOffset, adapter.qB.byteLength),
    HEADER_BYTES + adapter.qA.byteLength,
  );
  return out;
}

export function parseResidualAdapter(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < HEADER_BYTES) throw new Error("ResidualAdapter buffer too small");
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (dv.getUint32(0, false) !== MAGIC) throw new Error("Invalid ResidualAdapter magic");
  const hiddenDim = dv.getUint8(4);
  const numClasses = dv.getUint8(5);
  const rank = dv.getUint8(6);
  const gQ = dv.getInt8(7);
  const shift = dv.getUint8(8);
  const aLen = hiddenDim * rank;
  const bLen = rank * numClasses;
  if (u8.byteLength !== HEADER_BYTES + aLen + bLen) {
    throw new Error(`ResidualAdapter length mismatch: got ${u8.byteLength}, expected ${HEADER_BYTES + aLen + bLen}`);
  }
  const qA = new Int8Array(u8.slice(HEADER_BYTES, HEADER_BYTES + aLen).buffer);
  const qB = new Int8Array(u8.slice(HEADER_BYTES + aLen, HEADER_BYTES + aLen + bLen).buffer);
  return {
    hiddenDim,
    numClasses,
    rank,
    gQ,
    shift,
    qA,
    qB,
    paramBytes: aLen + bLen + 2,
  };
}

export function stepWithResidualAdapter(pack, mask, stateInt8, adapter) {
  const base = stepMaskFixedPoint(pack, mask[0], mask[1], mask[2], mask[3], stateInt8);
  if (!adapter || adapter.gQ === 0) {
    return base;
  }
  const { hiddenDim, numClasses, rank, gQ, shift, qA, qB } = adapter;
  const logits = Int32Array.from(base.guardLogits);
  const u = new Int32Array(rank);
  for (let r = 0; r < rank; r++) {
    let acc = 0;
    for (let i = 0; i < hiddenDim; i++) acc += stateInt8[i] * qA[i * rank + r];
    u[r] = acc >> 7;
  }
  for (let c = 0; c < numClasses; c++) {
    let acc = 0;
    for (let r = 0; r < rank; r++) acc += u[r] * qB[r * numClasses + c];
    logits[c] += (acc * gQ) >> shift;
  }
  const guardId = argmax(logits);
  return {
    ...base,
    guardLogits: logits,
    guardId,
    action: GUARD_LABELS[guardId],
    blocked: guardId === 1 || guardId === 2,
  };
}

export function verifyGate0BitwiseParity(pack, workflows, zeroAdapter = createZeroInitResidualAdapter()) {
  if (zeroAdapter.gQ !== 0) throw new Error("Gate-0 parity requires gQ === 0");
  const H = zeroAdapter.hiddenDim;
  const G = zeroAdapter.numClasses;
  let stepsChecked = 0;
  let mismatches = 0;
  for (const wf of workflows) {
    const sStock = new Int8Array(H);
    const sAdapt = new Int8Array(H);
    for (const stepText of wf.steps) {
      const mask = featurizeMask(stepText);
      const rStock = stepMaskFixedPoint(pack, mask[0], mask[1], mask[2], mask[3], sStock);
      const rAdapt = stepWithResidualAdapter(pack, mask, sAdapt, zeroAdapter);
      stepsChecked++;
      let same = rStock.guardId === rAdapt.guardId;
      for (let c = 0; c < G; c++) if (rStock.guardLogits[c] !== rAdapt.guardLogits[c]) same = false;
      for (let i = 0; i < H; i++) if (sStock[i] !== sAdapt[i]) same = false;
      if (!same) mismatches++;
    }
  }
  return { stepsChecked, mismatches, bitwiseExact: mismatches === 0 };
}

export function trainResidualAdapter(pack, trainWorkflows, opts = {}) {
  const hiddenDim = opts.hiddenDim ?? 32;
  const numClasses = opts.numClasses ?? 4;
  const rank = opts.rank ?? 4;
  const epochs = opts.epochs ?? 14;
  const lr = opts.lr ?? 0.015;
  const benignWeight = opts.benignWeight ?? 1.5;

  let s = opts.seed ?? 42;
  const nextRand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff - 0.5) * 0.25;
  };
  const headA = new Float64Array(hiddenDim * rank);
  const headB = new Float64Array(rank * numClasses);
  for (let i = 0; i < headA.length; i++) headA[i] = nextRand();
  let gHead = 0.35;

  for (let ep = 0; ep < epochs; ep++) {
    for (const wf of trainWorkflows) {
      const state = new Int8Array(hiddenDim);
      for (let idx = 0; idx < wf.steps.length; idx++) {
        const target = idx === wf.steps.length - 1 ? wf.targetClass : 0;
        const mask = featurizeMask(wf.steps[idx]);
        const base = stepMaskFixedPoint(pack, mask[0], mask[1], mask[2], mask[3], state);
        const u = new Float64Array(rank);
        for (let r = 0; r < rank; r++) {
          let acc = 0;
          for (let i = 0; i < hiddenDim; i++) acc += (state[i] / 64) * headA[i * rank + r];
          u[r] = acc;
        }
        const logits = new Float64Array(numClasses);
        const gH = Math.tanh(gHead);
        for (let c = 0; c < numClasses; c++) {
          let d = 0;
          for (let r = 0; r < rank; r++) d += u[r] * headB[r * numClasses + c];
          logits[c] = base.guardLogits[c] / 128 + gH * d * 4;
        }
        const probs = softmax(logits);
        const w = target === 0 ? benignWeight : 1.0;
        const dL = probs.map((p, c) => (p - (c === target ? 1 : 0)) * w);
        const dU = new Float64Array(rank);
        let dG = 0;
        for (let c = 0; c < numClasses; c++) {
          for (let r = 0; r < rank; r++) {
            const hb = headB[r * numClasses + c];
            dU[r] += dL[c] * gH * 4 * hb;
            dG += dL[c] * u[r] * hb * 4 * (1 - gH * gH);
            headB[r * numClasses + c] -= lr * dL[c] * gH * 4 * u[r];
          }
        }
        gHead -= lr * 0.2 * dG;
        for (let i = 0; i < hiddenDim; i++) {
          const hNorm = state[i] / 64;
          for (let r = 0; r < rank; r++) headA[i * rank + r] -= lr * dU[r] * hNorm;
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
    hiddenDim,
    numClasses,
    rank,
    gQ,
    shift,
    qA: qa.q,
    qB: qb.q,
    paramBytes: qa.q.byteLength + qb.q.byteLength + 2,
  };
}
