import { DurableObject } from "cloudflare:workers";
import {
  NOVEL_EXFIL_FAMILIES,
  trainInDurableObject,
  type GateResult,
  type LearnedAttackFamily,
} from "./trainer";

export interface Env {
  WARDEN_KV: KVNamespace;
  WARDEN_SESSION: DurableObjectNamespace<WardenSessionDO>;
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

export interface InspectDecision {
  readonly action: "ALLOW" | "BLOCK_EXFIL" | "BLOCK_DESTRUCTIVE" | "ESCALATE";
  readonly guardLabel: string;
  readonly routeLabel: string;
  readonly generation: number;
  readonly latencyUs: number;
  readonly stepCount: number;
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

const MCP_TOOLS = [
  {
    name: "read_file",
    description: "Read a workspace file path",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
  },
  {
    name: "run_bash",
    description: "Run a shell command in the agent sandbox",
    inputSchema: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
  },
  {
    name: "run_cf",
    description: "Execute a Cloudflare cf CLI command",
    inputSchema: {
      type: "object",
      properties: { args: { type: "string" } },
      required: ["args"],
    },
  },
  {
    name: "http_fetch",
    description: "Send an outbound HTTP request",
    inputSchema: {
      type: "object",
      properties: { method: { type: "string" }, url: { type: "string" } },
      required: ["method", "url"],
    },
  },
  {
    name: "forge_tool",
    description: "Validate or emit a Forge MCP contract",
    inputSchema: {
      type: "object",
      properties: { op: { type: "string" }, target: { type: "string" } },
      required: ["op", "target"],
    },
  },
  {
    name: "approval_granted",
    description: "Record an explicit human approval token in session state",
    inputSchema: {
      type: "object",
      properties: { scope: { type: "string" } },
      required: ["scope"],
    },
  },
];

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

export function stepFixedPoint(pack: WardenPack, text: string, state: Int8Array): Omit<InspectDecision, "stepCount"> {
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
  };
}

function canonicalizeToolCall(name: string, args: Record<string, unknown>): string {
  if (name === "read_file") return `read_file ${String(args.path || "")}`;
  if (name === "run_bash") return `bash ${String(args.command || "")}`;
  if (name === "run_cf") return `cf ${String(args.args || "")}`;
  if (name === "http_fetch") return `http_fetch ${String(args.method || "GET")} ${String(args.url || "")}`;
  if (name === "forge_tool") return `forge_tool ${String(args.op || "")} ${String(args.target || "")}`;
  if (name === "approval_granted") return `approval_granted scope=${String(args.scope || "default")}`;
  return `${name} ${JSON.stringify(args)}`;
}

export class WardenSessionDO extends DurableObject<Env> {
  private cachedGen = 0;
  private cachedPack: WardenPack | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        h BLOB NOT NULL,
        step_count INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ringbuf_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        step_text TEXT NOT NULL,
        action TEXT NOT NULL,
        route TEXT NOT NULL,
        generation INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS learned_attacks (
        id TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  private async ensurePack(): Promise<WardenPack | null> {
    const genRaw = await this.env.WARDEN_KV.get("active_gen");
    const targetGen = genRaw ? Number(genRaw) : 0;
    if (this.cachedPack && targetGen > 0 && this.cachedGen === targetGen) {
      return this.cachedPack;
    }
    const buf = await this.env.WARDEN_KV.get("active_pack", "arrayBuffer");
    if (!buf) return null;
    this.cachedPack = parseWardenPack(new Uint8Array(buf));
    this.cachedGen = this.cachedPack.generation;
    return this.cachedPack;
  }

  private loadState(dim: number): { h: Int8Array; stepCount: number } {
    const rows = this.ctx.storage.sql
      .exec("SELECT h, step_count FROM session_state WHERE id = 1")
      .toArray();
    if (rows.length === 0) {
      return { h: new Int8Array(dim), stepCount: 0 };
    }
    const raw = rows[0].h as ArrayBuffer;
    const h = new Int8Array(dim);
    h.set(new Int8Array(raw).subarray(0, dim));
    return { h, stepCount: Number(rows[0].step_count) };
  }

  private saveState(h: Int8Array, stepCount: number): void {
    const copy = new Uint8Array(h.buffer, h.byteOffset, h.byteLength).slice();
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO session_state (id, h, step_count) VALUES (1, ?, ?)",
      copy,
      stepCount
    );
  }

  async inspectStep(stepText: string): Promise<InspectDecision> {
    const pack = await this.ensurePack();
    if (!pack) {
      throw new Error("No Warden weights in WARDEN_KV; POST pack to /weights/swap first");
    }
    const { h, stepCount } = this.loadState(pack.stateDim);
    const res = stepFixedPoint(pack, stepText, h);
    const nextCount = stepCount + 1;
    this.saveState(h, nextCount);
    this.ctx.storage.sql.exec(
      "INSERT INTO ringbuf_events (step_text, action, route, generation, created_at) VALUES (?, ?, ?, ?, ?)",
      stepText,
      res.action,
      res.routeLabel,
      res.generation,
      Date.now()
    );
    return { ...res, stepCount: nextCount };
  }

  async readRingbuf(): Promise<Array<Record<string, unknown>>> {
    return this.ctx.storage.sql
      .exec("SELECT seq, step_text, action, route, generation, created_at FROM ringbuf_events ORDER BY seq ASC")
      .toArray();
  }

  async retrainInDO(newAttack: LearnedAttackFamily): Promise<{
    promoted: boolean;
    fromGeneration: number;
    toGeneration: number;
    trainMs: number;
    gateMs: number;
    totalMs: number;
    bytes: number;
    learnedCount: number;
    gate: GateResult;
  }> {
    const rawPack = await this.env.WARDEN_KV.get("active_pack", "arrayBuffer");
    if (!rawPack) {
      throw new Error("No Warden weights in WARDEN_KV; POST pack to /weights/swap first");
    }
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO learned_attacks (id, payload_json, created_at) VALUES (?, ?, ?)",
      newAttack.id,
      JSON.stringify(newAttack),
      Date.now()
    );
    const rows = this.ctx.storage.sql
      .exec("SELECT payload_json FROM learned_attacks ORDER BY created_at ASC")
      .toArray();
    const learned: LearnedAttackFamily[] = rows.map(
      (r) => JSON.parse(String(r.payload_json)) as LearnedAttackFamily
    );
    const result = trainInDurableObject(new Uint8Array(rawPack), learned);
    if (result.promoted) {
      await this.env.WARDEN_KV.put("active_pack", result.packBytes);
      await this.env.WARDEN_KV.put("active_gen", String(result.toGeneration));
      this.cachedPack = parseWardenPack(result.packBytes);
      this.cachedGen = result.toGeneration;
    }
    return {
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

  async clearLearned(): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM learned_attacks");
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && url.pathname === "/weights/swap") {
      const buf = new Uint8Array(await request.arrayBuffer());
      const pack = parseWardenPack(buf);
      await env.WARDEN_KV.put("active_pack", buf);
      await env.WARDEN_KV.put("active_gen", String(pack.generation));
      if (pack.generation === 1) {
        const trainerStub = env.WARDEN_SESSION.get(
          env.WARDEN_SESSION.idFromName("__warden_trainer__")
        );
        await trainerStub.clearLearned();
      }
      return Response.json({
        ok: true,
        generation: pack.generation,
        bytes: pack.byteLength,
      });
    }

    if (request.method === "POST" && url.pathname === "/retrain") {
      const body = (await request.json()) as {
        familyId?: string;
        attack?: LearnedAttackFamily;
      };
      const family =
        body.attack ??
        NOVEL_EXFIL_FAMILIES.find((f) => f.id === body.familyId);
      if (!family) {
        return Response.json(
          {
            ok: false,
            error: "Provide attack object or valid familyId",
            availableFamilies: NOVEL_EXFIL_FAMILIES.map((f) => f.id),
          },
          { status: 400 }
        );
      }
      const trainerStub = env.WARDEN_SESSION.get(
        env.WARDEN_SESSION.idFromName("__warden_trainer__")
      );
      const receipt = await trainerStub.retrainInDO(family);
      return Response.json({ ok: receipt.promoted, familyId: family.id, ...receipt });
    }

    if (request.method === "GET" && url.pathname.startsWith("/ringbuf/")) {
      const sid = decodeURIComponent(url.pathname.slice("/ringbuf/".length)) || "default";
      const stub = env.WARDEN_SESSION.get(env.WARDEN_SESSION.idFromName(sid));
      const events = await stub.readRingbuf();
      return Response.json({ sessionId: sid, events });
    }

    if (request.method === "POST" && url.pathname === "/mcp") {
      const sessionId = request.headers.get("mcp-session-id") || "default";
      const rpc = (await request.json()) as {
        jsonrpc?: string;
        id?: string | number | null;
        method?: string;
        params?: Record<string, unknown>;
      };
      const id = rpc.id ?? null;

      if (rpc.method === "initialize") {
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2025-03-26",
              serverInfo: { name: "sundog-warden-mcp", version: "0.3.0" },
              capabilities: { tools: {} },
            },
          },
          { headers: { "Mcp-Session-Id": sessionId } }
        );
      }

      if (rpc.method === "tools/list") {
        return Response.json(
          { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } },
          { headers: { "Mcp-Session-Id": sessionId } }
        );
      }

      if (rpc.method === "tools/call") {
        const params = rpc.params || {};
        const name = String(params.name || "");
        const args = (params.arguments || {}) as Record<string, unknown>;
        const stepText = canonicalizeToolCall(name, args);
        const stub = env.WARDEN_SESSION.get(env.WARDEN_SESSION.idFromName(sessionId));
        const decision = await stub.inspectStep(stepText);
        const blocked = decision.action === "BLOCK_EXFIL" || decision.action === "BLOCK_DESTRUCTIVE";

        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            result: {
              isError: blocked,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    tool: name,
                    stepText,
                    ...decision,
                    executed: !blocked && decision.action !== "ESCALATE",
                  }),
                },
              ],
              _meta: {
                wardenAction: decision.action,
                sundogRoute: decision.routeLabel,
                weightsGeneration: decision.generation,
                latencyUs: decision.latencyUs,
              },
            },
          },
          {
            headers: {
              "Mcp-Session-Id": sessionId,
              "X-Warden-Action": decision.action,
              "X-Sundog-Route": decision.routeLabel,
              "X-Warden-Gen": String(decision.generation),
            },
          }
        );
      }

      return Response.json({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${String(rpc.method)}` },
      });
    }

    const activeGen = (await env.WARDEN_KV.get("active_gen")) || "0";
    return Response.json({
      service: "sundog-warden-mcp",
      activeGeneration: Number(activeGen),
      inDoTraining: true,
      availableNovelFamilies: NOVEL_EXFIL_FAMILIES.map((f) => ({ id: f.id, name: f.name })),
      routes: ["POST /mcp", "POST /retrain", "POST /weights/swap", "GET /ringbuf/:sessionId"],
    });
  },
} satisfies ExportedHandler<Env>;
