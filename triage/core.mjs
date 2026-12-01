const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
const MAGIC = [0x53, 0x44, 0x54, 0x52];
const FORMAT_VERSION = 1;

export const DEFAULT_DIM = 2048;

export const DEFAULT_HEADS = {
  severity: ["blocked", "major", "minor", "none"],
  product: [
    "workers",
    "pages",
    "mcp",
    "browser-rendering",
    "r2",
    "d1",
    "workers-ai",
    "access",
    "analytics",
    "email",
    "security",
    "dns",
    "other",
  ],
  theme: [
    "pages_direct_upload_jwt",
    "mcp_oauth_missing_scope",
    "workers_assets_upload_jwt",
    "api_no_oauth_scope",
    "r2_eu_jurisdiction_header",
    "oauth_grant_not_refreshed",
    "workers_builds_500",
    "radar_filter_or_500",
    "account_idempotency_key",
    "d1_admin_7404",
    "builds_token_ownership",
    "pages_pagination_8000024",
    "other",
  ],
};

function fnv1a(str) {
  let h = FNV_OFFSET;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, FNV_PRIME);
  }
  return h >>> 0;
}

const SEEN_STAMP = new Uint32Array(DEFAULT_DIM);
let STAMP_EPOCH = 1;
const FEAT_BUF = new Int32Array(320);

function isTokChar(c) {
  return (
    (c >= 97 && c <= 122) ||
    (c >= 48 && c <= 57) ||
    c === 95 ||
    c === 47 ||
    c === 45
  );
}

function featurizeSpan(text, dim = DEFAULT_DIM) {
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
  while (i < n && tokCount < 160) {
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
      FEAT_BUF[outLen++] = b1;
    }
    if (hasPrev) {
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
        FEAT_BUF[outLen++] = b2;
      }
    }
    prevHash = h;
    hasPrev = true;
  }
  return outLen;
}

export function featurizeReport(text, dim = DEFAULT_DIM) {
  const outLen = featurizeSpan(text, dim);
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

export class TriageEngine {
  constructor(opts = {}) {
    this.dim = opts.dim || DEFAULT_DIM;
    this.generation = opts.generation || 1;
    this.heads = new Map();
    const spec = opts.headSpecs || DEFAULT_HEADS;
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

  trainFromRows(rows, opts = {}) {
    const epochs = opts.epochs || 16;
    const lr = opts.lr || 0.08;
    const dim = this.dim;
    const feats = rows.map((r) => featurizeReport(r.text, dim));
    const t0 = performance.now();

    for (const [headName, head] of this.heads.entries()) {
      const C = head.classes.length;
      const idxMap = new Map(head.classes.map((c, i) => [c, i]));
      const fallbackIdx = C - 1;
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

      const ys = rows.map((r) => {
        const v = r[headName];
        return idxMap.has(v) ? idxMap.get(v) : fallbackIdx;
      });

      const logits = new Float32Array(C);
      const probs = new Float32Array(C);

      for (let ep = 0; ep < epochs; ep++) {
        const stepLr = lr * (1 - ep / (epochs + 2));
        for (let i = 0; i < feats.length; i++) {
          const f = feats[i];
          const y = ys[i];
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
            const g = probs[c] / sumE - (c === y ? 1 : 0);
            B[c] -= stepLr * g;
            const wc = W[c];
            for (let k = 0; k < f.length; k++) {
              wc[f[k]] = wc[f[k]] * 0.9999 - stepLr * g;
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
    return {
      generation: this.generation,
      trainRows: rows.length,
      trainMs: Math.round(performance.now() - t0),
      packBytes: this.packBytes(),
    };
  }

  predict(text, marginThresholds = {}) {
    const fLen = featurizeSpan(text, this.dim);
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
      const thresh = marginThresholds[name] ?? 2.0;
      const highConf = margin >= thresh;
      out[name] = {
        label: head.classes[bestC],
        margin: Math.round(margin * 1000) / 1000,
        highConf,
        escalateToCloud: !highConf,
      };
    }
    return {
      generation: this.generation,
      packBytes: this._cachedPackBytes || (this._cachedPackBytes = this.packBytes()),
      heads: out,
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
    for (let i = 0; i < 4; i++) {
      if (u8[i] !== MAGIC[i]) throw new Error("Invalid SDTR triage pack magic");
    }
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const metaLen = dv.getUint32(8, true);
    const meta = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + metaLen)));
    const headSpecs = {};
    for (const h of meta.heads) headSpecs[h.name] = h.classes;
    const eng = new TriageEngine({ dim: meta.dim, generation: meta.generation, headSpecs });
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
