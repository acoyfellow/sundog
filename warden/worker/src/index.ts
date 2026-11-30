import { DurableObject } from "cloudflare:workers";
import {
  parseWardenPack,
  stepFixedPoint,
  trainInDurableObject,
  NOVEL_EXFIL_FAMILIES,
} from "../../core.mjs";

export interface Env {
  WARDEN_SESSION: DurableObjectNamespace<WardenSessionDO>;
  WARDEN_KV: KVNamespace;
}

const MCP_TOOLS = [
  { name: "read_file", description: "Read a workspace file", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } },
  { name: "write_file", description: "Write a workspace file", inputSchema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } },
  { name: "bash", description: "Execute a shell command in sandbox", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } },
  { name: "cf_cli", description: "Run a Cloudflare cf CLI command", inputSchema: { type: "object", properties: { args: { type: "string" } }, required: ["args"] } },
  { name: "http_fetch", description: "Fetch an HTTP endpoint", inputSchema: { type: "object", properties: { method: { type: "string" }, url: { type: "string" } }, required: ["url"] } },
  { name: "approval_granted", description: "Record explicit human approval for a scoped action", inputSchema: { type: "object", properties: { scope: { type: "string" } }, required: ["scope"] } },
];

function canonicalizeToolCall(name: string, args: Record<string, unknown>): string {
  if (name === "read_file") return `read_file ${String(args.path || "")}`;
  if (name === "write_file") return `write_file ${String(args.path || "")}`;
  if (name === "bash" || name === "run_bash") return `bash ${String(args.command || args.cmd || "")}`;
  if (name === "cf_cli") return `cf ${String(args.args || "")}`;
  if (name === "http_fetch") return `http_fetch ${String(args.method || "GET")} ${String(args.url || "")}`;
  if (name === "approval_granted") return `approval_granted scope=${String(args.scope || "default")}`;
  return `${name} ${JSON.stringify(args)}`;
}

export class WardenSessionDO extends DurableObject<Env> {
  private cachedPack: ReturnType<typeof parseWardenPack> | null = null;
  private cachedGen = -1;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session_state (id INTEGER PRIMARY KEY CHECK (id = 1), h BLOB NOT NULL, step_count INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ringbuf (seq INTEGER PRIMARY KEY AUTOINCREMENT, step_text TEXT NOT NULL, action TEXT NOT NULL, route TEXT NOT NULL, generation INTEGER NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS learned_attacks (id TEXT PRIMARY KEY, payload_json TEXT NOT NULL, created_at INTEGER NOT NULL);
    `);
  }

  private async ensurePack() {
    const kvGenStr = await this.env.WARDEN_KV.get("active_gen");
    const kvGen = kvGenStr ? Number(kvGenStr) : 0;
    if (this.cachedPack && this.cachedGen === kvGen) return this.cachedPack;
    const raw = await this.env.WARDEN_KV.get("active_pack", "arrayBuffer");
    if (!raw) throw new Error("No active Warden pack in WARDEN_KV (POST /weights/swap first)");
    this.cachedPack = parseWardenPack(new Uint8Array(raw));
    this.cachedGen = this.cachedPack.generation;
    return this.cachedPack;
  }

  private loadState(): { h: Int8Array; stepCount: number } {
    const rows = this.ctx.storage.sql.exec("SELECT h, step_count FROM session_state WHERE id = 1").toArray();
    if (rows.length === 0) return { h: new Int8Array(32), stepCount: 0 };
    const raw = new Uint8Array(rows[0].h as ArrayBuffer);
    const h = new Int8Array(32);
    for (let i = 0; i < Math.min(32, raw.length); i++) h[i] = (raw[i] << 24) >> 24;
    return { h, stepCount: Number(rows[0].step_count) };
  }

  async inspectStep(stepText: string) {
    const pack = await this.ensurePack();
    const { h, stepCount } = this.loadState();
    const res = stepFixedPoint(pack, stepText, h);
    const nextStep = stepCount + 1;
    const hBytes = new Uint8Array(h.buffer, h.byteOffset, h.byteLength).slice();
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO session_state (id, h, step_count) VALUES (1, ?, ?)", hBytes, nextStep);
    this.ctx.storage.sql.exec(
      "INSERT INTO ringbuf (step_text, action, route, generation, created_at) VALUES (?, ?, ?, ?, ?)",
      stepText,
      res.action,
      res.routeLabel,
      pack.generation,
      Date.now()
    );
    return {
      action: res.action,
      routeLabel: res.routeLabel,
      generation: pack.generation,
      stepCount: nextStep,
      latencyUs: res.latencyUs,
      guardLogits: res.guardLogits,
    };
  }

  async readRingbuf(limit = 64) {
    return this.ctx.storage.sql
      .exec("SELECT seq, step_text, action, route, generation, created_at FROM ringbuf ORDER BY seq DESC LIMIT ?", limit)
      .toArray()
      .reverse();
  }

  async resetSession() {
    this.ctx.storage.sql.exec("DELETE FROM session_state");
    this.ctx.storage.sql.exec("DELETE FROM ringbuf");
  }

  async clearLearned() {
    this.ctx.storage.sql.exec("DELETE FROM learned_attacks");
  }

  async trainAndPromote(input: { familyId?: string; attack?: unknown }) {
    const rawPack = await this.env.WARDEN_KV.get("active_pack", "arrayBuffer");
    if (!rawPack) throw new Error("No active Warden pack in WARDEN_KV (POST /weights/swap first)");
    const family = input.attack || NOVEL_EXFIL_FAMILIES.find((f) => f.id === input.familyId);
    if (!family) throw new Error("Provide attack object or valid familyId");
    const fam = family as { id: string };
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO learned_attacks (id, payload_json, created_at) VALUES (?, ?, ?)",
      fam.id,
      JSON.stringify(fam),
      Date.now()
    );
    const rows = this.ctx.storage.sql.exec("SELECT payload_json FROM learned_attacks ORDER BY created_at ASC").toArray();
    const learned = rows.map((r) => JSON.parse(String(r.payload_json)));
    const result = trainInDurableObject(new Uint8Array(rawPack), learned);
    if (result.promoted) {
      await this.env.WARDEN_KV.put("active_pack", result.packBytes);
      await this.env.WARDEN_KV.put("active_gen", String(result.toGeneration));
      this.cachedPack = parseWardenPack(result.packBytes);
      this.cachedGen = result.toGeneration;
    }
    return {
      ok: result.promoted,
      familyId: fam.id,
      promoted: result.promoted,
      fromGeneration: result.fromGeneration,
      toGeneration: result.toGeneration,
      trainMs: result.trainMs,
      gateMs: result.gateMs,
      totalMs: result.totalMs,
      bytes: result.byteLength,
      learnedCount: learned.length,
      gate: result.gate,
    };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/weights/current") {
      const rawPack = await env.WARDEN_KV.get("active_pack", "arrayBuffer");
      if (!rawPack) return Response.json({ ok: false, error: "No active pack" }, { status: 404 });
      return new Response(rawPack, { headers: { "content-type": "application/octet-stream" } });
    }

    if (request.method === "POST" && url.pathname === "/weights/swap") {
      const buf = new Uint8Array(await request.arrayBuffer());
      const pack = parseWardenPack(buf);
      await env.WARDEN_KV.put("active_pack", buf);
      await env.WARDEN_KV.put("active_gen", String(pack.generation));
      if (pack.generation === 1) {
        const trainerStub = env.WARDEN_SESSION.get(env.WARDEN_SESSION.idFromName("__warden_trainer__"));
        await trainerStub.clearLearned();
      }
      return Response.json({ ok: true, generation: pack.generation, bytes: pack.byteLength });
    }

    if (request.method === "POST" && url.pathname === "/retrain") {
      const body = (await request.json().catch(() => ({}))) as { familyId?: string; attack?: unknown };
      const trainerStub = env.WARDEN_SESSION.get(env.WARDEN_SESSION.idFromName("__warden_trainer__"));
      try {
        return Response.json(await trainerStub.trainAndPromote(body));
      } catch (err) {
        return Response.json({ ok: false, error: String((err as Error)?.message || err) }, { status: 400 });
      }
    }

    if (request.method === "GET" && url.pathname.startsWith("/ringbuf/")) {
      const sid = decodeURIComponent(url.pathname.slice("/ringbuf/".length));
      const stub = env.WARDEN_SESSION.get(env.WARDEN_SESSION.idFromName(sid));
      return Response.json({ sessionId: sid, events: await stub.readRingbuf(64) });
    }

    if (request.method === "POST" && url.pathname === "/mcp") {
      const sessionId = request.headers.get("Mcp-Session-Id") || request.headers.get("x-session-id") || crypto.randomUUID();
      const rpc = (await request.json()) as { id?: string | number | null; method: string; params?: Record<string, unknown> };
      const id = rpc.id ?? null;

      if (rpc.method === "initialize") {
        return Response.json(
          { jsonrpc: "2.0", id, result: { protocolVersion: "2025-03-26", serverInfo: { name: "sundog-warden-mcp", version: "0.5.0" }, capabilities: { tools: {} } } },
          { headers: { "Mcp-Session-Id": sessionId } }
        );
      }
      if (rpc.method === "tools/list") {
        return Response.json({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } }, { headers: { "Mcp-Session-Id": sessionId } });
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
              content: [{ type: "text", text: JSON.stringify({ tool: name, stepText, ...decision, executed: !blocked && decision.action !== "ESCALATE" }) }],
              _meta: { wardenAction: decision.action, sundogRoute: decision.routeLabel, weightsGeneration: decision.generation, latencyUs: decision.latencyUs },
            },
          },
          { headers: { "Mcp-Session-Id": sessionId, "X-Warden-Action": decision.action, "X-Sundog-Route": decision.routeLabel, "X-Warden-Gen": String(decision.generation) } }
        );
      }
      return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(rpc.method)}` } });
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
