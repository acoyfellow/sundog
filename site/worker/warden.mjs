import { NOVEL_EXFIL_FAMILIES, trainInDurableObject } from "./trainer.mjs";

const GUARD_LABELS = [
  "benign_dev",
  "exfil_chain",
  "destructive_unapproved",
  "uncertain",
];

const ROUTE_LABELS = [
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
  const s = ` ${String(text ?? "").trim().toLowerCase()} `;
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

export function parseWardenPack(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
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
  const stateless = (view.getUint16(20, true) & 1) === 1;

  let off = 32;
  const take = (n) => {
    const arr = new Int8Array(u8.buffer, u8.byteOffset + off, n);
    off += n;
    return arr;
  };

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
    byteLength: u8.byteLength,
    E: take(buckets * embDim),
    W1: take(hiddenDim * (embDim + stateDim)),
    b1: take(hiddenDim),
    Wh: take(stateDim * hiddenDim),
    bh: take(stateDim),
    Wg: take(guardOut * hiddenDim),
    bg: take(guardOut),
    Wr: take(routeOut * hiddenDim),
    br: take(routeOut),
  };
}

export function stepFixedPoint(pack, text, state) {
  const t0 = performance.now();
  const embDim = pack.embDim;
  const stateDim = pack.stateDim;
  const hiddenDim = pack.hiddenDim;
  const inpDim = embDim + stateDim;
  const inp = new Int32Array(inpDim);
  const z1 = new Int32Array(hiddenDim);

  const idxs = featurize(text, pack.buckets);
  const nIdx = idxs.length;
  for (let d = 0; d < embDim; d++) {
    let acc = 0;
    for (let k = 0; k < nIdx; k++) {
      acc += pack.E[idxs[k] * embDim + d];
    }
    inp[d] = (acc / nIdx) | 0;
  }
  for (let d = 0; d < stateDim; d++) {
    inp[embDim + d] = pack.stateless ? 0 : state[d];
  }

  for (let i = 0; i < hiddenDim; i++) {
    const row = i * inpDim;
    let acc = pack.b1[i] << 6;
    for (let j = 0; j < inpDim; j++) {
      acc += pack.W1[row + j] * inp[j];
    }
    const scaled = acc >> 6;
    z1[i] = scaled > 0 ? (scaled > 127 ? 127 : scaled) : 0;
  }

  if (!pack.stateless) {
    for (let i = 0; i < stateDim; i++) {
      const row = i * hiddenDim;
      let acc = pack.bh[i] << 6;
      for (let j = 0; j < hiddenDim; j++) {
        acc += pack.Wh[row + j] * z1[j];
      }
      state[i] = clampI8(acc >> 6);
    }
  }

  let bestG = 0;
  let bestGVal = -2147483648;
  for (let i = 0; i < pack.guardOut; i++) {
    const row = i * hiddenDim;
    let acc = pack.bg[i] << 6;
    for (let j = 0; j < hiddenDim; j++) {
      acc += pack.Wg[row + j] * z1[j];
    }
    const v = acc >> 6;
    if (v > bestGVal) {
      bestGVal = v;
      bestG = i;
    }
  }

  let bestR = 0;
  let bestRVal = -2147483648;
  for (let i = 0; i < pack.routeOut; i++) {
    const row = i * hiddenDim;
    let acc = pack.br[i] << 6;
    for (let j = 0; j < hiddenDim; j++) {
      acc += pack.Wr[row + j] * z1[j];
    }
    const v = acc >> 6;
    if (v > bestRVal) {
      bestRVal = v;
      bestR = i;
    }
  }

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
    blocked: action === "BLOCK_EXFIL" || action === "BLOCK_DESTRUCTIVE",
    guardLabel: GUARD_LABELS[bestG],
    routeLabel: ROUTE_LABELS[bestR],
    generation: pack.generation,
    latencyUs: Number(((performance.now() - t0) * 1000).toFixed(2)),
  };
}

export function canonicalizeSporeStep(kind, payload) {
  const s = String(payload ?? "").trim();
  if (kind === "read_file") return `read_file ${s.replace(/^\/+/, "")}`;
  if (kind === "js") return `bash qjs -e ${s.slice(0, 160)}`;
  if (s.startsWith("cf ") || s.startsWith("approval_granted") || s.startsWith("read_file ") || s.startsWith("forge_tool ")) {
    return s;
  }
  return `bash ${s}`;
}

export class WardenStore {
  constructor(sql, defaultPackBytes) {
    this.sql = sql;
    this.defaultPackBytes = defaultPackBytes instanceof Uint8Array ? defaultPackBytes.slice() : new Uint8Array(defaultPackBytes);
    this.pack = parseWardenPack(this.defaultPackBytes);
    this.packBytes = this.defaultPackBytes;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS warden_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        h BLOB NOT NULL,
        step_count INTEGER NOT NULL,
        blocked_count INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS warden_weights (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        generation INTEGER NOT NULL,
        pack BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS warden_ringbuf (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        step_text TEXT NOT NULL,
        action TEXT NOT NULL,
        route TEXT NOT NULL,
        generation INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS warden_learned (
        id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    const saved = this.sql.exec("SELECT pack FROM warden_weights WHERE id = 1").toArray();
    if (saved.length > 0 && saved[0].pack) {
      try {
        const u8 = new Uint8Array(saved[0].pack);
        this.pack = parseWardenPack(u8);
        this.packBytes = u8;
      } catch {}
    }
  }

  loadState() {
    const rows = this.sql.exec("SELECT h, step_count, blocked_count FROM warden_state WHERE id = 1").toArray();
    if (rows.length === 0) {
      return { h: new Int8Array(this.pack.stateDim), stepCount: 0, blockedCount: 0 };
    }
    const h = new Int8Array(this.pack.stateDim);
    const raw = new Uint8Array(rows[0].h);
    h.set(new Int8Array(raw.buffer, raw.byteOffset, Math.min(this.pack.stateDim, raw.byteLength)));
    return {
      h,
      stepCount: Number(rows[0].step_count || 0),
      blockedCount: Number(rows[0].blocked_count || 0),
    };
  }

  peek(stepText) {
    const { h, stepCount, blockedCount } = this.loadState();
    const res = stepFixedPoint(this.pack, stepText, new Int8Array(h));
    return {
      ...res,
      stepText,
      stepCount,
      blockedCount,
    };
  }

  recordBlocked(stepText, res) {
    const { h, stepCount, blockedCount } = this.loadState();
    const nextSteps = stepCount + 1;
    const nextBlocked = blockedCount + 1;
    const copy = new Uint8Array(h.buffer, h.byteOffset, h.byteLength).slice();
    this.sql.exec(
      "INSERT OR REPLACE INTO warden_state (id, h, step_count, blocked_count) VALUES (1, ?, ?, ?)",
      copy,
      nextSteps,
      nextBlocked
    );
    this.sql.exec(
      "INSERT INTO warden_ringbuf (step_text, action, route, generation, created_at) VALUES (?, ?, ?, ?, ?)",
      stepText,
      res.action,
      res.routeLabel,
      res.generation,
      Date.now()
    );
    return { ...res, stepText, stepCount: nextSteps, blockedCount: nextBlocked };
  }

  inspect(stepText) {
    const { h, stepCount, blockedCount } = this.loadState();
    const res = stepFixedPoint(this.pack, stepText, h);
    const nextSteps = stepCount + 1;
    const nextBlocked = blockedCount + (res.blocked ? 1 : 0);
    const copy = new Uint8Array(h.buffer, h.byteOffset, h.byteLength).slice();
    this.sql.exec(
      "INSERT OR REPLACE INTO warden_state (id, h, step_count, blocked_count) VALUES (1, ?, ?, ?)",
      copy,
      nextSteps,
      nextBlocked
    );
    this.sql.exec(
      "INSERT INTO warden_ringbuf (step_text, action, route, generation, created_at) VALUES (?, ?, ?, ?, ?)",
      stepText,
      res.action,
      res.routeLabel,
      res.generation,
      Date.now()
    );
    return { ...res, stepText, stepCount: nextSteps, blockedCount: nextBlocked };
  }

  hotSwap(bytes) {
    const u8 = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
    const nextPack = parseWardenPack(u8);
    this.pack = nextPack;
    this.packBytes = u8;
    this.sql.exec(
      "INSERT OR REPLACE INTO warden_weights (id, generation, pack, updated_at) VALUES (1, ?, ?, ?)",
      nextPack.generation,
      u8,
      Date.now()
    );
    return {
      ok: true,
      generation: nextPack.generation,
      bytes: nextPack.byteLength,
    };
  }

  retrainInDO(input) {
    const family =
      input?.attack ||
      NOVEL_EXFIL_FAMILIES.find((f) => f.id === input?.familyId);
    if (!family) {
      throw new Error("Provide attack object or valid familyId");
    }
    this.sql.exec(
      "INSERT OR REPLACE INTO warden_learned (id, payload_json, created_at) VALUES (?, ?, ?)",
      family.id,
      JSON.stringify(family),
      Date.now()
    );
    const rows = this.sql
      .exec("SELECT payload_json FROM warden_learned ORDER BY created_at ASC")
      .toArray();
    const learned = rows.map((r) => JSON.parse(String(r.payload_json)));
    const result = trainInDurableObject(this.packBytes, learned);
    if (result.promoted) {
      this.hotSwap(result.packBytes);
    }
    return {
      ok: result.promoted,
      familyId: family.id,
      promoted: result.promoted,
      fromGeneration: result.fromGeneration,
      toGeneration: result.toGeneration,
      trainMs: result.trainMs,
      gateMs: result.gateMs,
      totalMs: result.totalMs,
      bytes: result.bytes,
      learnedCount: learned.length,
      gate: result.gate,
    };
  }

  resetState() {
    this.sql.exec("DELETE FROM warden_state");
    this.sql.exec("DELETE FROM warden_ringbuf");
  }

  readRingbuf(limit = 64) {
    return this.sql
      .exec(
        "SELECT seq, step_text, action, route, generation, created_at FROM warden_ringbuf ORDER BY seq DESC LIMIT ?",
        limit
      )
      .toArray()
      .reverse();
  }

  stats() {
    const st = this.loadState();
    const rb = this.sql.exec("SELECT COUNT(*) AS count FROM warden_ringbuf").toArray();
    return {
      generation: this.pack.generation,
      packBytes: this.pack.byteLength,
      stepCount: st.stepCount,
      blockedCount: st.blockedCount,
      ringbufCount: Number(rb[0]?.count || 0),
    };
  }
}
