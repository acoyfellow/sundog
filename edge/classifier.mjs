const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
const MAGIC = [0x53, 0x44, 0x45, 0x43];
const LEGACY_MAGIC = [0x53, 0x44, 0x54, 0x52];
const FORMAT_VERSION = 1;

export const DEFAULT_DIM = 2048;

const SEEN_STAMP = new Uint32Array(DEFAULT_DIM);
let STAMP_EPOCH = 1;
const FEAT_BUF = new Int32Array(384);

function isTokChar(c) {
  return (
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 47 ||
    c === 45 ||
    c === 46
  );
}

export function featurizeSpan(text, dim = DEFAULT_DIM, outBuf = FEAT_BUF) {
  const s = String(text || "");
  const n = Math.min(s.length, 1024);
  const mask = dim - 1;
  let stamp = ++STAMP_EPOCH;
  if (stamp === 0xffffffff) {
    SEEN_STAMP.fill(0);
    STAMP_EPOCH = 1;
    stamp = 1;
  }
  const stamps = dim === DEFAULT_DIM ? SEEN_STAMP : new Uint32Array(dim);
  let outLen = 0;
  let tokCount = 0;
  let prevHash = 0;
  let hasPrev = false;
  let i = 0;
  while (i < n && tokCount < 180 && outLen < outBuf.length - 2) {
    let c = s.charCodeAt(i);
    if (c >= 65 && c <= 90) c += 32;
    if (!isTokChar(c)) {
      i++;
      continue;
    }
    const start = i;
    let h = FNV_OFFSET;
    let len = 0;
    while (i < n && len < 32) {
      c = s.charCodeAt(i);
      if (c >= 65 && c <= 90) c += 32;
      if (!isTokChar(c)) break;
      h ^= c;
      h = Math.imul(h, FNV_PRIME);
      i++;
      len++;
    }
    if (len < 2) continue;
    tokCount++;
    const b1 = (h >>> 0) & mask;
    if (stamps[b1] !== stamp) {
      stamps[b1] = stamp;
      outBuf[outLen++] = b1;
    }
    if (hasPrev && outLen < outBuf.length) {
      let bh = prevHash ^ 32;
      bh = Math.imul(bh, FNV_PRIME);
      for (let k = start; k < start + len; k++) {
        let kc = s.charCodeAt(k);
        if (kc >= 65 && kc <= 90) kc += 32;
        bh ^= kc;
        bh = Math.imul(bh, FNV_PRIME);
      }
      const b2 = (bh >>> 0) & mask;
      if (stamps[b2] !== stamp) {
        stamps[b2] = stamp;
        outBuf[outLen++] = b2;
      }
    }
    prevHash = h;
    hasPrev = true;
  }
  return outLen;
}

export function featurizeText(text, dim = DEFAULT_DIM) {
  const outLen = featurizeSpan(text, dim, FEAT_BUF);
  return FEAT_BUF.slice(0, outLen);
}

function quantizeHead(W, B, dim) {
  const C = W.length;
  let maxAbs = 1e-6;
  for (let c = 0; c < C; c++) {
    if (Math.abs(B[c]) > maxAbs) maxAbs = Math.abs(B[c]);
    const row = W[c];
    for (let j = 0; j < dim; j++) {
      const a = Math.abs(row[j]);
      if (a > maxAbs) maxAbs = a;
    }
  }
  const scale = 127 / maxAbs;
  const weights = new Int8Array(C * dim);
  const biases = new Int8Array(C);
  for (let c = 0; c < C; c++) {
    biases[c] = Math.max(-127, Math.min(127, Math.round(B[c] * scale)));
    const row = W[c];
    const base = c * dim;
    for (let j = 0; j < dim; j++) {
      weights[base + j] = Math.max(-127, Math.min(127, Math.round(row[j] * scale)));
    }
  }
  return { weights, biases, scale };
}

export class EdgeClassifier {
  constructor(opts = {}) {
    this.dim = opts.dim || DEFAULT_DIM;
    this.generation = opts.generation || 1;
    this.abstainLabel = opts.abstainLabel ?? null;
    this.defaultThreshold = opts.threshold ?? 1.8;
    this.heads = new Map();

    const spec = opts.heads || (opts.labels ? { label: opts.labels } : null);
    if (!spec || Object.keys(spec).length === 0) {
      throw new Error("EdgeClassifier requires either `labels: string[]` or `heads: Record<string, string[]>`");
    }
    for (const [name, classes] of Object.entries(spec)) {
      const C = classes.length;
      this.heads.set(name, {
        name,
        classes: [...classes],
        weights: new Int8Array(C * this.dim),
        biases: new Int8Array(C),
        scale: 127,
      });
    }
  }

  train(rows, opts = {}) {
    const epochs = opts.epochs || 18;
    const lr = opts.lr || 0.08;
    const dim = this.dim;
    const feats = rows.map((r) => featurizeText(r.text, dim));
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;

    for (const [headName, head] of this.heads.entries()) {
      const C = head.classes.length;
      const idxMap = new Map(head.classes.map((c, i) => [c, i]));
      const fallbackIdx = this.abstainLabel && idxMap.has(this.abstainLabel) ? idxMap.get(this.abstainLabel) : C - 1;

      const W = Array.from({ length: C }, (_, c) => {
        const arr = new Float32Array(dim);
        if (opts.warmStart && head.scale > 0) {
          const inv = 1 / head.scale;
          const base = c * dim;
          for (let j = 0; j < dim; j++) arr[j] = head.weights[base + j] * inv;
        }
        return arr;
      });
      const B = new Float32Array(C);
      if (opts.warmStart && head.scale > 0) {
        const inv = 1 / head.scale;
        for (let c = 0; c < C; c++) B[c] = head.biases[c] * inv;
      }

      const counts = new Float32Array(C);
      const ys = rows.map((r) => {
        const v = r[headName] ?? r.label;
        const idx = idxMap.has(v) ? idxMap.get(v) : fallbackIdx;
        counts[idx] += 1;
        return idx;
      });

      const classWeights = new Float32Array(C);
      const avgCount = rows.length / Math.max(1, C);
      for (let c = 0; c < C; c++) {
        classWeights[c] = opts.balanced && counts[c] > 0 ? Math.min(4.0, avgCount / counts[c]) : 1.0;
      }

      const logits = new Float32Array(C);
      const probs = new Float32Array(C);

      for (let ep = 0; ep < epochs; ep++) {
        const stepLr = lr * (1 - ep / (epochs + 2));
        for (let i = 0; i < feats.length; i++) {
          const f = feats[i];
          const y = ys[i];
          const cw = classWeights[y];
          let maxL = -1e9;
          for (let c = 0; c < C; c++) {
            let s = B[c];
            const wc = W[c];
            for (let k = 0; k < f.length; k++) s += wc[f[k]];
            logits[c] = s;
            if (s > maxL) maxL = s;
          }
          let sumE = 0;
          for (let c = 0; c < C; c++) {
            const e = Math.exp(logits[c] - maxL);
            probs[c] = e;
            sumE += e;
          }
          for (let c = 0; c < C; c++) {
            const g = (probs[c] / sumE - (c === y ? 1 : 0)) * cw;
            B[c] -= stepLr * g;
            const wc = W[c];
            for (let k = 0; k < f.length; k++) {
              wc[f[k]] = wc[f[k]] * 0.99985 - stepLr * g;
            }
          }
        }
      }

      const q = quantizeHead(W, B, dim);
      head.weights = q.weights;
      head.biases = q.biases;
      head.scale = q.scale;
    }

    this.generation += 1;
    this._cachedPackBytes = null;
    const t1 = typeof performance !== "undefined" ? performance.now() : 0;
    return {
      generation: this.generation,
      trainRows: rows.length,
      trainMs: Math.round((t1 - t0) * 100) / 100,
      packBytes: this.packBytes(),
    };
  }

  teach(newRows, anchorRows = [], opts = {}) {
    const combined = [...anchorRows, ...newRows, ...newRows];
    return this.train(combined, { epochs: opts.epochs || 10, lr: opts.lr || 0.05, warmStart: true, balanced: opts.balanced });
  }

  predict(text, opts = {}) {
    const thresholds = typeof opts === "number" ? { label: opts } : opts.thresholds || opts || {};
    const abstainLabel = opts.abstainLabel !== undefined ? opts.abstainLabel : this.abstainLabel;
    const fLen = featurizeSpan(text, this.dim, FEAT_BUF);
    const dim = this.dim;
    const out = {};
    for (const [name, head] of this.heads.entries()) {
      const C = head.classes.length;
      const weights = head.weights;
      const biases = head.biases;
      let bestC = 0;
      let bestS = -1e9;
      let secondS = -1e9;
      for (let c = 0; c < C; c++) {
        let s = biases[c];
        const base = c * dim;
        for (let k = 0; k < fLen; k++) s += weights[base + FEAT_BUF[k]];
        if (s > bestS) {
          secondS = bestS;
          bestS = s;
          bestC = c;
        } else if (s > secondS) {
          secondS = s;
        }
      }
      const margin = head.scale > 0 ? (bestS - secondS) / head.scale : 0;
      const thresh = thresholds[name] ?? this.defaultThreshold;
      const rawLabel = head.classes[bestC];
      const highConf = margin >= thresh;
      const label = !highConf && abstainLabel ? abstainLabel : rawLabel;
      out[name] = {
        label,
        rawLabel,
        margin: Math.round(margin * 1000) / 1000,
        highConf,
        abstained: Boolean(!highConf && abstainLabel),
        escalate: !highConf,
      };
    }
    const primary = this.heads.size === 1 ? out[this.heads.keys().next().value] : null;
    return {
      generation: this.generation,
      packBytes: this._cachedPackBytes || (this._cachedPackBytes = this.packBytes()),
      ...(primary || {}),
      heads: out,
    };
  }

  evaluate(rows, opts = {}) {
    const headName = opts.head || this.heads.keys().next().value;
    const head = this.heads.get(headName);
    const classes = head.classes;
    const abstainLabel = opts.abstainLabel !== undefined ? opts.abstainLabel : this.abstainLabel;
    const tp = Object.fromEntries(classes.map((c) => [c, 0]));
    const totals = Object.fromEntries(classes.map((c) => [c, 0]));
    const predTotals = Object.fromEntries(classes.map((c) => [c, 0]));

    let correct = 0;
    let highConfTotal = 0;
    let highConfCorrect = 0;
    let confidentlyWrong = 0;
    const latenciesUs = [];

    for (const r of rows) {
      const truth = r[headName] ?? r.label;
      const t0 = typeof performance !== "undefined" ? performance.now() : 0;
      const pred = this.predict(r.text, opts).heads[headName];
      const t1 = typeof performance !== "undefined" ? performance.now() : 0;
      latenciesUs.push((t1 - t0) * 1000);

      totals[truth] = (totals[truth] || 0) + 1;
      predTotals[pred.label] = (predTotals[pred.label] || 0) + 1;
      if (pred.label === truth) {
        correct += 1;
        tp[truth] = (tp[truth] || 0) + 1;
      } else if (abstainLabel && pred.label !== abstainLabel) {
        confidentlyWrong += 1;
      }
      if (pred.highConf) {
        highConfTotal += 1;
        if (pred.rawLabel === truth) highConfCorrect += 1;
      }
    }

    const activeClasses = classes.filter((c) => totals[c] > 0);
    const balancedAcc =
      activeClasses.reduce((s, c) => s + tp[c] / Math.max(1, totals[c]), 0) / Math.max(1, activeClasses.length);
    const macroF1 =
      activeClasses.reduce((s, c) => {
        const p = tp[c] / Math.max(1, predTotals[c]);
        const r = tp[c] / Math.max(1, totals[c]);
        return s + (p + r > 0 ? (2 * p * r) / (p + r) : 0);
      }, 0) / Math.max(1, activeClasses.length);

    latenciesUs.sort((a, b) => a - b);
    const p50Us = latenciesUs[Math.floor(latenciesUs.length * 0.5)] || 0;
    const p95Us = latenciesUs[Math.floor(latenciesUs.length * 0.95)] || 0;

    return {
      head: headName,
      rows: rows.length,
      packBytes: this.packBytes(),
      accuracy: Number(((correct / Math.max(1, rows.length)) * 100).toFixed(2)),
      balancedAccuracy: Number((balancedAcc * 100).toFixed(2)),
      macroF1: Number((macroF1 * 100).toFixed(2)),
      confidentlyWrongRate: Number(((confidentlyWrong / Math.max(1, rows.length)) * 100).toFixed(2)),
      highConfCoverage: Number(((highConfTotal / Math.max(1, rows.length)) * 100).toFixed(2)),
      highConfAccuracy: Number(((highConfCorrect / Math.max(1, highConfTotal)) * 100).toFixed(2)),
      p50Us: Number(p50Us.toFixed(2)),
      p95Us: Number(p95Us.toFixed(2)),
    };
  }

  packBytes() {
    let total = 16;
    for (const head of this.heads.values()) {
      total += 8 + head.weights.byteLength + head.biases.byteLength;
    }
    return total;
  }

  toBytes() {
    const meta = {
      dim: this.dim,
      generation: this.generation,
      abstainLabel: this.abstainLabel,
      defaultThreshold: this.defaultThreshold,
      heads: [...this.heads.values()].map((h) => ({
        name: h.name,
        classes: h.classes,
        scale: h.scale,
      })),
    };
    const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
    let payloadBytes = 0;
    for (const h of this.heads.values()) {
      payloadBytes += h.weights.byteLength + h.biases.byteLength;
    }
    const buf = new Uint8Array(12 + metaBytes.byteLength + payloadBytes);
    const dv = new DataView(buf.buffer);
    buf.set(MAGIC, 0);
    dv.setUint16(4, FORMAT_VERSION, true);
    dv.setUint16(6, this.heads.size, true);
    dv.setUint32(8, metaBytes.byteLength, true);
    buf.set(metaBytes, 12);
    let off = 12 + metaBytes.byteLength;
    for (const h of this.heads.values()) {
      buf.set(new Uint8Array(h.weights.buffer, h.weights.byteOffset, h.weights.byteLength), off);
      off += h.weights.byteLength;
      buf.set(new Uint8Array(h.biases.buffer, h.biases.byteOffset, h.biases.byteLength), off);
      off += h.biases.byteLength;
    }
    return buf;
  }

  static fromBytes(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const isNew = MAGIC.every((b, i) => u8[i] === b);
    const isLegacy = LEGACY_MAGIC.every((b, i) => u8[i] === b);
    if (!isNew && !isLegacy) throw new Error("Invalid EdgeClassifier pack magic");
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const metaLen = dv.getUint32(8, true);
    const meta = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + metaLen)));
    const heads = {};
    for (const h of meta.heads) heads[h.name] = h.classes;
    const eng = new EdgeClassifier({
      dim: meta.dim,
      generation: meta.generation,
      abstainLabel: meta.abstainLabel ?? null,
      threshold: meta.defaultThreshold ?? 1.8,
      heads,
    });
    let off = 12 + metaLen;
    for (const hm of meta.heads) {
      const h = eng.heads.get(hm.name);
      h.scale = hm.scale;
      const wLen = h.classes.length * eng.dim;
      h.weights = new Int8Array(u8.slice(off, off + wLen).buffer);
      off += wLen;
      const bLen = h.classes.length;
      h.biases = new Int8Array(u8.slice(off, off + bLen).buffer);
      off += bLen;
    }
    return eng;
  }
}
