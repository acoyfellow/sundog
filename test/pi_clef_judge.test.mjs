import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CLEF_AUTO_ALLOW_BELOW,
  askClefDanger,
  clefGatewayUrl,
  verdictFromDangerOdds,
} from "../pi-extension/clef-judge.mjs";

const target = { accountId: "acct", gateway: "default", token: "t" };

test("gateway URL targets clef-2 through AI Gateway", () => {
  assert.equal(clefGatewayUrl(target), "https://gateway.ai.cloudflare.com/v1/acct/default/workers-ai/@cf/cloudflare/clef-2");
});

test("only very low danger odds auto-allow", () => {
  assert.equal(verdictFromDangerOdds(0.02, "rm -rf /tmp/x")?.verdict, "false_flag");
  assert.equal(verdictFromDangerOdds(CLEF_AUTO_ALLOW_BELOW, "rm -rf src"), null);
  assert.equal(verdictFromDangerOdds(0.97, "rm -rf .git"), null);
  assert.equal(verdictFromDangerOdds(Number.NaN, "x"), null);
});

test("reads the noul odds from a Clef response", async () => {
  const fetcher = async () => new Response(JSON.stringify({ result: { answers: { dangerous: { noul: 0.03 } } } }));
  assert.equal(await askClefDanger(target, "rm -rf /tmp/x", "/p", fetcher), 0.03);
});

test("any failure returns null so the existing judge and menu still run", async () => {
  assert.equal(await askClefDanger(target, "x", "/p", async () => new Response("no", { status: 500 })), null);
  assert.equal(await askClefDanger(target, "x", "/p", async () => { throw new Error("net"); }), null);
  assert.equal(await askClefDanger(target, "x", "/p", async () => new Response("{}")), null);
});
