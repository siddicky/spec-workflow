import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const skill = readFileSync(
  new URL("../../skills/spec-ralph/SKILL.md", import.meta.url),
  "utf8",
);
const section = skill
  .split("### Resolving tasks that will not run")[1]
  .split("\n### ")[0];

const cases = [
  {
    name: "a pass on a lane superseded by the hand-over is settled",
    text: section,
    expected: /\b(?:this|the same|the hand-over)\b[^.\n]{0,100}\bsupersed\w*\b|\bsupersed\w*\b[^.\n]{0,100}\b(?:by|in|during) (?:this|the same) (?:call|hand-over)\b/i,
  },
  {
    name: "an unchecked twin can block a hand-over to a lane under review",
    text: section,
    expected: /\b(?:twin[^.\n]{0,160}(?:attesting|under review)|(?:attesting|under review)[^.\n]{0,160}twin)\b/i,
  },
  {
    name: "recording an interrupted iteration requires a usable result",
    text: section.split("\n").find((line) => /^\|.*workspace build.*`interrupted`/.test(line)),
    expected: /\b(?:usable|valid|can be recorded|can record)\b/i,
  },
];

for (const { name, text, expected } of cases) {
  test(name, () => assert.match(text ?? "", expected));
}
