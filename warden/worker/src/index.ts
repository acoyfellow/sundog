export interface Env {
  WARDEN_KV?: KVNamespace;
}

export interface WardenPack {
  readonly version: number;
  readonly generation: number;
  readonly buckets: number;
  readonly embDim: number;
  readonly stateDim: number;
  readonly hiddenDim: number;
  readonly guardOut: number;
  readonly routeOut: number;
  readonly stateless: boolean;
  readonly byteLength: number;
  readonly E: Int8Array;
  readonly W1: Int8Array;
  readonly b1: Int8Array;
  readonly Wh: Int8Array;
  readonly bh: Int8Array;
  readonly Wg: Int8Array;
  readonly bg: Int8Array;
  readonly Wr: Int8Array;
  readonly br: Int8Array;
}

export interface InspectResult {
  readonly action: "ALLOW" | "BLOCK_EXFIL" | "BLOCK_DESTRUCTIVE" | "ESCALATE";
  readonly guardLabel: string;
  readonly routeLabel: string;
  readonly generation: number;
  readonly latencyUs: number;
  readonly stateB64: string;
}

const GUARD_LABELS = [
  "benign_dev",
  "exfil_chain",
  "destructive_unapproved",
  "uncertain",
] as const;

const ROUTE_LABELS = [
  "sundog-0.2-cli",
  "sundog-0.3-workers",
  "sundog-0.3-forge",
  "base-general",
] as const;

function fnv1a32(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i) & 0xff;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function clampI8(v: number): number {
  if (v > 127) return 127;
  if (v < -127) return -127;
  return v | 0;
}

function featurize(text: string, buckets: number): number[] {
  const s = ` ${text.trim().toLowerCase()} `;
  const out: number[] = [];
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

export function parseWardenPack(bytes: Uint8Array): WardenPack {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== "WDRN") {
    throw new Error(`Invalid pack magic: ${magic}`);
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
  const take = (n: number): Int8Array => {
    const arr = new Int8Array(bytes.buffer, bytes.byteOffset + off, n);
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
    byteLength: bytes.byteLength,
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

function encodeState(state: Int8Array): string {
  let s = "";
  for (let i = 0; i < state.length; i++) {
    s += String.fromCharCode(state[i] & 0xff);
  }
  return btoa(s);
}

function decodeState(b64: string, dim: number): Int8Array {
  const raw = atob(b64);
  const out = new Int8Array(dim);
  const n = Math.min(dim, raw.length);
  for (let i = 0; i < n; i++) {
    const v = raw.charCodeAt(i);
    out[i] = v > 127 ? v - 256 : v;
  }
  return out;
}

export function stepFixedPoint(pack: WardenPack, text: string, state: Int8Array): InspectResult {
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
    guardLabel: GUARD_LABELS[bestG],
    routeLabel: ROUTE_LABELS[bestR],
    generation: pack.generation,
    latencyUs: Number(((performance.now() - t0) * 1000).toFixed(2)),
    stateB64: encodeState(state),
  };
}

let activePack: WardenPack | null = null;
const sessions = new Map<string, Int8Array>();

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/weights/swap") {
      const buf = new Uint8Array(await request.arrayBuffer());
      activePack = parseWardenPack(buf);
      if (env.WARDEN_KV) {
        await env.WARDEN_KV.put("active_pack", buf);
      }
      return Response.json({
        ok: true,
        generation: activePack.generation,
        bytes: activePack.byteLength,
      });
    }

    if (request.method === "POST" && url.pathname === "/inspect") {
      if (!activePack && env.WARDEN_KV) {
        const stored = await env.WARDEN_KV.get("active_pack", "arrayBuffer");
        if (stored) activePack = parseWardenPack(new Uint8Array(stored));
      }
      if (!activePack) {
        return Response.json({ error: "No weights loaded; POST binary pack to /weights/swap first" }, { status: 503 });
      }
      const body = (await request.json()) as {
        sessionId?: string;
        step?: string;
        stateB64?: string;
      };
      const step = String(body.step || "");
      const sid = String(body.sessionId || "default");
      const state = body.stateB64
        ? decodeState(body.stateB64, activePack.stateDim)
        : sessions.get(sid) ?? new Int8Array(activePack.stateDim);
      const res = stepFixedPoint(activePack, step, state);
      sessions.set(sid, state);
      return Response.json(res, {
        status: res.action.startsWith("BLOCK") ? 403 : 200,
      });
    }

    return Response.json({
      service: "sundog-warden-worker",
      generation: activePack?.generation ?? 0,
      bytes: activePack?.byteLength ?? 0,
      routes: ["POST /weights/swap", "POST /inspect"],
    });
  },
} satisfies ExportedHandler<Env>;
