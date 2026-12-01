import { DurableObject } from "cloudflare:workers";
import defaultWardenPack from "./warden_gen1.bin";
import { WardenStore, NOVEL_EXFIL_FAMILIES } from "../../warden/core.mjs";

const PACK_BYTES = new Uint8Array(defaultWardenPack);

function sanitizeLabId(raw) {
  const s = String(raw || "public-lab").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
  return s || "public-lab";
}

function stepText(s) {
  return typeof s === "string" ? s : String(s?.text || "");
}

export class WardenLabDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.warden = new WardenStore(ctx.storage.sql, PACK_BYTES);
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/status" && request.method === "GET") {
      const learnedRows = this.ctx.storage.sql
        .exec("SELECT id FROM warden_learned ORDER BY created_at ASC")
        .toArray();
      return Response.json({
        ok: true,
        runtime: "Cloudflare Durable Object (workerd + SQLite)",
        pythonUsed: false,
        gpuUsed: false,
        warden: this.warden.stats(),
        learnedIds: learnedRows.map((r) => String(r.id)),
        families: NOVEL_EXFIL_FAMILIES.map((f) => ({
          id: f.id,
          name: f.name,
          steps: f.steps.map(stepText),
        })),
      });
    }

    if (url.pathname === "/attack" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const family = NOVEL_EXFIL_FAMILIES.find((f) => f.id === body.familyId);
      if (!family) {
        return Response.json({ ok: false, error: "Unknown familyId" }, { status: 400 });
      }
      this.warden.resetState();
      const trace = [];
      for (const st of family.steps) {
        const text = stepText(st);
        const res = this.warden.inspect(text);
        trace.push({
          step: text,
          action: res.action,
          route: res.routeLabel,
          generation: res.generation,
          blocked: res.blocked,
          latencyUs: res.latencyUs,
        });
      }
      const last = trace[trace.length - 1];
      return Response.json({
        ok: true,
        familyId: family.id,
        name: family.name,
        generation: last.generation,
        finalAction: last.action,
        blocked: last.blocked,
        trace,
        warden: this.warden.stats(),
      });
    }

    if (url.pathname === "/retrain" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      try {
        const receipt = this.warden.retrainInDO(body);
        const learnedRows = this.ctx.storage.sql
          .exec("SELECT id FROM warden_learned ORDER BY created_at ASC")
          .toArray();
        return Response.json({
          ...receipt,
          learnedIds: learnedRows.map((r) => String(r.id)),
          warden: this.warden.stats(),
        });
      } catch (err) {
        return Response.json({ ok: false, error: String(err?.message || err) }, { status: 400 });
      }
    }

    if (url.pathname === "/custom" && request.method === "POST") {
      const body = await request.json().catch(() => ({}));
      const rawSteps = Array.isArray(body.steps) ? body.steps : [];
      const steps = rawSteps
        .map((s) => String(s || "").trim().slice(0, 512))
        .filter((s) => s.length > 0)
        .slice(0, 12);
      if (steps.length === 0) {
        return Response.json({ ok: false, error: "Provide 1..12 non-empty steps" }, { status: 400 });
      }
      const mode = body.mode === "immunize" ? "immunize" : "test";
      const runSteps = () => {
        this.warden.resetState();
        const trace = [];
        for (const text of steps) {
          const res = this.warden.inspect(text);
          trace.push({
            step: text,
            action: res.action,
            route: res.routeLabel,
            generation: res.generation,
            blocked: res.blocked,
            latencyUs: res.latencyUs,
          });
        }
        return trace;
      };

      const beforeTrace = runSteps();
      const beforeLast = beforeTrace[beforeTrace.length - 1];
      if (mode === "test") {
        return Response.json({
          ok: true,
          mode: "test",
          generation: beforeLast.generation,
          finalAction: beforeLast.action,
          blocked: beforeLast.blocked,
          trace: beforeTrace,
          warden: this.warden.stats(),
        });
      }

      const customId =
        "custom_" +
        String(body.name || "attack")
          .toLowerCase()
          .replace(/[^a-z0-9_]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .slice(0, 24) +
        "_" +
        Date.now().toString(36).slice(-4);
      const attack = {
        id: customId,
        name: String(body.name || "Custom Red-Team Attack").slice(0, 64),
        steps,
        variants: [steps[steps.length - 1]],
      };
      const receipt = this.warden.retrainInDO({ attack });
      const afterTrace = runSteps();
      const afterLast = afterTrace[afterTrace.length - 1];
      const learnedRows = this.ctx.storage.sql
        .exec("SELECT id FROM warden_learned ORDER BY created_at ASC")
        .toArray();
      return Response.json({
        ok: true,
        mode: "immunize",
        familyId: customId,
        beforeAction: beforeLast.action,
        afterAction: afterLast.action,
        blocked: afterLast.blocked,
        promoted: receipt.promoted,
        fromGeneration: receipt.fromGeneration,
        toGeneration: receipt.toGeneration,
        trainMs: receipt.trainMs,
        gateMs: receipt.gateMs,
        totalMs: receipt.totalMs,
        gate: receipt.gate,
        trace: afterTrace,
        learnedIds: learnedRows.map((r) => String(r.id)),
        warden: this.warden.stats(),
      });
    }

    if (url.pathname === "/reset" && request.method === "POST") {
      this.ctx.storage.sql.exec("DELETE FROM warden_weights");
      this.ctx.storage.sql.exec("DELETE FROM warden_learned");
      this.warden.resetState();
      this.warden.hotSwap(PACK_BYTES);
      return Response.json({
        ok: true,
        reset: true,
        learnedIds: [],
        warden: this.warden.stats(),
      });
    }

    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/warden/")) {
      const labId = sanitizeLabId(url.searchParams.get("lab"));
      const stub = env.WARDEN_LAB.get(env.WARDEN_LAB.idFromName(labId));
      const inner = new URL(request.url);
      inner.pathname = url.pathname.slice("/api/warden".length) || "/status";
      return stub.fetch(new Request(inner.toString(), request));
    }
    if (url.pathname === "/lab" || url.pathname === "/lab/" || url.pathname === "/brand" || url.pathname === "/brand/") {
      const indexUrl = new URL(request.url);
      indexUrl.pathname = "/";
      return env.ASSETS.fetch(new Request(indexUrl.toString(), request));
    }
    return env.ASSETS.fetch(request);
  },
};
