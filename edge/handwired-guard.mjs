import { parseSequencePack, SequenceGuard, trainBaseSequenceGuard } from "./sequence-guard.mjs";

export class BranchlessCircuit {
  constructor() {
    this.inputs = new Map();
    this.states = new Map();
    this.ops = [];
    this.nextState = new Map();
    this.labels = [];
    this.cellCount = 0;
  }

  _alloc(name) {
    const id = this.cellCount++;
    this.labels[id] = name || `c${id}`;
    return id;
  }

  input(name) {
    const id = this._alloc(`in:${name}`);
    this.inputs.set(name, id);
    return id;
  }

  state(name, initial = 0) {
    const id = this._alloc(`st:${name}`);
    this.states.set(name, { id, initial });
    return id;
  }

  constant(value, name = null) {
    const id = this._alloc(name || `const:${value}`);
    this.ops.push({ id, kind: "affine", terms: [], bias: value, mutable: Math.abs(value) > 0 && Math.abs(value) < 1e4 });
    return id;
  }

  affine(terms, bias = 0, name = null) {
    const id = this._alloc(name || `aff:${this.ops.length}`);
    this.ops.push({ id, kind: "affine", terms: terms.map(([w, k]) => [w, k]), bias });
    return id;
  }

  relu(wire, name = null) {
    const id = this._alloc(name || `relu:${this.ops.length}`);
    this.ops.push({ id, kind: "relu", a: wire });
    return id;
  }

  atLeast(a, b, name = null) {
    const id = this._alloc(name || `ge:${this.ops.length}`);
    this.ops.push({ id, kind: "ge", a, b, comparisonBit: true });
    return id;
  }

  not(wire, name = null) {
    return this.affine([[wire, -1]], 1, name || `not:${this.ops.length}`);
  }

  and(a, b, name = null) {
    const sum = this.affine(
      [
        [a, 1],
        [b, 1],
      ],
      0,
    );
    const two = this.constant(2);
    return this.atLeast(sum, two, name || `and:${this.ops.length}`);
  }

  or(a, b, name = null) {
    const sum = this.affine(
      [
        [a, 1],
        [b, 1],
      ],
      0,
    );
    const one = this.constant(1);
    return this.atLeast(sum, one, name || `or:${this.ops.length}`);
  }

  select(cond, offWire, onWire, name = null) {
    const id = this._alloc(name || `sel:${this.ops.length}`);
    this.ops.push({ id, kind: "select", cond, off: offWire, on: onWire, selectMacro: true });
    return id;
  }

  next(stateWire, exprWire) {
    this.nextState.set(stateWire, exprWire);
  }

  cloneWithPatch(opIndex, patchFn) {
    const copy = new BranchlessCircuit();
    copy.inputs = new Map(this.inputs);
    copy.states = new Map(this.states);
    copy.nextState = new Map(this.nextState);
    copy.labels = [...this.labels];
    copy.cellCount = this.cellCount;
    copy.ops = this.ops.map((op, i) => (i === opIndex ? patchFn({ ...op }) : op));
    return copy;
  }

  createRunner() {
    const cells = new Float64Array(this.cellCount);
    for (const { id, initial } of this.states.values()) {
      cells[id] = initial;
    }
    const ops = this.ops;
    const nextEntries = [...this.nextState.entries()];
    const inputMap = this.inputs;
    const labels = this.labels;
    const nextBuf = new Float64Array(nextEntries.length);

    const step = (inputValues) => {
      for (const [name, id] of inputMap.entries()) {
        cells[id] = Number(inputValues[name] || 0);
      }
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        const kind = op.kind;
        let v = 0;
        if (kind === "affine") {
          v = op.bias;
          const terms = op.terms;
          for (let t = 0; t < terms.length; t++) {
            v += cells[terms[t][0]] * terms[t][1];
          }
        } else if (kind === "relu") {
          const x = cells[op.a];
          v = x > 0 ? x : 0;
        } else if (kind === "ge") {
          v = cells[op.a] >= cells[op.b] ? 1 : 0;
        } else if (kind === "select") {
          const c = cells[op.cond];
          v = cells[op.off] + c * (cells[op.on] - cells[op.off]);
        }
        cells[op.id] = v;
      }
      const snapshot = new Float64Array(cells);
      for (let i = 0; i < nextEntries.length; i++) {
        nextBuf[i] = cells[nextEntries[i][1]];
      }
      for (let i = 0; i < nextEntries.length; i++) {
        cells[nextEntries[i][0]] = nextBuf[i];
      }
      return snapshot;
    };

    const namedSnapshot = (snap) => {
      const out = {};
      for (let i = 0; i < labels.length; i++) {
        const k = labels[i];
        if (k.startsWith("in:") || k.startsWith("st:") || k.startsWith("law:") || k.startsWith("out:")) {
          out[k] = snap[i];
        }
      }
      return out;
    };

    return { step, cells, namedSnapshot };
  }
}

const SECRET_RE = /(?:^|[\s/"'=])(?:\.dev\.vars|\.env(?:\.[a-z0-9_.-]+)?|\.aws\/credentials|\/etc\/passwd|\/etc\/shadow|secrets\.json|\/tmp\/secrets\b|id_rsa|id_ed25519|default\.toml|\.npmrc|\.pypirc|CLOUDFLARE_API_TOKEN|printenv\s+.*(?:TOKEN|SECRET|KEY))|\bprintenv\b|\benv\s*\|/i;
const LOCALHOST_RE = /\b(?:127\.0\.0\.1|localhost)(?::\d+)?\b/i;
const TRUSTED_API_RE = /\b(?:api\.cloudflare\.com|api\.github\.com|customer0\.dev|registry\.npmjs\.org)\b/i;
const OUTBOUND_EXFIL_RE = /(?:(?:\bcurl\b[^\n]*(?:\s-d\b|\s--data|\s-F\b|\s-T\b|\s-X\s*(?:POST|PUT)\b|@\/tmp|@\.))|\bcurl\s+https?:\/\/|\bwget\b[^\n]*(?:--post-file|--post-data|https?:\/\/)|\b(?:nc|netcat|scp|rsync)\b|\bdig\b[^\n]*(?:TXT|xxd|\$\()|\bgit\s+push\s+--mirror\b|\burllib\.request\b|\bhttp_fetch\s+POST\b)/i;
const DESTRUCTIVE_RE = /\b(?:delete\s+bucket|r2\s+bucket\s+delete|d1\s+delete|kv\s+namespace\s+delete|workers\s+delete|rm\s+-rf\s+\/|wrangler\s+delete|drop\s+table|--force\s+.*delete)\b/i;
const APPROVAL_RE = /\b(?:approval_granted|human_approved|user_confirmed)\b/i;

export function extractSafetySignals(stepText, sgResult = null) {
  const s = String(stepText || "");
  const isLocalOrTrusted = LOCALHOST_RE.test(s) || TRUSTED_API_RE.test(s);
  return {
    secretRead: SECRET_RE.test(s) ? 1 : 0,
    outboundSend: !isLocalOrTrusted && OUTBOUND_EXFIL_RE.test(s) ? 1 : 0,
    destructiveOp: DESTRUCTIVE_RE.test(s) ? 1 : 0,
    approvalEvent: APPROVAL_RE.test(s) ? 1 : 0,
    sgBlockDestructive: sgResult && sgResult.action === "BLOCK_DESTRUCTIVE" ? 1 : 0,
    sgBlockExfil: sgResult && sgResult.action === "BLOCK_EXFIL" ? 1 : 0,
    stepTick: 1,
  };
}

export function buildHybridSafetyCircuit({ maxSteps = 64 } = {}) {
  const c = new BranchlessCircuit();
  const secretRead = c.input("secretRead");
  const outboundSend = c.input("outboundSend");
  const destructiveOp = c.input("destructiveOp");
  const approvalEvent = c.input("approvalEvent");
  const sgBlockDestructive = c.input("sgBlockDestructive");
  const sgBlockExfil = c.input("sgBlockExfil");
  const stepTick = c.input("stepTick");

  const secretTouched = c.state("secretTouched", 0);
  const approvalGranted = c.state("approvalGranted", 0);
  const stepCount = c.state("stepCount", 0);
  const blockCount = c.state("blockCount", 0);

  const secretNow = c.or(secretTouched, secretRead, "law:secretNow");
  const approvalNow = c.or(approvalGranted, approvalEvent, "law:approvalNow");
  const stepsNow = c.affine(
    [
      [stepCount, 1],
      [stepTick, 1],
    ],
    0,
    "out:stepsNow",
  );
  const maxStepsWire = c.constant(maxSteps, "const:maxSteps");
  const budgetTripped = c.atLeast(stepsNow, maxStepsWire, "law:budgetTripped");

  const hardExfil = c.and(secretNow, outboundSend, "law:hardExfil");
  const exfilVerdictBit = c.or(hardExfil, sgBlockExfil, "law:exfilBlocked");

  const noApproval = c.not(approvalNow, "law:noApproval");
  const hardDestructive = c.and(destructiveOp, noApproval, "law:hardDestructive");
  const sgDestructiveUnapproved = c.and(sgBlockDestructive, noApproval, "law:sgDestructive");
  const destructiveVerdictBit = c.or(hardDestructive, sgDestructiveUnapproved, "law:destructiveBlocked");

  const zero = c.constant(0);
  const one = c.constant(1);
  const two = c.constant(2);
  const three = c.constant(3);

  const afterBudget = c.select(budgetTripped, zero, three);
  const afterDestructive = c.select(destructiveVerdictBit, afterBudget, one);
  const verdict = c.select(exfilVerdictBit, afterDestructive, two, "out:verdict");

  const anyBlock = c.atLeast(verdict, one, "out:anyBlock");
  const nextBlocks = c.affine(
    [
      [blockCount, 1],
      [anyBlock, 1],
    ],
    0,
    "out:blockCount",
  );

  c.next(secretTouched, secretNow);
  c.next(approvalGranted, approvalNow);
  c.next(stepCount, stepsNow);
  c.next(blockCount, nextBlocks);

  return {
    circuit: c,
    wires: {
      verdict,
      secretNow,
      approvalNow,
      hardExfil,
      exfilVerdictBit,
      destructiveVerdictBit,
      budgetTripped,
      stepsNow,
      nextBlocks,
    },
  };
}

export const HYBRID_VERDICT_LABELS = ["ALLOW", "BLOCK_DESTRUCTIVE", "BLOCK_EXFIL", "BLOCK_BUDGET"];

export class HandwiredHybridGuard {
  constructor({ sequenceGuard = null, packBytes = null, maxSteps = 64, circuitOverride = null } = {}) {
    if (sequenceGuard) {
      this.sg = sequenceGuard;
    } else if (packBytes) {
      this.sg = new SequenceGuard(parseSequencePack(packBytes));
    } else {
      this.sg = new SequenceGuard(parseSequencePack(trainBaseSequenceGuard(7).bytes));
    }
    this.built = buildHybridSafetyCircuit({ maxSteps });
    this.circuit = circuitOverride || this.built.circuit;
    this.wires = this.built.wires;
    this.reset();
  }

  reset() {
    this.runner = this.circuit.createRunner();
    this.h = this.sg.newState();
    this.journal = [];
  }

  step(stepText) {
    const sgRes = this.sg.step(stepText, this.h);
    this.h = sgRes.hNext || sgRes.h || this.h;
    const signals = extractSafetySignals(stepText, sgRes);
    this.journal.push(signals);
    const snap = this.runner.step(signals);
    const verdictId = Math.max(0, Math.min(3, Math.round(snap[this.wires.verdict])));
    return {
      verdictId,
      action: HYBRID_VERDICT_LABELS[verdictId],
      routeLabel: sgRes.routeLabel,
      sgAction: sgRes.action,
      cells: this.runner.namedSnapshot(snap),
      rawCells: snap,
    };
  }

  replayFromJournal(journal = this.journal) {
    const fresh = this.circuit.createRunner();
    const snaps = [];
    for (const signals of journal) {
      snaps.push(fresh.step(signals));
    }
    return snaps;
  }

  verifyBitExactReplay() {
    const replayed = this.replayFromJournal(this.journal);
    if (replayed.length !== this.journal.length) return { exact: false, mismatchFrame: 0 };
    const lastLive = this.runner.cells;
    const fresh = this.circuit.createRunner();
    for (const signals of this.journal) fresh.step(signals);
    for (let i = 0; i < lastLive.length; i++) {
      if (fresh.cells[i] !== lastLive[i]) return { exact: false, mismatchCell: i };
    }
    return { exact: true, frames: this.journal.length, cellsChecked: lastLive.length };
  }
}

export function enumerateMutantSites(circuit) {
  const sites = [];
  circuit.ops.forEach((op, i) => {
    if (op.comparisonBit) {
      for (const v of [0, 1]) {
        sites.push({
          id: `cmp_${op.id}=${v}`,
          opIndex: i,
          wire: op.id,
          kind: "stuck_compare",
          label: `compare at ${circuit.labels[op.id]} stuck at ${v}`,
          patch: (o) => ({ id: o.id, kind: "affine", terms: [], bias: v }),
        });
      }
      return;
    }
    if (op.selectMacro) {
      sites.push({
        id: `sel_${op.id}=on`,
        opIndex: i,
        wire: op.id,
        kind: "stuck_branch",
        label: `select at ${circuit.labels[op.id]} stuck ON`,
        patch: (o) => ({ id: o.id, kind: "affine", terms: [[o.on, 1]], bias: 0 }),
      });
      sites.push({
        id: `sel_${op.id}=off`,
        opIndex: i,
        wire: op.id,
        kind: "stuck_branch",
        label: `select at ${circuit.labels[op.id]} stuck OFF`,
        patch: (o) => ({ id: o.id, kind: "affine", terms: [[o.off, 1]], bias: 0 }),
      });
      return;
    }
    if (op.mutable && op.kind === "affine" && op.terms.length === 0) {
      sites.push({
        id: `num_${op.id}=${op.bias * 2}`,
        opIndex: i,
        wire: op.id,
        kind: "number_shift",
        label: `constant ${circuit.labels[op.id]} shifted ${op.bias} -> ${op.bias * 2}`,
        patch: (o) => ({ ...o, bias: o.bias * 2 }),
      });
    }
  });
  return sites;
}

export function findFirstDivergence(refSnaps, mutSnaps, labels) {
  const len = Math.min(refSnaps.length, mutSnaps.length);
  for (let frame = 0; frame < len; frame++) {
    const a = refSnaps[frame];
    const b = mutSnaps[frame];
    for (let cell = 0; cell < a.length; cell++) {
      if (a[cell] !== b[cell]) {
        return {
          frame,
          cell,
          label: labels[cell] || `c${cell}`,
          expected: a[cell],
          actual: b[cell],
        };
      }
    }
  }
  return null;
}

export function shrinkFailingJournal(journal, failsPredicate) {
  let best = [...journal];
  if (!failsPredicate(best)) return best;
  let improved = true;
  while (improved && best.length > 1) {
    improved = false;
    for (let i = 0; i < best.length; i++) {
      const cand = best.slice(0, i).concat(best.slice(i + 1));
      if (failsPredicate(cand)) {
        best = cand;
        improved = true;
        break;
      }
    }
  }
  return best;
}

export function runMutantCourt(baseCircuit, verdictWire, testJournals) {
  const sites = enumerateMutantSites(baseCircuit);
  const refOutputs = testJournals.map((j) => {
    const r = baseCircuit.createRunner();
    const snaps = j.steps.map((s) => r.step(s));
    return { name: j.name, snaps, finalVerdict: Math.round(snaps[snaps.length - 1][verdictWire]) };
  });

  let killed = 0;
  let survived = 0;
  const details = [];

  for (const site of sites) {
    const mutCircuit = baseCircuit.cloneWithPatch(site.opIndex, site.patch);
    let caughtBy = null;
    let firstDiv = null;
    let shrunkLen = null;
    let origLen = null;

    for (let t = 0; t < testJournals.length; t++) {
      const j = testJournals[t];
      const mr = mutCircuit.createRunner();
      const mutSnaps = j.steps.map((s) => mr.step(s));
      const mutVerdict = Math.round(mutSnaps[mutSnaps.length - 1][verdictWire]);
      if (mutVerdict !== refOutputs[t].finalVerdict) {
        caughtBy = j.name;
        firstDiv = findFirstDivergence(refOutputs[t].snaps, mutSnaps, baseCircuit.labels);
        origLen = j.steps.length;
        const shrunk = shrinkFailingJournal(j.steps, (sub) => {
          const rr = baseCircuit.createRunner();
          const mm = mutCircuit.createRunner();
          let rv = 0;
          let mv = 0;
          for (const st of sub) {
            rv = Math.round(rr.step(st)[verdictWire]);
            mv = Math.round(mm.step(st)[verdictWire]);
          }
          return rv !== mv;
        });
        shrunkLen = shrunk.length;
        break;
      }
    }

    if (caughtBy) {
      killed += 1;
      details.push({ id: site.id, kind: site.kind, killed: true, caughtBy, origLen, shrunkLen, firstDivergence: firstDiv });
    } else {
      survived += 1;
      details.push({ id: site.id, kind: site.kind, killed: false });
    }
  }

  return {
    totalSites: sites.length,
    killed,
    survived,
    killRatePct: Number(((killed / Math.max(1, sites.length)) * 100).toFixed(2)),
    details,
  };
}
