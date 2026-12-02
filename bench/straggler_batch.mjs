import { performance } from "node:perf_hooks";

export async function runStragglerFirst(items, workerFn, opts = {}) {
  const concurrency = Math.max(1, Number(opts.concurrency || 4));
  const weightFn =
    typeof opts.weight === "function"
      ? opts.weight
      : (item) => String(item?.prompt ?? item ?? "").length;

  const indexed = items.map((item, index) => ({
    item,
    index,
    weight: Number(weightFn(item, index)) || 0,
  }));
  indexed.sort((a, b) => b.weight - a.weight || a.index - b.index);

  const results = new Array(items.length);
  const dispatchOrder = [];
  let sequentialEstMs = 0;
  let cursor = 0;
  const tWall0 = performance.now();

  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, indexed.length)) }, async () => {
      while (true) {
        const k = cursor++;
        if (k >= indexed.length) break;
        const { item, index } = indexed[k];
        dispatchOrder.push(index);
        const t0 = performance.now();
        results[index] = await workerFn(item, index);
        sequentialEstMs += performance.now() - t0;
      }
    }),
  );

  const wallMs = Math.max(1, Math.round(performance.now() - tWall0));
  return {
    results,
    dispatchOrder,
    wallMs,
    sequentialEstMs: Math.round(sequentialEstMs),
    speedup: Number((sequentialEstMs / wallMs).toFixed(2)),
  };
}
