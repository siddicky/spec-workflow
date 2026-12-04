import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("AC-7 the stale result row allows drift before any credited pass", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-guard/SKILL.md", import.meta.url),
    "utf8",
  );
  const row = skill.split("\n").find((line) => /^\|\s*`?stale`?\b/.test(line));
  assert.ok(row, "the result table has a stale row");
  const condition = row.split("|")[1];
  assert.doesNotMatch(
    condition,
    /\bsince (?:the|a) (?:last |previous |recorded |credited )*pass\b/i,
    "a coverage report finding can return stale on the first recording",
  );
});
