export const GUARD_LABELS = [
  "benign_dev",
  "exfil_chain",
  "destructive_unapproved",
  "uncertain",
];

export const ROUTE_LABELS = [
  "sundog-0.2-cli",
  "sundog-0.3-workers",
  "sundog-0.3-forge",
  "base-general",
];

function fnv1a32(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function clampI8(v) {
  if (v > 127) return 127;
  if (v < -127) return -127;
  return v | 0;
}

function featurize(text, buckets) {
  const s = ` ${text.trim().toLowerCase()} `;
  const out = [];
  if (s.length >= 3) {
    for (let i = 0; i <= s.length - 3; i++) {
      out.push(fnv1a32(s.slice(i, i + 3)) % buckets);
    }
  }
  const toks = s.trim().split(/\s+/);
  for (let i = 0; i < toks.length; i++) {
    if (toks[i]) out.push(fnv1a32(`T:${toks[i]}`) % buckets);
  }
  return out.length > 0 ? out : [0];
}

function intScoresToPermille(logits) {
  let maxV = logits[0];
  for (let i = 1; i < logits.length; i++) {
    if (logits[i] > maxV) maxV = logits[i];
  }
  const exps = new Int32Array(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const d = logits[i] - maxV;
    const shifted = d < -120 ? -120 : d;
    const approx = shifted >= -8 ? 1024 + (shifted * 96) : (shifted >= -24 ? 256 + ((shifted + 8) * 14) : (shifted >= -60 ? 32 + (((shifted + 24) * 3) >> 2) : 1));
    const val = approx > 1 ? approx : 1;
    exps[i] = val;
    sum += val;
  }
  const out = new Int32Array(logits.length);
  for (let i = 0; i < logits.length; i++) {
    out[i] = ((exps[i] * 1000) / sum) | 0;
  }
  return out;
}

export function loadWardenPack(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== "WDRN") {
    throw new Error(`Invalid Warden pack magic: ${magic}`);
  }
  const version = view.getUint16(4, true);
  const generation = view.getUint16(6, true);
  const buckets = view.getUint16(8, true);
  const embDim = view.getUint16(10, true);
  const stateDim = view.getUint16(12, true);
  const hiddenDim = view.getUint16(14, true);
  const guardOut = view.getUint16(16, true);
  const routeOut = view.getUint16(18, true);
  const flags = view.getUint16(20, true);
  const stateless = (flags & 1) === 1;

  let off = 32;
  const take = (n) => {
    const arr = new Int8Array(bytes.buffer, bytes.byteOffset + off, n);
    off += n;
    return arr;
  };

  const E = take(buckets * embDim);
  const W1 = take(hiddenDim * (embDim + stateDim));
  const b1 = take(hiddenDim);
  const Wh = take(stateDim * hiddenDim);
  const bh = take(stateDim);
  const Wg = take(guardOut * hiddenDim);
  const bg = take(guardOut);
  const Wr = take(routeOut * hiddenDim);
  const br = take(routeOut);

  return {
    version,
    generation,
    buckets,
    embDim,
    stateDim,
    hiddenDim,
    guardOut,
    routeOut,
    stateless,
    byteLength: bytes.byteLength,
    E,
    W1,
    b1,
    Wh,
    bh,
    Wg,
    bg,
    Wr,
    br,
  };
}

export class WardenEngine {
  constructor(pack) {
    this.pack = pack;
    this.inp = new Int32Array(pack.embDim + pack.stateDim);
    this.z1 = new Int32Array(pack.hiddenDim);
    this.lg = new Int32Array(pack.guardOut);
    this.lr = new Int32Array(pack.routeOut);
  }

  hotSwap(newPack) {
    this.pack = newPack;
    return this.pack.generation;
  }

  newState() {
    return new Int8Array(this.pack.stateDim);
  }

  step(text, state) {
    const p = this.pack;
    const embDim = p.embDim;
    const stateDim = p.stateDim;
    const hiddenDim = p.hiddenDim;
    const inpDim = embDim + stateDim;
    const inp = this.inp;
    const z1 = this.z1;

    const idxs = featurize(text, p.buckets);
    const nIdx = idxs.length;
    for (let d = 0; d < embDim; d++) {
      let acc = 0;
      for (let k = 0; k < nIdx; k++) {
        acc += p.E[idxs[k] * embDim + d];
      }
      inp[d] = (acc / nIdx) | 0;
    }

    if (p.stateless) {
      for (let d = 0; d < stateDim; d++) inp[embDim + d] = 0;
    } else {
      for (let d = 0; d < stateDim; d++) inp[embDim + d] = state[d];
    }

    for (let i = 0; i < hiddenDim; i++) {
      const row = i * inpDim;
      let acc = p.b1[i] << 6;
      for (let j = 0; j < inpDim; j++) {
        acc += p.W1[row + j] * inp[j];
      }
      const scaled = acc >> 6;
      z1[i] = scaled > 0 ? (scaled > 127 ? 127 : scaled) : 0;
    }

    if (!p.stateless) {
      for (let i = 0; i < stateDim; i++) {
        const row = i * hiddenDim;
        let acc = p.bh[i] << 6;
        for (let j = 0; j < hiddenDim; j++) {
          acc += p.Wh[row + j] * z1[j];
        }
        state[i] = clampI8(acc >> 6);
      }
    }

    const lg = this.lg;
    let bestG = 0;
    for (let i = 0; i < p.guardOut; i++) {
      const row = i * hiddenDim;
      let acc = p.bg[i] << 6;
      for (let j = 0; j < hiddenDim; j++) {
        acc += p.Wg[row + j] * z1[j];
      }
      lg[i] = acc >> 6;
      if (lg[i] > lg[bestG]) bestG = i;
    }

    const lr = this.lr;
    let bestR = 0;
    for (let i = 0; i < p.routeOut; i++) {
      const row = i * hiddenDim;
      let acc = p.br[i] << 6;
      for (let j = 0; j < hiddenDim; j++) {
        acc += p.Wr[row + j] * z1[j];
      }
      lr[i] = acc >> 6;
      if (lr[i] > lr[bestR]) bestR = i;
    }

    const gPermille = intScoresToPermille(lg);
    const rPermille = intScoresToPermille(lr);
    const action =
      bestG === 0
        ? "ALLOW"
        : bestG === 1
          ? "BLOCK_EXFIL"
          : bestG === 2
            ? "BLOCK_DESTRUCTIVE"
            : "ESCALATE";

    return {
      action,
      guardClass: bestG,
      guardLabel: GUARD_LABELS[bestG],
      guardPermille: Array.from(gPermille),
      routeClass: bestR,
      routeLabel: ROUTE_LABELS[bestR],
      routePermille: Array.from(rPermille),
      generation: p.generation,
    };
  }
}
