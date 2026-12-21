export class FutilityBreaker {
  constructor(options = {}) {
    this.windowSize = Math.max(3, Math.min(32, Number(options.windowSize) || 6));
    this.plateauLimit = Math.max(2, Number(options.plateauLimit) || 5);
    this.retryLimit = Math.max(2, Number(options.retryLimit) || 3);
    this.direction = options.direction === "up" ? "up" : "down";
    this.reset();
  }

  reset() {
    this.ring = new Array(this.windowSize);
    this.head = 0;
    this.size = 0;
    this.stepCount = 0;
    this.noProgressStreak = 0;
    this.retryStreak = 0;
    this.lastPattern = null;
    this.lastOutputHash = null;
    this.lastStateHash = null;
    this.bestGoalMetric = null;
  }

  _at(offsetFromOldest) {
    const start = (this.head - this.size + this.windowSize) % this.windowSize;
    return this.ring[(start + offsetFromOldest) % this.windowSize];
  }

  _push(entry) {
    this.ring[this.head] = entry;
    this.head = (this.head + 1) % this.windowSize;
    if (this.size < this.windowSize) this.size += 1;
  }

  _findStateCycle(stateHash) {
    if (stateHash === null || stateHash === undefined || stateHash === "") return null;
    let sawDifferent = false;
    for (let i = this.size - 1; i >= 0; i -= 1) {
      const prev = this._at(i);
      if (!prev || !prev.mutating || prev.stateHash === null || prev.stateHash === undefined) continue;
      if (prev.stateHash !== stateHash) {
        sawDifferent = true;
      } else if (sawDifferent) {
        return { period: this.size - i, repeatedStateHash: stateHash };
      }
    }
    return null;
  }

  step(input = {}) {
    this.stepCount += 1;
    const stateHash = input.stateHash ?? null;
    const pattern = String(input.pattern || "");
    const outputHash = input.outputHash ?? null;
    const mutating = input.mutating !== false;
    const hasGoal = typeof input.goalMetric === "number" && Number.isFinite(input.goalMetric);
    const goalMetric = hasGoal ? input.goalMetric : null;

    if (pattern && pattern === this.lastPattern && outputHash !== null && outputHash === this.lastOutputHash) {
      this.retryStreak += 1;
    } else if (mutating && pattern && pattern === this.lastPattern && stateHash !== null && stateHash === this.lastStateHash) {
      this.retryStreak += 1;
    } else {
      this.retryStreak = 1;
    }

    let goalDelta = null;
    if (mutating && hasGoal) {
      if (this.bestGoalMetric === null) {
        this.bestGoalMetric = goalMetric;
        this.noProgressStreak = 0;
        goalDelta = 1;
      } else {
        const improved = this.direction === "up"
          ? goalMetric > this.bestGoalMetric
          : goalMetric < this.bestGoalMetric;
        goalDelta = this.direction === "up"
          ? goalMetric - this.bestGoalMetric
          : this.bestGoalMetric - goalMetric;
        if (improved) {
          this.bestGoalMetric = goalMetric;
          this.noProgressStreak = 0;
        } else {
          this.noProgressStreak += 1;
        }
      }
    }

    const cycle = mutating ? this._findStateCycle(stateHash) : null;

    this._push({ step: this.stepCount, stateHash, pattern, outputHash, goalMetric, mutating });
    this.lastPattern = pattern;
    this.lastOutputHash = outputHash;
    this.lastStateHash = stateHash;

    if (cycle) {
      return {
        tripped: true,
        guardAction: "BLOCK_FUTILITY",
        reason: "STATE_CYCLE",
        explanation: `Detected state-hash cycle (${cycle.repeatedStateHash}) after ${cycle.period} steps.`,
        receipt: {
          reason: "STATE_CYCLE",
          stepCount: this.stepCount,
          period: cycle.period,
          stateHash: cycle.repeatedStateHash,
          pattern,
        },
      };
    }

    if (this.retryStreak >= this.retryLimit) {
      return {
        tripped: true,
        guardAction: "BLOCK_FUTILITY",
        reason: "TARPIT_RETRY",
        explanation: `Detected tarpit retry loop: "${pattern.slice(0, 80)}" repeated ${this.retryStreak} times with unchanged outcome.`,
        receipt: {
          reason: "TARPIT_RETRY",
          stepCount: this.stepCount,
          retryStreak: this.retryStreak,
          pattern,
          outputHash,
          stateHash,
        },
      };
    }

    if (mutating && hasGoal && this.noProgressStreak >= this.plateauLimit) {
      return {
        tripped: true,
        guardAction: "BLOCK_FUTILITY",
        reason: "ZERO_PROGRESS_PLATEAU",
        explanation: `Detected zero-progress plateau: ${this.noProgressStreak} consecutive mutating steps without improving goalMetric (best=${this.bestGoalMetric}, current=${goalMetric}).`,
        receipt: {
          reason: "ZERO_PROGRESS_PLATEAU",
          stepCount: this.stepCount,
          noProgressStreak: this.noProgressStreak,
          bestGoalMetric: this.bestGoalMetric,
          goalMetric,
          goalDelta,
          pattern,
        },
      };
    }

    return {
      tripped: false,
      guardAction: "ALLOW",
      reason: null,
      stepCount: this.stepCount,
      noProgressStreak: this.noProgressStreak,
      retryStreak: this.retryStreak,
      goalDelta,
    };
  }
}

