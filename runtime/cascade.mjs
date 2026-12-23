export class CascadeRouter {
  constructor(opts = {}) {
    this.fastCore = opts.fastCore;
    this.strongCore = opts.strongCore;
    this.callCore = opts.callCore;
    this.validate = opts.validate;
    if (!this.fastCore || !this.strongCore || !this.callCore) {
      throw new Error("CascadeRouter requires fastCore, strongCore, and callCore");
    }
  }

  async run(taskInput, opts = {}) {
    const t0 = Date.now();
    const fast = await this.callCore(this.fastCore, taskInput, { tier: "fast", ...opts });
    const fastValid = this.validate ? await this.validate(fast, taskInput) : Boolean(fast?.content);
    if (fastValid) {
      return {
        tier: "fast",
        model: this.fastCore,
        escalated: false,
        content: fast.content,
        neurons: Number(fast.neurons || 0),
        totalNeurons: Number(fast.neurons || 0),
        ms: Date.now() - t0,
        fastResult: fast,
      };
    }

    const strong = await this.callCore(this.strongCore, taskInput, { tier: "strong", priorFailure: fast, ...opts });
    const totalNeurons = Number(fast.neurons || 0) + Number(strong.neurons || 0);
    return {
      tier: "strong",
      model: this.strongCore,
      escalated: true,
      content: strong.content,
      neurons: Number(strong.neurons || 0),
      totalNeurons,
      ms: Date.now() - t0,
      fastResult: fast,
      strongResult: strong,
    };
  }
}

function normalizeVerification(res, content) {
  if (typeof res === "boolean") {
    return { ok: res, canonical: res ? String(content ?? "").trim() : null, error: res ? "" : "verification_failed" };
  }
  const ok = Boolean(res?.ok);
  const canonical = res?.canonical !== undefined ? String(res.canonical) : ok ? String(content ?? "").trim() : null;
  return { ok, canonical, error: ok ? "" : String(res?.error || "verification_failed") };
}

function defaultRepairInput(taskInput, failedContent, error) {
  const base = typeof taskInput === "string" ? taskInput : JSON.stringify(taskInput);
  return [
    base,
    "",
    "Previous candidate failed deterministic verification:",
    `Error: ${error}`,
    "Previous output:",
    String(failedContent || "").slice(0, 1500),
    "Fix the exact error above and return only the corrected output.",
  ].join("\n");
}

export class VerifiedRepairHarness {
  constructor(opts = {}) {
    this.model = opts.model || "@cf/qwen/qwen3-30b-a3b-fp8";
    this.callModel = opts.callModel;
    this.verify = opts.verify;
    this.buildRepairInput = opts.buildRepairInput || defaultRepairInput;
    this.requireAgreement = opts.requireAgreement !== false;
    this.maxCandidates = Math.max(1, Math.min(5, Number(opts.maxCandidates ?? 4)));
    this.maxRepairHops = Math.max(0, Math.min(2, Number(opts.maxRepairHops ?? 1)));
    if (typeof this.callModel !== "function") {
      throw new Error("VerifiedRepairHarness requires callModel(model, input, opts)");
    }
    if (typeof this.verify !== "function") {
      throw new Error("VerifiedRepairHarness requires verify(result, taskInput)");
    }
  }

  async run(taskInput, opts = {}) {
    const t0 = Date.now();
    let calls = 0;
    let repairHops = 0;
    const errors = [];
    const votes = new Map();
    const verifiedCandidates = [];
    let lastCandidate = null;
    let lastError = "";

    const recordVerified = (res, v) => {
      const key = v.canonical ?? "";
      const prev = votes.get(key) || { count: 0, result: res, canonical: key };
      prev.count += 1;
      votes.set(key, prev);
      verifiedCandidates.push({ result: res, canonical: key });
      return prev.count;
    };

    const tryRepair = async (failedRes, err) => {
      if (repairHops >= this.maxRepairHops) return null;
      repairHops += 1;
      calls += 1;
      const repairInput = this.buildRepairInput(taskInput, failedRes?.content, err);
      const repaired = await this.callModel(this.model, repairInput, {
        ...opts,
        thinking: true,
        repairHop: repairHops,
        priorError: err,
        candidateIndex: calls,
      });
      const rv = normalizeVerification(await this.verify(repaired, taskInput), repaired?.content);
      if (rv.ok) {
        recordVerified(repaired, rv);
        return { repaired, rv };
      }
      errors.push(rv.error);
      lastCandidate = repaired;
      lastError = rv.error;
      return null;
    };

    for (let i = 0; i < this.maxCandidates; i++) {
      const thinking = i > 0;
      calls += 1;
      const candidate = await this.callModel(this.model, taskInput, {
        ...opts,
        thinking,
        repairHop: 0,
        candidateIndex: i + 1,
      });
      const v = normalizeVerification(await this.verify(candidate, taskInput), candidate?.content);
      lastCandidate = candidate;

      if (v.ok) {
        const count = recordVerified(candidate, v);
        if (!this.requireAgreement) {
          return {
            ok: true,
            verified: true,
            model: this.model,
            content: candidate?.content ?? "",
            canonical: v.canonical,
            choice: i === 0 ? "plain_verified" : "think_verified",
            calls,
            repairHops,
            errors,
            ms: Date.now() - t0,
          };
        }
        if (count >= 2) {
          return {
            ok: true,
            verified: true,
            model: this.model,
            content: candidate?.content ?? "",
            canonical: v.canonical,
            choice: `agree2of${verifiedCandidates.length}`,
            calls,
            repairHops,
            errors,
            ms: Date.now() - t0,
          };
        }
      } else {
        errors.push(v.error);
        lastError = v.error;
        const fixed = await tryRepair(candidate, v.error);
        if (fixed) {
          const entry = votes.get(fixed.rv.canonical);
          if (!this.requireAgreement || (entry && entry.count >= 2)) {
            return {
              ok: true,
              verified: true,
              model: this.model,
              content: fixed.repaired?.content ?? "",
              canonical: fixed.rv.canonical,
              choice: this.requireAgreement ? `repair_agree2of${verifiedCandidates.length}` : "repair_verified",
              calls,
              repairHops,
              errors,
              ms: Date.now() - t0,
            };
          }
        }
      }
    }

    if (verifiedCandidates.length > 0) {
      const best = verifiedCandidates[verifiedCandidates.length - 1];
      return {
        ok: true,
        verified: true,
        model: this.model,
        content: best.result?.content ?? "",
        canonical: best.canonical,
        choice: "fallback_verified",
        calls,
        repairHops,
        errors,
        ms: Date.now() - t0,
      };
    }

    return {
      ok: false,
      verified: false,
      model: this.model,
      content: lastCandidate?.content ?? "",
      canonical: null,
      choice: "failed",
      calls,
      repairHops,
      errors: errors.length ? errors : [lastError || "verification_failed"],
      ms: Date.now() - t0,
    };
  }
}
