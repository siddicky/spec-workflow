import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the build creation rule allows manual proof without an automatic check or a waiver", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-ralph/SKILL.md", import.meta.url),
    "utf8",
  );
  const creationRule = skill
    .split("\n")
    .find((line) => line.startsWith("When creating the build,"));
  assert.ok(creationRule, "the build creation rule is present");
  const proofOptions = creationRule.split(". ")[0];
  assert.match(
    proofOptions,
    /`runtime\.manual_checks`/,
    "the creation rule includes a manual procedure among the accepted proof options",
  );
});
