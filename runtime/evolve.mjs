import { LessonStore } from "./lessons.mjs";

export class ReflectiveEvolver {
  constructor({ store = null, reflectFn = null } = {}) {
    this.store = store || new LessonStore({ loadDefault: false });
    this.reflectFn = reflectFn;
    this.pareto = [];
    this.history = [];
  }

  _dominates(a, b) {
    const accGe = a.passed >= b.passed;
    const costLe = a.neurons <= b.neurons;
    const strictlyBetter = a.passed > b.passed || a.neurons < b.neurons;
    return accGe && costLe && strictlyBetter;
  }

  recordPareto(point) {
    for (const p of this.pareto) {
      if (this._dominates(p, point)) return false;
    }
    this.pareto = this.pareto.filter((p) => !this._dominates(point, p));
    this.pareto.push(point);
    return true;
  }

  async reflectAndPropose(trajectory) {
    if (typeof this.reflectFn === "function") {
      return this.reflectFn(trajectory);
    }
    const clue = trajectory.firstDivergence?.clue || trajectory.error || "patch failed";
    return {
      id: `evolved-${trajectory.taskId}`,
      title: `Fix pattern for ${trajectory.taskId}`,
      keywords: [
        ...String(trajectory.taskId || "").split(/[_-]+/),
        ...String(trajectory.file || "").split(/[/.]+/),
      ].filter((k) => k.length >= 3),
      rule: `Avoid failure (${clue.slice(0, 160)}). Emit exact <<<SEARCH ${trajectory.file} ... === ... >>>REPLACE matching the file excerpt verbatim.`,
      sourceCore: trajectory.core || "reflective-evolver",
    };
  }

  async evolveOnFailure(trajectory, replayVerifyFn) {
    const candidate = await this.reflectAndPropose(trajectory);
    if (!candidate || !candidate.rule) {
      this.history.push({ taskId: trajectory.taskId, promoted: false, reason: "empty_candidate" });
      return { promoted: false, candidate: null };
    }
    const promo = await this.store.promoteIfVerified(candidate, async (cand) => {
      const res = await replayVerifyFn(cand);
      return { passed: Boolean(res?.passed) };
    });
    this.history.push({
      taskId: trajectory.taskId,
      lessonId: candidate.id,
      promoted: promo.promoted,
      reason: promo.reason,
    });
    return { promoted: promo.promoted, candidate, reason: promo.reason };
  }
}
