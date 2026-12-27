import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const skill = read("../../skills/spec-ralph/SKILL.md");
const readme = read("../../README.md");

test("the done-recipient explanation allows merge credit from a superseded lane", () => {
  const row = skill.split("\n").find((line) => /^\| done \|/.test(line));
  assert.ok(row, "the guide has no done-recipient row");
  assert.doesNotMatch(row, /merge runs only a test that passed on a lane that lands/i);
});

for (const [name, text] of [
  ["the skill", skill.split("\n").find((line) => line.startsWith("**A must-fail twin"))],
  ["the release notes", readme.split("\n").find((line) => line.startsWith("- **A hand-over"))],
]) {
  test(`${name} ties the twin refusal to a missing row on the reviewed head`, () => {
    assert.ok(text, "the hand-over warning is missing");
    assert.match(text, /twins:\s*true/);
    assert.match(text, /\b(?:row|entry|record)\b[^.\n]*\bhead\b|\bhead\b[^.\n]*\b(?:row|entry|record)\b/i);
  });
}
