import { test } from "node:test";
import assert from "node:assert/strict";
import { clampForPrompt } from "../pi-extension/prompt-clamp.mjs";

test("short text is unchanged", () => {
  assert.equal(clampForPrompt("rm -rf build", 6, 160), "rm -rf build");
});

test("long multi-line command is cut to a fixed height", () => {
  const command = Array.from({ length: 80 }, (_, i) => `echo line ${i}`).join("\n");
  const out = clampForPrompt(command, 6, 160);
  const lines = out.split("\n");
  assert.equal(lines.length, 7);
  assert.match(lines[6], /74 more lines hidden/);
});

test("one very long line is cut to the line width", () => {
  const out = clampForPrompt("x".repeat(5000), 6, 160);
  assert.equal(out.length, 160);
  assert.ok(out.endsWith("\u2026"));
});
