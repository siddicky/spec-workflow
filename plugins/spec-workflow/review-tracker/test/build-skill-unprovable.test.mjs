import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the build instructions preserve the operator's unprovable option", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-ralph/SKILL.md", import.meta.url),
    "utf8",
  );
  const unconditionalCheckInstructions = skill
    .split(/\n\n+/)
    .filter((paragraph) =>
      /define `runtime\.checks` for every acceptance criterion/i.test(paragraph)
    )
    .filter((paragraph) => !/unprovable/.test(paragraph));

  assert.deepEqual(
    unconditionalCheckInstructions.map((paragraph) => paragraph.split(". ")[0]),
    [],
    "The build instructions must not require an automatic check for every AC without allowing an operator-provided unprovable reason.",
  );
});
