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
