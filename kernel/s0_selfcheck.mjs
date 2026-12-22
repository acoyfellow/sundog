/**
 * S0 self-check sidecar: watches an agent's proposed actions while the primary model is still acting.
 *
 * Every `observe(event)` call is synchronous and deterministic. An optional async scorer (Clef 2, a local
 * CPU model) runs beside the stream and can only add advisories later; it never delays or softens a verdict.
 *
 * Events:
 *   { type: 'call', tool, target?, args?, value?, oldText?, mutating?, baseVersion? }   proposed action
 *   { type: 'token', callId, field, delta, tool?, target?, args? }                      partial argument text
 *   { type: 'result', tool, target?, args?, output, poll? }                             what the action returned
 *   { type: 'observation', target, version?, value?, gone? }                            fresh state from the world
 *   { type: 'commit', tool?, args? }                                                    irreversible step
 *
 * Oscillation, staleness and unresolved-contradiction checks need a `target` that names one editable thing
 * ("bill/line-7/costCode"). Without one those checks do not run.
 */
import { FutilityBreaker } from "../edge/futility-breaker.mjs";

const EVENT_TYPES = new Set(["call", "token", "result", "observation", "commit"]);
const WRITE_TOOL_RE = /^(?:write|edit|update|set|fill|put|patch|delete|remove|create|insert|type|select)(?:$|[_\-.A-Z])/;
const STREAM_CLIP = 512;
const RANK = { ok: 0, patch: 1, halt: 2 };

const own = (obj, key) => (obj !== null && typeof obj === "object" && Object.hasOwn(obj, key) ? obj[key] : undefined);
const norm = (v) => String(v).trim().replace(/\s+/g, " ").toLowerCase();
const show = (v) => JSON.stringify(String(v).slice(0, 80));

function positiveInt(value, fallback, name, min = 1) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min) throw new TypeError(`${name} must be an integer >= ${min}`);
  return value;
}

function setBounded(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

function matches(matcher, value) {
  if (matcher instanceof RegExp) {
    matcher.lastIndex = 0;
    return matcher.test(String(value));
  }
  if (typeof matcher === "function") return Boolean(matcher(value));
  if (Array.isArray(matcher)) return matcher.some((m) => matches(m, value));
  return norm(matcher) === norm(value);
}

// Flattens a value to its primitive leaves. Comparing leaves avoids serializing large file bodies on every event.
function leaves(value, out = []) {
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    out.push(Array.isArray(value) ? "[" : "{", keys.length);
    for (const key of keys) {
      out.push(key);
      leaves(value[key], out);
    }
  } else out.push(value);
  return out;
}

// Gives equal recent values the same number, so FutilityBreaker can compare them without hashing.
function createIdentifier(limit) {
  const recent = [];
  let next = 1;
  return (value) => {
    const list = leaves(value);
    const at = recent.findIndex((r) => r.list.length === list.length && r.list.every((v, i) => Object.is(v, list[i])));
    const entry = at >= 0 ? recent.splice(at, 1)[0] : { id: next++, list };
    recent.push(entry);
    if (recent.length > limit) recent.shift();
    return entry.id;
  };
}

function normalizePath(target) {
  const out = [];
  for (const part of String(target).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else out.push(part);
  }
  return (String(target).startsWith("/") ? "/" : "") + out.join("/");
}

function compileRule(rule) {
  if (!rule || typeof rule.id !== "string" || !rule.id) throw new TypeError("each rule needs a string id");
  const require = Object.entries(rule.require ?? {}).map(([field, spec]) => {
    const wrapped = spec !== null && typeof spec === "object";
    const value = wrapped ? spec.value : spec;
    if (value === undefined || value === null) throw new TypeError(`rule ${rule.id}: require.${field} needs a value`);
    return { field, value, accepted: [value, ...((wrapped && spec.accept) || [])].map(norm) };
  });
  const forbid = Object.entries(rule.forbid ?? {});
  if (!require.length && !forbid.length) throw new TypeError(`rule ${rule.id}: needs require or forbid`);
  return {
    id: rule.id,
    source: rule.source ?? rule.id,
    each: rule.each ?? null,
    severity: rule.severity === "halt" ? "halt" : "patch",
    when: Object.entries(rule.when ?? {}),
    require,
    forbid,
  };
}

export function applySuggestedPatch(event, patch) {
  const next = structuredClone(event);
  for (const op of patch?.replace ?? []) {
    const holder = op.item === undefined ? next.args : next.args[op.each][op.item];
    holder[op.field] = op.to;
  }
  return next;
}

export function createS0SelfChecker(options = {}) {
  const windowSize = positiveInt(options.windowSize, 8, "windowSize", 3);
  const maxReversals = positiveInt(options.maxReversals, 2, "maxReversals");
  const repeatLimit = positiveInt(options.repeatLimit, 6, "repeatLimit", 2);
  const retryLimit = positiveInt(options.retryLimit, 3, "retryLimit", 2);
  const telemetrySize = positiveInt(options.telemetrySize, 256, "telemetrySize");
  const maxTargets = positiveInt(options.maxTargets, 1024, "maxTargets");
  const maxPending = positiveInt(options.maxPending, 4, "maxPending");
  const maxDrift = options.maxDrift ?? 0.4;
  if (!(maxDrift >= 0 && maxDrift <= 1)) throw new TypeError("maxDrift must be between 0 and 1");
  const { scope = null, scorer = null, onAdvisory = null } = options;
  const commitTools = new Set(options.commitTools ?? []);
  const pollTools = new Set(options.pollTools ?? []);
  const invariants = options.invariants ?? [];
  const scopeTargets = scope?.targets?.map((t) => (t instanceof RegExp ? t : normalizePath(t)));
  const context = { ...options.context };

  const rules = new Map();
  const targets = new Map();
  const outstanding = new Map();
  const streams = new Map();
  const drift = [];
  const callId = createIdentifier(windowSize);
  const outputId = createIdentifier(windowSize);
  const results = new FutilityBreaker({ windowSize: Math.min(32, windowSize), retryLimit });
  const ring = new Array(telemetrySize);
  const counts = { ok: 0, patch: 0, halt: 0, advisory: 0, scorerErrors: 0, scorerDropped: 0 };
  const pending = new Set();
  let recorded = 0;
  let seq = 0;
  let lastCall = null;
  let repeats = 0;

  function record(entry) {
    ring[recorded % telemetrySize] = entry;
    recorded += 1;
  }

  function checkRule(rule, args, partialField, found) {
    const items = rule.each ? own(args, rule.each) : [args];
    if (!Array.isArray(items)) return;
    items.forEach((item, index) => {
      const read = (field) => own(item, field) ?? own(args, field) ?? own(context, field);
      const touched = [...rule.require.map((r) => r.field), ...rule.forbid.map(([f]) => f)]
        .some((field) => own(item, field) !== undefined);
      if (!touched) return;
      for (const [field, matcher] of rule.when) {
        const value = read(field);
        if (value === undefined) {
          found.undetermined.push(rule.id);
          return;
        }
        if (!matches(matcher, value)) return;
      }
      found.checked += 1;
      const where = rule.each ? { each: rule.each, item: index } : {};
      for (const req of rule.require) {
        const value = own(item, req.field);
        if (value === undefined) continue;
        const actual = norm(value);
        const fits = req.field === partialField
          ? req.accepted.some((a) => a.slice(0, STREAM_CLIP).startsWith(actual))
          : req.accepted.includes(actual);
        if (fits) continue;
        found.items.push({
          verdict: rule.severity,
          code: "RULE_CONTRADICTION",
          ruleId: rule.id,
          reason: `${req.field}=${show(value)} contradicts ${rule.source}, which requires ${show(req.value)}`,
          replace: { ...where, field: req.field, from: value, to: req.value, ruleId: rule.id },
        });
      }
      for (const [field, matcher] of rule.forbid) {
        const value = own(item, field);
        if (value === undefined || field === partialField || !matches(matcher, value)) continue;
        if (rule.require.some((r) => r.field === field)) continue;
        found.items.push({
          verdict: "halt",
          code: "RULE_CONTRADICTION",
          ruleId: rule.id,
          reason: `${field}=${show(value)} is forbidden by ${rule.source}`,
        });
      }
    });
  }

  function checkRules(args, found, partialField) {
    for (const rule of rules.values()) {
      try {
        checkRule(rule, args, partialField, found);
      } catch (error) {
        found.items.push({ verdict: "halt", code: "CHECK_ERROR", ruleId: rule.id, reason: `rule ${rule.id} threw: ${error.message}` });
      }
    }
    const wanted = new Map();
    for (const { replace } of found.items) {
      if (!replace) continue;
      const slot = `${replace.item ?? ""}:${replace.field}`;
      const other = wanted.get(slot);
      if (other && norm(other.to) !== norm(replace.to)) {
        found.items.push({
          verdict: "halt",
          code: "RULE_CONFLICT",
          reason: `rules ${other.ruleId} and ${replace.ruleId} require different values for ${replace.field}`,
        });
      }
      wanted.set(slot, replace);
    }
  }

  function targetState(target) {
    let state = targets.get(target);
    if (!state) state = { version: undefined, value: undefined, gone: false, args: null, breaker: null, identify: null, reversals: [] };
    setBounded(targets, target, state, maxTargets);
    return state;
  }

  function checkTarget(event, mutating, found) {
    if (event.target === undefined) return;
    if (scopeTargets) {
      const path = normalizePath(event.target);
      const inside = scopeTargets.some((t) => (t instanceof RegExp ? matches(t, path) : path === t || path.startsWith(`${t}/`)));
      drift.push(inside ? 0 : 1);
      if (drift.length > windowSize) drift.shift();
      const ratio = drift.reduce((a, b) => a + b, 0) / drift.length;
      found.drift = ratio;
      if (!inside && mutating) {
        found.items.push({ verdict: "halt", code: "OUT_OF_SCOPE_WRITE", reason: `write to ${show(event.target)} is outside the declared scope` });
      } else if (!inside && drift.length >= 3 && ratio > maxDrift) {
        found.items.push({
          verdict: "halt",
          code: "SCOPE_DRIFT",
          confidence: ratio,
          reason: `${Math.round(ratio * 100)}% of the last ${drift.length} targets are outside the declared scope`,
        });
      }
    }
    if (!mutating) return;
    const state = targetState(event.target);
    if (state.gone) {
      found.items.push({ verdict: "halt", code: "STALE_TARGET", reason: `${show(event.target)} no longer exists` });
    } else if (event.baseVersion !== undefined && state.version !== undefined && event.baseVersion !== state.version) {
      found.items.push({
        verdict: "halt",
        code: "STALE_TARGET",
        reason: `${show(event.target)} is at version ${show(state.version)}, but this write was planned against ${show(event.baseVersion)}; read it again`,
      });
    }
  }

  // A single undo is normal work, so only repeated returns to an earlier value count as thrashing.
  function checkOscillation(event, found) {
    if (event.target === undefined) return;
    const value = event.oldText !== undefined
      ? [event.oldText, event.newText ?? event.value]
      : event.value ?? event.args;
    if (value === undefined) return;
    const state = targetState(event.target);
    state.breaker ??= new FutilityBreaker({ windowSize: Math.min(32, windowSize), retryLimit: Number.MAX_SAFE_INTEGER });
    state.identify ??= createIdentifier(windowSize + 1);
    const step = state.breaker.step({ stateHash: state.identify(value) });
    state.reversals.push(step.reason === "STATE_CYCLE" ? 1 : 0);
    if (state.reversals.length > windowSize) state.reversals.shift();
    const returned = state.reversals.reduce((a, b) => a + b, 0);
    if (step.reason === "STATE_CYCLE" && returned >= maxReversals) {
      found.items.push({
        verdict: "halt",
        code: "OSCILLATION",
        reason: `${show(event.target)} went back to an earlier value ${returned} times in its last ${state.reversals.length} writes`,
      });
    }
  }

  function checkRunaway(event, found) {
    if (event.poll || pollTools.has(event.tool)) return;
    const key = callId([event.tool, event.target, event.args, event.value, event.oldText, event.newText]);
    repeats = key === lastCall ? repeats + 1 : 1;
    lastCall = key;
    if (repeats >= repeatLimit) {
      found.items.push({ verdict: "halt", code: "RUNAWAY_LOOP", reason: `the same ${event.tool ?? "action"} call was proposed ${repeats} times in a row` });
    }
  }

  function checkResult(event, found) {
    if (event.poll || pollTools.has(event.tool)) return;
    const step = results.step({
      pattern: String(callId([event.tool, event.target, event.args])),
      outputHash: outputId(event.output),
      mutating: false,
    });
    if (step.retryStreak === 1) repeats = Math.min(repeats, 1);
    if (step.tripped) {
      found.items.push({ verdict: "halt", code: "RUNAWAY_LOOP", reason: `${event.tool ?? "action"} returned the same result ${step.receipt.retryStreak} times in a row` });
    }
  }

  function checkCommit(event, found) {
    for (const [target, item] of outstanding) {
      found.items.push({ verdict: "halt", code: "UNRESOLVED_CONTRADICTION", ruleId: item.ruleId, reason: `${show(target)} still has an unresolved problem: ${item.reason}` });
    }
    const get = (target) => targets.get(target)?.value;
    for (const inv of invariants) {
      if (inv.on !== undefined && !matches(inv.on, event.tool ?? "commit")) continue;
      found.checked += 1;
      const missing = (inv.requires ?? []).filter((t) => get(t) === undefined);
      let problem = missing.length ? `${missing.join(", ")} not set` : null;
      if (!problem && inv.check) {
        try {
          const out = inv.check({ event, get, context });
          if (out !== true) problem = typeof out === "string" ? out : "check did not pass";
        } catch (error) {
          problem = `check threw: ${error.message}`;
        }
      }
      if (problem) found.items.push({ verdict: "halt", code: "PRECOMMIT_MISS", ruleId: inv.id, reason: `before commit, ${inv.id}: ${problem}` });
    }
  }

  function inspectStream(event, found) {
    if (event.callId === undefined || typeof event.field !== "string") throw new TypeError("token events need callId and field");
    const stream = streams.get(event.callId) ?? { args: {} };
    Object.assign(stream.args, event.args);
    const soFar = own(stream.args, event.field) ?? "";
    if (soFar.length < STREAM_CLIP) stream.args[event.field] = (soFar + String(event.delta ?? "")).slice(0, STREAM_CLIP);
    setBounded(streams, event.callId, stream, 64);
    if (norm(stream.args[event.field])) checkRules(stream.args, found, event.field);
  }

  function inspectAction(event, found) {
    const commit = event.type === "commit" || commitTools.has(event.tool);
    const mutating = event.mutating ?? (event.type === "call" && WRITE_TOOL_RE.test(event.tool ?? ""));
    if (event.callId !== undefined) streams.delete(event.callId);
    checkRules(event.args ?? {}, found);
    const broken = found.items[0];
    checkTarget(event, mutating, found);
    if (mutating) checkOscillation(event, found);
    checkRunaway(event, found);
    if (mutating && event.target !== undefined) {
      if (broken) setBounded(outstanding, event.target, broken, maxTargets);
      else outstanding.delete(event.target);
      if (!found.items.length) {
        const state = targetState(event.target);
        state.value = event.value ?? event.args;
        state.args = event.args ?? null;
      }
    }
    if (commit) checkCommit(event, found);
  }

  function inspectObservation(event) {
    if (event.target === undefined) throw new TypeError("observation events need a target");
    const state = targetState(event.target);
    state.gone = event.gone === true;
    if (event.version !== undefined) state.version = event.version;
    if (event.value !== undefined) state.value = event.value;
  }

  function finish(found, event, startedAt) {
    let top = null;
    for (const item of found.items) if (!top || RANK[item.verdict] > RANK[top.verdict]) top = item;
    const replace = found.items.filter((i) => i.replace).map((i) => i.replace);
    const verdict = top?.verdict ?? "ok";
    const out = {
      verdict,
      confidence: top ? top.confidence ?? 1 : 1 - found.drift,
      reason: top?.reason ?? (found.checked ? "all applicable checks passed" : "no rule applied"),
      code: top?.code ?? null,
      findings: found.items.map(({ code, reason, ruleId }) => ({ code, reason, ruleId })),
      checked: found.checked,
      undetermined: found.undetermined,
      seq,
      latencyMs: 0,
    };
    if (verdict === "patch") out.suggestedPatch = { target: event.target, callId: event.callId, replace };
    counts[verdict] += 1;
    const entry = { seq, type: event.type, tool: event.tool ?? null, target: event.target ?? null, verdict, code: out.code, latencyMs: 0 };
    record(entry);
    out.latencyMs = performance.now() - startedAt;
    entry.latencyMs = out.latencyMs;
    return out;
  }

  const blank = () => ({ items: [], checked: 0, undetermined: [], drift: 0 });

  function startScorer(event, verdict) {
    if (!scorer || (event.type !== "call" && event.type !== "commit")) return;
    if (pending.size >= maxPending) {
      counts.scorerDropped += 1;
      return;
    }
    const at = verdict.seq;
    const startedAt = performance.now();
    const job = Promise.resolve()
      .then(() => scorer(event, { verdict: verdict.verdict, context }))
      .then((score) => {
        if (!score || score.verdict === "ok") return;
        if (!(score.verdict in RANK) || !(score.confidence >= 0 && score.confidence <= 1)) throw new TypeError("scorer returned an invalid verdict");
        const advisory = {
          source: "scorer",
          verdict: score.verdict,
          confidence: score.confidence,
          reason: String(score.reason ?? "scorer flagged this step"),
          suggestedPatch: score.suggestedPatch,
          seq: at,
          stepsBehind: seq - at,
          latencyMs: performance.now() - startedAt,
        };
        counts.advisory += 1;
        record({ seq: at, type: "advisory", tool: event.tool ?? null, target: event.target ?? null, verdict: score.verdict, code: "SCORER", latencyMs: advisory.latencyMs });
        onAdvisory?.(advisory);
      })
      .catch(() => {
        counts.scorerErrors += 1;
      })
      .finally(() => pending.delete(job));
    pending.add(job);
  }

  function observe(input) {
    const startedAt = performance.now();
    const event = input?.type === undefined ? { ...input, type: "call" } : input;
    if (!EVENT_TYPES.has(event.type)) throw new TypeError(`unknown event type ${show(event.type)}`);
    seq += 1;
    const found = blank();
    if (event.type === "token") inspectStream(event, found);
    else if (event.type === "result") checkResult(event, found);
    else if (event.type === "observation") inspectObservation(event);
    else inspectAction(event, found);
    const verdict = finish(found, event, startedAt);
    startScorer(event, verdict);
    return verdict;
  }

  /** Add a rule mid-run. Returns earlier writes that the new rule contradicts; they block commit until rewritten. */
  function postNotice(rule) {
    const compiled = compileRule(rule);
    for (const old of [].concat(rule.supersedes ?? [])) {
      rules.delete(old);
      for (const [target, item] of outstanding) if (item.ruleId === old) outstanding.delete(target);
    }
    rules.set(compiled.id, compiled);
    const violations = [];
    for (const [target, state] of targets) {
      if (!state.args) continue;
      const found = blank();
      checkRule(compiled, state.args, undefined, found);
      if (!found.items.length) continue;
      setBounded(outstanding, target, found.items[0], maxTargets);
      violations.push({
        target,
        reason: found.items[0].reason,
        suggestedPatch: { target, replace: found.items.filter((i) => i.replace).map((i) => i.replace) },
      });
    }
    return violations;
  }

  function telemetry() {
    const size = Math.min(recorded, telemetrySize);
    const events = Array.from({ length: size }, (_, i) => ring[(recorded - size + i) % telemetrySize]);
    const times = events.filter((e) => e.type !== "advisory").map((e) => e.latencyMs).sort((a, b) => a - b);
    const at = (q) => (times.length ? times[Math.min(times.length - 1, Math.ceil(q * times.length) - 1)] : null);
    return {
      events,
      overwritten: recorded - size,
      counts: { ...counts },
      pending: pending.size,
      latencyMs: { p50: at(0.5), p99: at(0.99), max: at(1) },
    };
  }

  for (const rule of options.rules ?? []) {
    const compiled = compileRule(rule);
    if (rules.has(compiled.id)) throw new TypeError(`duplicate rule id ${rule.id}`);
    rules.set(compiled.id, compiled);
  }

  return {
    observe,
    postNotice,
    setContext: (values) => Object.assign(context, values),
    telemetry,
    settled: () => Promise.all(pending),
  };
}
