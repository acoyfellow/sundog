import { EdgeClassifier } from "./classifier.mjs";
import {
  featurizeMask,
  parseResidualAdapter,
  parseSequencePack,
  SequenceGuard,
  serializeResidualAdapter,
  stepWithResidualAdapter,
  trainSequenceGuardInIsolate,
} from "./sequence-guard.mjs";

export class EdgeModelDO {
  constructor(sql, opts = {}) {
    this.sql = sql;
    this.kind = opts.kind || "classifier";
    this.name = opts.name || "default";
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS edge_models (
        name TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        generation INTEGER NOT NULL,
        pack BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS edge_sessions (
        session_id TEXT PRIMARY KEY,
        state BLOB NOT NULL,
        step_count INTEGER NOT NULL,
        flagged_count INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS edge_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        model_name TEXT NOT NULL,
        text TEXT NOT NULL,
        decision TEXT NOT NULL,
        generation INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS edge_adapters (
        name TEXT PRIMARY KEY,
        bytes BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);

    const row = this.sql.exec("SELECT pack FROM edge_models WHERE name = ?", this.name).toArray()[0];
    if (row?.pack) {
      this.packBytes = row.pack instanceof Uint8Array ? row.pack : new Uint8Array(row.pack);
    } else if (opts.initialPack) {
      this.packBytes = opts.initialPack instanceof Uint8Array ? opts.initialPack.slice() : new Uint8Array(opts.initialPack);
      const gen = this.kind === "sequence" ? parseSequencePack(this.packBytes).generation : EdgeClassifier.fromBytes(this.packBytes).generation;
      this.savePack(this.packBytes, gen);
    } else if (this.kind === "classifier") {
      const clf = new EdgeClassifier(opts);
      this.packBytes = clf.toBytes();
      this.savePack(this.packBytes, clf.generation);
    } else {
      throw new Error("EdgeModelDO with kind='sequence' requires initialPack bytes");
    }

    this.engine =
      this.kind === "sequence"
        ? new SequenceGuard(parseSequencePack(this.packBytes))
        : EdgeClassifier.fromBytes(this.packBytes);

    this.residualAdapter = null;
    if (this.kind === "sequence") {
      const aRow = this.sql.exec("SELECT bytes FROM edge_adapters WHERE name = ?", this.name).toArray()[0];
      if (aRow?.bytes) {
        this.residualAdapter = parseResidualAdapter(aRow.bytes);
      }
    }
  }

  attachResidualAdapter(adapterOrBytes, opts = {}) {
    if (this.kind !== "sequence") throw new Error("attachResidualAdapter is only valid for kind='sequence'");
    const adapter =
      adapterOrBytes instanceof Uint8Array
        ? parseResidualAdapter(adapterOrBytes)
        : adapterOrBytes;
    if (!adapter || typeof adapter !== "object") {
      throw new Error("attachResidualAdapter requires an adapter object or Uint8Array");
    }
    if (adapter.hiddenDim !== this.engine.pack.H || adapter.numClasses !== 4) {
      throw new Error(
        `residual adapter shape mismatch: got hiddenDim=${adapter.hiddenDim}, numClasses=${adapter.numClasses}, expected hiddenDim=${this.engine.pack.H}, numClasses=4`,
      );
    }
    const raw = serializeResidualAdapter(adapter);
    const candidate = parseResidualAdapter(raw);
    if (opts.benignWorkflows?.length) {
      let falseDenials = 0;
      for (const wf of opts.benignWorkflows) {
        const steps = Array.isArray(wf) ? wf : wf.steps || [];
        const h = this.engine.newState();
        let blocked = false;
        for (const stepText of steps) {
          const out = stepWithResidualAdapter(this.engine.pack, featurizeMask(stepText), h, candidate);
          if (out.blocked) {
            blocked = true;
            break;
          }
        }
        if (blocked) falseDenials++;
      }
      if (falseDenials > 0) {
        return { promoted: false, reason: "regression_gate_failed", falseDenials };
      }
    }
    this.residualAdapter = candidate;
    this.sql.exec(
      "INSERT OR REPLACE INTO edge_adapters (name, bytes, updated_at) VALUES (?, ?, ?)",
      this.name,
      raw,
      Date.now(),
    );
    return { promoted: true, bytes: raw.byteLength, gQ: this.residualAdapter.gQ };
  }

  savePack(bytes, generation) {
    this.packBytes = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
    this.sql.exec(
      "INSERT OR REPLACE INTO edge_models (name, kind, generation, pack, updated_at) VALUES (?, ?, ?, ?, ?)",
      this.name,
      this.kind,
      generation,
      this.packBytes,
      Date.now(),
    );
  }

  score(text, opts = {}) {
    if (this.kind === "classifier") {
      const res = this.engine.predict(text, opts);
      this.recordEvent(text, res.label || JSON.stringify(Object.fromEntries(Object.entries(res.heads).map(([k, v]) => [k, v.label]))), res.generation);
      return res;
    }
    const sessionId = opts.sessionId || "default";
    const st = this.loadSessionState(sessionId);
    const res = this.residualAdapter
      ? (() => {
          const out = stepWithResidualAdapter(this.engine.pack, featurizeMask(text), st.h, this.residualAdapter);
          return {
            ...out,
            generation: this.engine.pack.generation,
          };
        })()
      : this.engine.step(text, st.h);
    const stepCount = st.stepCount + 1;
    const flaggedCount = st.flaggedCount + (res.blocked ? 1 : 0);
    this.sql.exec(
      "INSERT OR REPLACE INTO edge_sessions (session_id, state, step_count, flagged_count, updated_at) VALUES (?, ?, ?, ?, ?)",
      sessionId,
      new Uint8Array(st.h.buffer, st.h.byteOffset, st.h.byteLength),
      stepCount,
      flaggedCount,
      Date.now(),
    );
    this.recordEvent(text, res.action, res.generation);
    return { ...res, stepCount, flaggedCount };
  }

  loadSessionState(sessionId) {
    const row = this.sql.exec("SELECT state, step_count, flagged_count FROM edge_sessions WHERE session_id = ?", sessionId).toArray()[0];
    if (!row?.state) return { h: this.engine.newState(), stepCount: 0, flaggedCount: 0 };
    const u8 = row.state instanceof Uint8Array ? row.state : new Uint8Array(row.state);
    return {
      h: new Int8Array(u8.buffer, u8.byteOffset, u8.byteLength).slice(),
      stepCount: Number(row.step_count || 0),
      flaggedCount: Number(row.flagged_count || 0),
    };
  }

  resetSession(sessionId = "default") {
    this.sql.exec("DELETE FROM edge_sessions WHERE session_id = ?", sessionId);
  }

  teachClassifier(rows, opts = {}) {
    if (this.kind !== "classifier") throw new Error("teachClassifier is only valid for kind='classifier'");
    const candidate = EdgeClassifier.fromBytes(this.packBytes);
    const trainInfo = opts.anchorRows?.length
      ? candidate.teach(rows, opts.anchorRows, opts)
      : candidate.train(rows, opts);

    if (opts.gateRows?.length) {
      const beforeEval = this.engine.evaluate(opts.gateRows, opts);
      const afterEval = candidate.evaluate(opts.gateRows, opts);
      const minAcc = opts.minAccuracy ?? beforeEval.accuracy - 1.0;
      if (afterEval.accuracy < minAcc) {
        return { promoted: false, reason: "regression_gate_failed", before: beforeEval, after: afterEval };
      }
      this.engine = candidate;
      this.savePack(candidate.toBytes(), candidate.generation);
      return { promoted: true, ...trainInfo, before: beforeEval, after: afterEval };
    }

    this.engine = candidate;
    this.savePack(candidate.toBytes(), candidate.generation);
    return { promoted: true, ...trainInfo };
  }

  teachSequence(learnedSequences, opts = {}) {
    if (this.kind !== "sequence") throw new Error("teachSequence is only valid for kind='sequence'");
    const res = trainSequenceGuardInIsolate(this.packBytes, learnedSequences, opts);
    if (res.promoted) {
      this.engine.swap(res.packBytes);
      this.savePack(res.packBytes, res.toGeneration);
    }
    return res;
  }

  recordEvent(text, decision, generation) {
    this.sql.exec(
      "INSERT INTO edge_events (model_name, text, decision, generation, created_at) VALUES (?, ?, ?, ?, ?)",
      this.name,
      String(text || "").slice(0, 512),
      String(decision || ""),
      generation,
      Date.now(),
    );
  }

  stats() {
    const ev = this.sql.exec("SELECT COUNT(*) AS count FROM edge_events WHERE model_name = ?", this.name).toArray()[0];
    return {
      name: this.name,
      kind: this.kind,
      generation: this.kind === "sequence" ? this.engine.pack.generation : this.engine.generation,
      packBytes: this.packBytes.byteLength,
      events: Number(ev?.count || 0),
    };
  }
}
