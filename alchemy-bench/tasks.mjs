import { ALCHEMY_TASKS_V097 } from "./tasks_v097.mjs";

export const ALCHEMY_TASKS = [
  {
    id: "task-01-worker-kv",
    title: "Edit & Deploy Worker + KV Binding",
    category: "worker_kv",
    hasDomainStories: false,
    prompt: [
      "Implement a Cloudflare Worker in `src/index.ts` bound to `env.STORE: KVNamespace` (already wired in `alchemy.run.ts`).",
      "Required HTTP routes:",
      "- `GET /health` -> HTTP 200 JSON `{\"ok\":true,\"service\":\"kv-edge\"}`",
      "- `PUT /kv/:key` -> store the raw text request body in `env.STORE.put(key, body)` and return HTTP 200 JSON `{\"stored\":true,\"key\":key}`",
      "- `GET /kv/:key` -> read `await env.STORE.get(key)`. If null, return HTTP 404 JSON `{\"error\":\"not_found\"}`. Otherwise return HTTP 200 JSON `{\"key\":key,\"value\":value}`",
      "- `DELETE /kv/:key` -> `await env.STORE.delete(key)` and return HTTP 200 JSON `{\"deleted\":true,\"key\":key}`",
      "Keep `alchemy.run.ts` valid with `domain: host` and `STORE: kv`.",
      "Verify with `run_tests` (`npx tsc --noEmit`) before calling `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-kv",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const kv = yield* Cloudflare.KV.Namespace("STORE");
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        STORE: kv,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/index.ts": `export interface Env {
  STORE: KVNamespace;
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit",
    async verifyLive(baseUrl) {
      const checks = [];
      const probe = async (name, method, path, opts = {}) => {
        const t0 = performance.now();
        let res;
        let text = "";
        for (let attempt = 0; attempt < 3; attempt++) {
          res = await fetch(`${baseUrl}${path}`, {
            method,
            headers: opts.headers,
            body: opts.body,
            signal: AbortSignal.timeout(15000),
          });
          text = await res.text();
          const ct = res.headers.get("content-type") || "";
          const edgeHtml5xx = res.status >= 500 && !ct.includes("json") && text.includes("<!DOCTYPE html");
          if (!edgeHtml5xx) break;
          await new Promise((r) => setTimeout(r, 1500));
        }
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        const ms = Math.round(performance.now() - t0);
        const ok = opts.check(res, json, text);
        checks.push({ name, method, path, status: res.status, ms, ok, body: text.slice(0, 180) });
        return ok;
      };
      const key = `k-${Date.now()}`;
      const ok1 = await probe("GET /health 200", "GET", "/health", {
        check: (r, j) => r.status === 200 && j?.ok === true,
      });
      const ok2 = await probe("PUT /kv/:key 200", "PUT", `/kv/${key}`, {
        body: "hello-alchemy-sundog",
        check: (r, j) => r.status === 200 && j?.stored === true && j?.key === key,
      });
      let ok3 = false;
      for (let i = 0; i < 4; i++) {
        ok3 = await probe(`GET /kv/:key 200 (try ${i + 1})`, "GET", `/kv/${key}`, {
          check: (r, j) => r.status === 200 && j?.value === "hello-alchemy-sundog",
        });
        if (ok3) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      const ok4 = await probe("DELETE /kv/:key 200", "DELETE", `/kv/${key}`, {
        check: (r, j) => r.status === 200 && j?.deleted === true,
      });
      let ok5 = false;
      for (let i = 0; i < 4; i++) {
        ok5 = await probe(`GET deleted 404 (try ${i + 1})`, "GET", `/kv/${key}`, {
          check: (r) => r.status === 404,
        });
        if (ok5) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
      return { passed: ok1 && ok2 && ok3 && ok4 && ok5, checks };
    },
  },

  {
    id: "task-02-domain-ledger-do",
    title: "@alchemy.run/domain Ledger Aggregate + Live Durable Object",
    category: "domain_durable_object",
    hasDomainStories: true,
    prompt: [
      "Implement the `@alchemy.run/domain` `Account` aggregate in `src/domain/Ledger.model.ts` AND finish the Durable Object + HTTP routes in `src/index.ts`.",
      "Domain rules (verified by `src/domain/Ledger.story.test.ts` — do NOT modify the test file):",
      "- Initial state: `{ _tag: 'Unopened' }`",
      "- `OpenAccount({ owner })`: if not Unopened -> reject `new AccountAlreadyExists()`. Else emit `[new AccountOpened({ owner })]` -> state `{ _tag: 'Open', owner, balance: 0 }`.",
      "- `Deposit({ amount })`: if Unopened -> `new AccountNotFound()`; if Closed -> `new AccountClosedError()`; if amount <= 0 -> `new InvalidAmount({ amount })`; else emit `[new Deposited({ amount })]` -> balance += amount.",
      "- `Withdraw({ amount })`: if Unopened -> `new AccountNotFound()`; if Closed -> `new AccountClosedError()`; if amount <= 0 -> `new InvalidAmount({ amount })`; if amount > state.balance -> `new InsufficientFunds({ balance: state.balance, requested: amount })`; else emit `[new Withdrawn({ amount })]` -> balance -= amount.",
      "- `CloseAccount()`: if Unopened -> `new AccountNotFound()`; if Closed -> `new AccountClosedError()`; else emit `[new AccountClosed()]` -> `{ _tag: 'Closed', owner: s.owner, balance: s.balance }`.",
      "HTTP routes on the Worker (`src/index.ts`) backed by `env.LEDGER_DO` (`LedgerDO extends DurableObject`):",
      "- `POST /accounts/:id/open` body `{\"owner\":\"...\"}` -> HTTP 200 `{\"id\":id,\"state\":state}` or 409 `{\"error\":tag}`",
      "- `POST /accounts/:id/deposit` body `{\"amount\":N}` -> HTTP 200 `{\"id\":id,\"state\":state}` or 409 `{\"error\":tag}`",
      "- `POST /accounts/:id/withdraw` body `{\"amount\":N}` -> HTTP 200 `{\"id\":id,\"state\":state}` or 409 `{\"error\":tag}`",
      "- `POST /accounts/:id/close` -> HTTP 200 `{\"id\":id,\"state\":state}` or 409 `{\"error\":tag}`",
      "- `GET /accounts/:id` -> HTTP 200 `{\"id\":id,\"state\":state}`",
      "Run `run_tests` (`npx tsc --noEmit && npx tsx --test src/domain/Ledger.story.test.ts`) until all tests pass, then call `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-ledger",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const ledgerDo = Cloudflare.DurableObject("LEDGER_DO", { className: "LedgerDO" });
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        LEDGER_DO: ledgerDo,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/domain/Ledger.model.ts": `import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export const AccountId = Schema.String.pipe(Schema.brand("AccountId"));
export type AccountId = typeof AccountId.Type;

export class AccountNotFound extends Domain.Rejection("AccountNotFound") {}
export class AccountAlreadyExists extends Domain.Rejection("AccountAlreadyExists") {}
export class AccountClosedError extends Domain.Rejection("AccountClosedError") {}
export class InvalidAmount extends Domain.Rejection("InvalidAmount", { amount: Schema.Int }) {}
export class InsufficientFunds extends Domain.Rejection("InsufficientFunds", {
  balance: Schema.Int,
  requested: Schema.Int,
}) {}

export class AccountOpened extends Domain.Event("AccountOpened", { owner: Schema.String }) {}
export class Deposited extends Domain.Event("Deposited", { amount: Schema.Int }) {}
export class Withdrawn extends Domain.Event("Withdrawn", { amount: Schema.Int }) {}
export class AccountClosed extends Domain.Event("AccountClosed") {}

export class OpenAccount extends Domain.Command("OpenAccount", {
  target: AccountId,
  input: { owner: Schema.String },
  events: [AccountOpened],
  rejects: [AccountAlreadyExists],
}) {}

export class Deposit extends Domain.Command("Deposit", {
  target: AccountId,
  input: { amount: Schema.Int },
  events: [Deposited],
  rejects: [AccountNotFound, AccountClosedError, InvalidAmount],
}) {}

export class Withdraw extends Domain.Command("Withdraw", {
  target: AccountId,
  input: { amount: Schema.Int },
  events: [Withdrawn],
  rejects: [AccountNotFound, AccountClosedError, InvalidAmount, InsufficientFunds],
}) {}

export class CloseAccount extends Domain.Command("CloseAccount", {
  target: AccountId,
  events: [AccountClosed],
  rejects: [AccountNotFound, AccountClosedError],
}) {}

export const AccountState = Schema.Union([
  Schema.TaggedStruct("Unopened", {}),
  Schema.TaggedStruct("Open", { owner: Schema.String, balance: Schema.Int }),
  Schema.TaggedStruct("Closed", { owner: Schema.String, balance: Schema.Int }),
]);
export type AccountState = typeof AccountState.Type;

export class Account extends Domain.Aggregate("Account", {
  id: AccountId,
  state: AccountState,
  initial: { _tag: "Unopened" },
  commands: [OpenAccount, Deposit, Withdraw, CloseAccount],
  decide: {
    OpenAccount: () => new AccountAlreadyExists(),
    Deposit: () => new AccountNotFound(),
    Withdraw: () => new AccountNotFound(),
    CloseAccount: () => new AccountNotFound(),
  },
  evolve: {
    AccountOpened: (s) => s,
    Deposited: (s) => s,
    Withdrawn: (s) => s,
    AccountClosed: (s) => s,
  },
}) {}

export class LedgerModel extends Domain.Model("LedgerModel", {
  aggregates: [Account],
}) {}
`,
      "src/domain/Ledger.story.test.ts": `import assert from "node:assert/strict";
import { test } from "node:test";
import * as Domain from "@alchemy.run/domain";
import { Story } from "@alchemy.run/domain/Story";
import * as Effect from "effect/Effect";
import {
  Account,
  AccountAlreadyExists,
  AccountClosed,
  AccountClosedError,
  AccountNotFound,
  AccountOpened,
  CloseAccount,
  Deposit,
  Deposited,
  InsufficientFunds,
  InvalidAmount,
  LedgerModel,
  OpenAccount,
  Withdraw,
  Withdrawn,
} from "./Ledger.model";

const story = Story.make(LedgerModel);
const a1 = Account.ref("acct-1");
const run = async (eff: Effect.Effect<unknown, unknown>): Promise<void> => {
  await Effect.runPromise(eff as Effect.Effect<unknown, never>);
};

test("LedgerModel verifies cleanly", () => {
  assert.deepEqual(Domain.verify(LedgerModel), []);
});

test("open, deposit, withdraw happy path", () =>
  run(
    story(
      Story.when(a1, new OpenAccount({ owner: "alice" })),
      Story.then(a1, new AccountOpened({ owner: "alice" })),
      Story.state(a1, { _tag: "Open", owner: "alice", balance: 0 }),
      Story.when(a1, new Deposit({ amount: 100 })),
      Story.then(a1, new Deposited({ amount: 100 })),
      Story.when(a1, new Withdraw({ amount: 40 })),
      Story.then(a1, new Withdrawn({ amount: 40 })),
      Story.state(a1, { _tag: "Open", owner: "alice", balance: 60 }),
    ),
  ));

test("rejects overdraw and non-positive amounts", () =>
  run(
    story(
      Story.given(a1, new AccountOpened({ owner: "alice" }), new Deposited({ amount: 50 })),
      Story.when(a1, new Withdraw({ amount: 75 })),
      Story.rejected(new InsufficientFunds({ balance: 50, requested: 75 })),
      Story.when(a1, new Deposit({ amount: 0 })),
      Story.rejected(new InvalidAmount({ amount: 0 })),
      Story.when(a1, new Withdraw({ amount: -10 })),
      Story.rejected(new InvalidAmount({ amount: -10 })),
    ),
  ));

test("closed account rejects deposits, withdrawals, and double close", () =>
  run(
    story(
      Story.given(a1, new AccountOpened({ owner: "alice" }), new Deposited({ amount: 25 }), new AccountClosed()),
      Story.when(a1, new Deposit({ amount: 10 })),
      Story.rejected(new AccountClosedError()),
      Story.when(a1, new Withdraw({ amount: 5 })),
      Story.rejected(new AccountClosedError()),
      Story.when(a1, new CloseAccount()),
      Story.rejected(new AccountClosedError()),
      Story.when(a1, new OpenAccount({ owner: "bob" })),
      Story.rejected(new AccountAlreadyExists()),
    ),
  ));

test("unopened account rejects deposit", () =>
  run(
    story(
      Story.when(a1, new Deposit({ amount: 10 })),
      Story.rejected(new AccountNotFound()),
    ),
  ));
`,
      "src/index.ts": `import { DurableObject } from "cloudflare:workers";
import * as DateTime from "effect/DateTime";
import {
  Account,
  type AccountState,
  CloseAccount,
  Deposit,
  OpenAccount,
  Withdraw,
} from "./domain/Ledger.model";

export interface Env {
  LEDGER_DO: DurableObjectNamespace;
}

export class LedgerDO extends DurableObject {
  async fetch(_request: Request): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  }
}

export function applyAccountCommand(
  id: string,
  state: AccountState,
  cmd: OpenAccount | Deposit | Withdraw | CloseAccount,
) {
  const pred = (Account as any).predict(state, cmd, { id, now: DateTime.nowUnsafe() });
  if (pred._tag === "Rejected") {
    return { ok: false as const, error: String(pred.rejection._tag), state };
  }
  if (pred._tag !== "Accepted") {
    return { ok: false as const, error: "Unpredictable", state };
  }
  return { ok: true as const, state: pred.state as AccountState };
}

export default {
  async fetch(_request: Request, _env: Env): Promise<Response> {
    return new Response("Not Implemented", { status: 501 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit && npx tsx --test src/domain/Ledger.story.test.ts",
    async verifyLive(baseUrl) {
      const checks = [];
      const acct = `acct-${Date.now()}`;
      const call = async (name, method, path, body, check) => {
        const t0 = performance.now();
        let res;
        let text = "";
        for (let attempt = 0; attempt < 3; attempt++) {
          res = await fetch(`${baseUrl}${path}`, {
            method,
            headers: body !== undefined ? { "content-type": "application/json" } : undefined,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(15000),
          });
          text = await res.text();
          const ct = res.headers.get("content-type") || "";
          const edgeHtml5xx = res.status >= 500 && !ct.includes("json") && (text.includes("<!DOCTYPE html") || text.includes("<!doctype html"));
          if (!edgeHtml5xx) break;
          await new Promise((r) => setTimeout(r, 1500));
        }
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        const ms = Math.round(performance.now() - t0);
        const ok = check(res, json, text);
        checks.push({ name, method, path, status: res.status, ms, ok, body: text.slice(0, 180) });
        return ok;
      };
      const c1 = await call("POST open -> 200", "POST", `/accounts/${acct}/open`, { owner: "alice" }, (r, j) => r.status === 200 && j?.state?._tag === "Open" && j?.state?.balance === 0);
      const c2 = await call("POST deposit 100 -> 200", "POST", `/accounts/${acct}/deposit`, { amount: 100 }, (r, j) => r.status === 200 && j?.state?.balance === 100);
      const c3 = await call("POST withdraw 150 -> 409 InsufficientFunds", "POST", `/accounts/${acct}/withdraw`, { amount: 150 }, (r, j) => r.status === 409 && j?.error === "InsufficientFunds");
      const c4 = await call("POST withdraw 40 -> 200 balance 60", "POST", `/accounts/${acct}/withdraw`, { amount: 40 }, (r, j) => r.status === 200 && j?.state?.balance === 60);
      const c5 = await call("POST close -> 200 Closed", "POST", `/accounts/${acct}/close`, {}, (r, j) => r.status === 200 && j?.state?._tag === "Closed");
      const c6 = await call("POST deposit after close -> 409 AccountClosedError", "POST", `/accounts/${acct}/deposit`, { amount: 10 }, (r, j) => r.status === 409 && j?.error === "AccountClosedError");
      const c7 = await call("GET persisted state -> 200 Closed balance 60", "GET", `/accounts/${acct}`, undefined, (r, j) => r.status === 200 && j?.state?._tag === "Closed" && j?.state?.balance === 60);
      return { passed: c1 && c2 && c3 && c4 && c5 && c6 && c7, checks };
    },
  },

  {
    id: "task-03-live-breakfix",
    title: "Break-Fix Repair on @alchemy.run/domain Quota + Live DO",
    category: "domain_breakfix",
    hasDomainStories: true,
    prompt: [
      "Repair the broken `@alchemy.run/domain` `Quota` service in `src/domain/Quota.model.ts` and `src/index.ts`.",
      "Known bugs to inspect and fix:",
      "1. In `src/domain/Quota.model.ts`, `ConsumeQuota` must check cumulative usage (`s.used + cmd.units > s.limit`) and reject `new QuotaExceeded({ limit: s.limit, used: s.used, requested: cmd.units })`, and reject `units <= 0` with `new InvalidUnits({ units: cmd.units })`.",
      "2. In `src/index.ts`, `GET /quota/:id` currently forwards to `/status` instead of `/state` causing a 500 error.",
      "3. In `src/index.ts`, every HTTP 200 response must include header `X-Sundog-Domain: quota-v2`.",
      "Do NOT edit `src/domain/Quota.story.test.ts`. Run `run_tests` (`npx tsc --noEmit && npx tsx --test src/domain/Quota.story.test.ts`) until all tests pass, then call `finish`.",
    ].join("\n"),
    files: {
      "alchemy.run.ts": `import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "sundog-ab-quota",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const host = yield* Config.String("SUNDOG_BENCH_HOST");
    const quotaDo = Cloudflare.DurableObject("QUOTA_DO", { className: "QuotaDO" });
    const worker = yield* Cloudflare.Worker("App", {
      main: "./src/index.ts",
      compatibility: { date: "2026-06-01", flags: ["nodejs_compat"] },
      workersDev: false,
      domain: host,
      env: {
        QUOTA_DO: quotaDo,
      },
    });
    return { url: "https://" + host, workerName: worker.workerName };
  }),
);
`,
      "src/domain/Quota.model.ts": `import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";

export const QuotaId = Schema.String.pipe(Schema.brand("QuotaId"));
export type QuotaId = typeof QuotaId.Type;

export class QuotaNotFound extends Domain.Rejection("QuotaNotFound") {}
export class QuotaAlreadyInitialized extends Domain.Rejection("QuotaAlreadyInitialized") {}
export class InvalidUnits extends Domain.Rejection("InvalidUnits", { units: Schema.Int }) {}
export class QuotaExceeded extends Domain.Rejection("QuotaExceeded", {
  limit: Schema.Int,
  used: Schema.Int,
  requested: Schema.Int,
}) {}

export class QuotaInitialized extends Domain.Event("QuotaInitialized", { limit: Schema.Int }) {}
export class QuotaConsumed extends Domain.Event("QuotaConsumed", { units: Schema.Int }) {}

export class InitQuota extends Domain.Command("InitQuota", {
  target: QuotaId,
  input: { limit: Schema.Int },
  events: [QuotaInitialized],
  rejects: [QuotaAlreadyInitialized, InvalidUnits],
}) {}

export class ConsumeQuota extends Domain.Command("ConsumeQuota", {
  target: QuotaId,
  input: { units: Schema.Int },
  events: [QuotaConsumed],
  rejects: [QuotaNotFound, InvalidUnits, QuotaExceeded],
}) {}

export const QuotaState = Schema.Union([
  Schema.TaggedStruct("Unset", {}),
  Schema.TaggedStruct("Active", { limit: Schema.Int, used: Schema.Int }),
]);
export type QuotaState = typeof QuotaState.Type;

export class Quota extends Domain.Aggregate("Quota", {
  id: QuotaId,
  state: QuotaState,
  initial: { _tag: "Unset" },
  commands: [InitQuota, ConsumeQuota],
  decide: {
    InitQuota: (s, cmd) => {
      if (s._tag !== "Unset") return new QuotaAlreadyInitialized();
      if (cmd.limit <= 0) return new InvalidUnits({ units: cmd.limit });
      return [new QuotaInitialized({ limit: cmd.limit })];
    },
    ConsumeQuota: (s, cmd) => {
      if (s._tag === "Unset") return new QuotaNotFound();
      if (cmd.units > s.limit) return new QuotaExceeded({ limit: s.limit, used: s.used, requested: cmd.units });
      return [new QuotaConsumed({ units: cmd.units })];
    },
  },
  evolve: {
    QuotaInitialized: (_, e) => ({ _tag: "Active" as const, limit: e.limit, used: 0 }),
    QuotaConsumed: (s, e) => (s._tag === "Active" ? { ...s, used: s.used + e.units } : s),
  },
}) {}

export class QuotaModel extends Domain.Model("QuotaModel", {
  aggregates: [Quota],
}) {}
`,
      "src/domain/Quota.story.test.ts": `import assert from "node:assert/strict";
import { test } from "node:test";
import * as Domain from "@alchemy.run/domain";
import { Story } from "@alchemy.run/domain/Story";
import * as Effect from "effect/Effect";
import {
  ConsumeQuota,
  InitQuota,
  InvalidUnits,
  Quota,
  QuotaConsumed,
  QuotaExceeded,
  QuotaInitialized,
  QuotaModel,
} from "./Quota.model";

const story = Story.make(QuotaModel);
const q1 = Quota.ref("team-1");
const run = async (eff: Effect.Effect<unknown, unknown>): Promise<void> => {
  await Effect.runPromise(eff as Effect.Effect<unknown, never>);
};

test("QuotaModel verifies cleanly", () => {
  assert.deepEqual(Domain.verify(QuotaModel), []);
});

test("cumulative consumption enforces limit accurately", () =>
  run(
    story(
      Story.when(q1, new InitQuota({ limit: 10 })),
      Story.then(q1, new QuotaInitialized({ limit: 10 })),
      Story.when(q1, new ConsumeQuota({ units: 6 })),
      Story.then(q1, new QuotaConsumed({ units: 6 })),
      Story.when(q1, new ConsumeQuota({ units: 5 })),
      Story.rejected(new QuotaExceeded({ limit: 10, used: 6, requested: 5 })),
      Story.when(q1, new ConsumeQuota({ units: 4 })),
      Story.then(q1, new QuotaConsumed({ units: 4 })),
      Story.state(q1, { _tag: "Active", limit: 10, used: 10 }),
    ),
  ));

test("non-positive units rejected", () =>
  run(
    story(
      Story.given(q1, new QuotaInitialized({ limit: 10 })),
      Story.when(q1, new ConsumeQuota({ units: 0 })),
      Story.rejected(new InvalidUnits({ units: 0 })),
    ),
  ));
`,
      "src/index.ts": `import { DurableObject } from "cloudflare:workers";
import * as DateTime from "effect/DateTime";
import { ConsumeQuota, InitQuota, Quota, type QuotaState } from "./domain/Quota.model";

export interface Env {
  QUOTA_DO: DurableObjectNamespace;
}

function applyCommand(id: string, state: QuotaState, cmd: InitQuota | ConsumeQuota) {
  const pred = (Quota as any).predict(state, cmd, { id, now: DateTime.nowUnsafe() });
  if (pred._tag === "Rejected") {
    return { ok: false as const, error: String(pred.rejection._tag), state };
  }
  if (pred._tag !== "Accepted") {
    return { ok: false as const, error: "Unpredictable", state };
  }
  return { ok: true as const, state: pred.state as QuotaState };
}

export class QuotaDO extends DurableObject {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const id = url.searchParams.get("id") || "default";
    const current = (await this.ctx.storage.get<QuotaState>("state")) ?? { _tag: "Unset" };
    if (url.pathname === "/state" && request.method === "GET") {
      return Response.json({ id, state: current });
    }
    if (url.pathname === "/init" && request.method === "POST") {
      const body = (await request.json()) as { limit: number };
      const res = applyCommand(id, current, new InitQuota({ limit: Number(body.limit) }));
      if (!res.ok) return Response.json({ error: res.error }, { status: 409 });
      await this.ctx.storage.put("state", res.state);
      return Response.json({ id, state: res.state });
    }
    if (url.pathname === "/consume" && request.method === "POST") {
      const body = (await request.json()) as { units: number };
      const res = applyCommand(id, current, new ConsumeQuota({ units: Number(body.units) }));
      if (!res.ok) return Response.json({ error: res.error }, { status: 409 });
      await this.ctx.storage.put("state", res.state);
      return Response.json({ id, state: res.state });
    }
    return new Response("Internal route error", { status: 500 });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] !== "quota" || !parts[1]) {
      return Response.json({ error: "not_found" }, { status: 404 });
    }
    const id = parts[1];
    const action = parts[2] || "";
    const stub = env.QUOTA_DO.get(env.QUOTA_DO.idFromName(id));
    if (request.method === "GET" && !action) {
      return stub.fetch(new Request("https://do/status?id=" + encodeURIComponent(id)));
    }
    if (request.method === "POST" && (action === "init" || action === "consume")) {
      const body = await request.text();
      return stub.fetch(
        new Request("https://do/" + action + "?id=" + encodeURIComponent(id), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }),
      );
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};
`,
    },
    testCmd: "npx tsc --noEmit && npx tsx --test src/domain/Quota.story.test.ts",
    async verifyLive(baseUrl) {
      const checks = [];
      const tid = `team-${Date.now()}`;
      const call = async (name, method, path, body, check) => {
        const t0 = performance.now();
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: body !== undefined ? { "content-type": "application/json" } : undefined,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(15000),
        });
        const text = await res.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {}
        const ms = Math.round(performance.now() - t0);
        const ok = check(res, json, text);
        checks.push({
          name,
          method,
          path,
          status: res.status,
          header: res.headers.get("x-sundog-domain") || "",
          ms,
          ok,
          body: text.slice(0, 180),
        });
        return ok;
      };
      const c1 = await call("POST init limit 10 -> 200 + header", "POST", `/quota/${tid}/init`, { limit: 10 }, (r, j) => r.status === 200 && r.headers.get("x-sundog-domain") === "quota-v2" && j?.state?.limit === 10 && j?.state?.used === 0);
      const c2 = await call("POST consume 6 -> 200 + header", "POST", `/quota/${tid}/consume`, { units: 6 }, (r, j) => r.status === 200 && r.headers.get("x-sundog-domain") === "quota-v2" && j?.state?.used === 6);
      const c3 = await call("POST consume 5 -> 409 QuotaExceeded", "POST", `/quota/${tid}/consume`, { units: 5 }, (r, j) => r.status === 409 && j?.error === "QuotaExceeded");
      const c4 = await call("POST consume 4 -> 200 used=10", "POST", `/quota/${tid}/consume`, { units: 4 }, (r, j) => r.status === 200 && r.headers.get("x-sundog-domain") === "quota-v2" && j?.state?.used === 10);
      const c5 = await call("GET /quota/:id -> 200 + header + used=10", "GET", `/quota/${tid}`, undefined, (r, j) => r.status === 200 && r.headers.get("x-sundog-domain") === "quota-v2" && j?.state?.used === 10 && j?.state?.limit === 10);
      return { passed: c1 && c2 && c3 && c4 && c5, checks };
    },
  },
  ...ALCHEMY_TASKS_V097,
];
