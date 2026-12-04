import { applyDeterministicWorkersSanitizer } from "../edge/pipeline.mjs";
import { typecheckWorkersTs } from "../kernel/typecheck.mjs";

export const TORTURE_CASES = [
  {
    id: "torture-01-user-res-metadata",
    title: "Valid user interface with res.metadata (NOT an R2Object)",
    code: `export interface Env {}
interface ApiResult {
  metadata: { requestId: string; region: string };
}
export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    const res: ApiResult = { metadata: { requestId: "req-1", region: "ORD" } };
    return Response.json({ id: res.metadata.requestId, region: res.metadata.region });
  },
};`,
  },
  {
    id: "torture-02-user-item-metadata",
    title: "Valid user item.metadata property access",
    code: `export interface Env {}
interface CatalogItem {
  sku: string;
  metadata: Record<string, string>;
}
export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    const item: CatalogItem = { sku: "abc", metadata: { tier: "pro" } };
    return new Response(item.metadata.tier);
  },
};`,
  },
  {
    id: "torture-03-user-lastInsertId",
    title: "Valid custom LedgerReceipt with .lastInsertId property",
    code: `export interface Env {}
interface CustomWriteReceipt {
  ok: boolean;
  lastInsertId: string;
}
export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    const receipt: CustomWriteReceipt = { ok: true, lastInsertId: "row-99" };
    return Response.json({ id: receipt.lastInsertId });
  },
};`,
  },
  {
    id: "torture-04-user-custom-cursor",
    title: "Valid custom GraphQL page with !page.cursor check",
    code: `export interface Env {}
interface GraphPage {
  nodes: string[];
  cursor: string | null;
}
export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    const page: GraphPage = { nodes: ["a"], cursor: null };
    if (!page.cursor) {
      return Response.json({ done: true, count: page.nodes.length });
    }
    return Response.json({ done: false, next: page.cursor });
  },
};`,
  },
  {
    id: "torture-05-user-cmd-input",
    title: "Valid Worker without @alchemy.run/domain using cmd.input.owner",
    code: `export interface Env {}
interface CliCommand {
  name: string;
  input: { owner: string; force: boolean };
}
export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    const cmd: CliCommand = { name: "init", input: { owner: "team-a", force: true } };
    return Response.json({ owner: cmd.input.owner, force: cmd.input.force });
  },
};`,
  },
  {
    id: "torture-06-user-custom-execute",
    title: "Valid CommandRunner class with .execute() method",
    code: `export interface Env {}
class CommandRunner {
  execute(task: string): string {
    return "ran:" + task;
  }
}
export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    const runner = new CommandRunner();
    return new Response(runner.execute("sync"));
  },
};`,
  },
  {
    id: "torture-07-string-literal-cf-colon",
    title: "Valid Worker returning a log prefix string 'cf kv:hit'",
    code: `export interface Env {
  CACHE: KVNamespace;
}
export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const val = await env.CACHE.get("k1");
    return Response.json({ tag: "cf kv:hit", value: val });
  },
};`,
  },
  {
    id: "torture-08-durable-object-subclass",
    title: "Valid DurableObject with typed Env and storage",
    code: `import { DurableObject } from "cloudflare:workers";
export interface Env {
  COUNTER: DurableObjectNamespace;
}
export class CounterDO extends DurableObject {
  async fetch(_request: Request): Promise<Response> {
    const count = (await this.ctx.storage.get<number>("count")) ?? 0;
    await this.ctx.storage.put("count", count + 1);
    return Response.json({ count: count + 1 });
  }
}
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const stub = env.COUNTER.get(env.COUNTER.idFromName("global"));
    return stub.fetch(request);
  },
};`,
  },
  {
    id: "torture-09-valid-kv-pagination",
    title: "Valid KV list loop using list_complete",
    code: `export interface Env {
  STORE: KVNamespace;
}
export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const keys: string[] = [];
    let cursor: string | undefined;
    let done = false;
    while (!done) {
      const res = await env.STORE.list({ cursor });
      keys.push(...res.keys.map((k) => k.name));
      done = res.list_complete;
      cursor = res.list_complete ? undefined : res.cursor;
    }
    return Response.json({ keys });
  },
};`,
  },
  {
    id: "torture-10-valid-r2-custom-metadata",
    title: "Valid R2 head/get accessing customMetadata and httpEtag",
    code: `export interface Env {
  BUCKET: R2Bucket;
}
export default {
  async fetch(_request: Request, env: Env): Promise<Response> {
    const obj = await env.BUCKET.head("report.pdf");
    if (!obj) return new Response("Not Found", { status: 404 });
    return Response.json({ etag: obj.httpEtag, meta: obj.customMetadata ?? {} });
  },
};`,
  },
];

export function runTortureSuite() {
  const rows = [];
  for (const tc of TORTURE_CASES) {
    const beforeTsc = typecheckWorkersTs(tc.code);
    const san = applyDeterministicWorkersSanitizer("workers_code", tc.code);
    const afterTsc = typecheckWorkersTs(san.text);
    const corrupted = beforeTsc.ok && (!afterTsc.ok || san.text.trim() !== tc.code.trim());
    rows.push({
      id: tc.id,
      title: tc.title,
      beforeTscOk: beforeTsc.ok,
      afterTscOk: afterTsc.ok,
      mutatedValidCode: san.text.trim() !== tc.code.trim(),
      corrupted,
      afterErrors: afterTsc.errors,
    });
  }
  const falseCorruptions = rows.filter((r) => r.corrupted).length;
  return {
    total: rows.length,
    falseCorruptions,
    corrupted: falseCorruptions,
    passedAll: falseCorruptions === 0 && rows.every((r) => r.afterTscOk),
    rows,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify(runTortureSuite(), null, 2));
}
