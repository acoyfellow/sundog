import { TriageEngine, DEFAULT_HEADS } from "../../core.mjs";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export class TriageDO {
  constructor(ctx) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS triage_pack (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        generation INTEGER NOT NULL,
        pack BLOB NOT NULL,
        trained_rows INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS triage_history (
        generation INTEGER PRIMARY KEY,
        trained_rows INTEGER NOT NULL,
        train_ms INTEGER NOT NULL,
        pack_bytes INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
    this.engine = null;
  }

  ensureEngine(headSpecs) {
    if (this.engine && !headSpecs) return this.engine;
    if (!headSpecs) {
      const row = this.sql.exec("SELECT pack FROM triage_pack WHERE id = 1").toArray()[0];
      if (row && row.pack) {
        this.engine = TriageEngine.fromBytes(new Uint8Array(row.pack));
        return this.engine;
      }
    }
    this.engine = new TriageEngine({ headSpecs: headSpecs || DEFAULT_HEADS });
    return this.engine;
  }

  persistEngine(trainRows, trainMs) {
    const bytes = this.engine.toBytes();
    const now = Date.now();
    this.sql.exec(
      `INSERT OR REPLACE INTO triage_pack (id, generation, pack, trained_rows, updated_at) VALUES (1, ?, ?, ?, ?)`,
      this.engine.generation,
      bytes,
      trainRows,
      now
    );
    this.sql.exec(
      `INSERT OR REPLACE INTO triage_history (generation, trained_rows, train_ms, pack_bytes, created_at) VALUES (?, ?, ?, ?, ?)`,
      this.engine.generation,
      trainRows,
      trainMs,
      bytes.byteLength,
      now
    );
    return bytes.byteLength;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/triage/status") {
      const eng = this.ensureEngine();
      const history = this.sql.exec("SELECT generation, trained_rows, train_ms, pack_bytes FROM triage_history ORDER BY generation ASC").toArray();
      return json({
        ok: true,
        generation: eng.generation,
        packBytes: eng.toBytes().byteLength,
        heads: [...eng.heads.keys()],
        history,
      });
    }

    if (request.method === "POST" && url.pathname === "/triage/reset") {
      const body = await request.json().catch(() => ({}));
      this.sql.exec("DELETE FROM triage_pack; DELETE FROM triage_history;");
      this.engine = new TriageEngine({ headSpecs: body.headSpecs || DEFAULT_HEADS });
      const packBytes = this.persistEngine(0, 0);
      return json({ ok: true, generation: this.engine.generation, packBytes });
    }

    if (request.method === "POST" && url.pathname === "/triage/train") {
      const body = await request.json();
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (rows.length === 0) return json({ ok: false, error: "rows required" }, 400);
      const eng = this.ensureEngine(body.headSpecs || null);
      const res = eng.trainFromRows(rows, {
        epochs: body.epochs || 16,
        lr: body.lr || 0.08,
        warmStart: Boolean(body.warmStart),
      });
      const serializedBytes = this.persistEngine(rows.length, res.trainMs);
      return json({
        ok: true,
        generation: res.generation,
        trainRows: res.trainRows,
        trainMs: res.trainMs,
        packBytes: serializedBytes,
        weightPackBytes: res.packBytes,
      });
    }

    if (request.method === "POST" && url.pathname === "/triage/predict") {
      const body = await request.json();
      const eng = this.ensureEngine();
      if (Array.isArray(body.texts)) {
        const rounds = Math.max(1, Math.min(20, Number(body.benchRounds) || 1));
        const t0 = performance.now();
        let preds = [];
        for (let r = 0; r < rounds; r++) {
          preds = body.texts.map((t) => eng.predict(t, body.marginThresholds || {}));
        }
        const totalMs = Number((performance.now() - t0).toFixed(2));
        const perRoundMs = Number((totalMs / rounds).toFixed(2));
        const avgUsPerRow = Number(((totalMs * 1000) / (preds.length * rounds)).toFixed(2));
        const avgUsPerHead = Number((avgUsPerRow / Math.max(1, eng.heads.size)).toFixed(2));
        return json({
          ok: true,
          generation: eng.generation,
          packBytes: eng.toBytes().byteLength,
          count: preds.length,
          benchRounds: rounds,
          totalMs: perRoundMs,
          avgUsPerRow,
          avgUsPerHead,
          preds,
        });
      }
      return json({ ok: true, ...eng.predict(body.text || "", body.marginThresholds || {}) });
    }

    return json({ ok: false, error: "not found" }, 404);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const idName = url.searchParams.get("do") || "default";
    const id = env.TRIAGE.idFromName(idName);
    return env.TRIAGE.get(id).fetch(request);
  },
};
