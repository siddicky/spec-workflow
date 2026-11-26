import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("new build lane setup comes from the approved recipe", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-ralph/SKILL.md", import.meta.url),
    "utf8",
  );
  const laneSetup = skill.split("\n").find((line) => line.startsWith("Each lane runs headless"));
  assert.ok(laneSetup);
  assert.doesNotMatch(laneSetup, /set at create time/i);
});
