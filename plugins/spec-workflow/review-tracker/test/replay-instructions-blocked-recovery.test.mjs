import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { visibleLines } from "../server/impl.mjs";

for (const file of ["SKILL.md", "property-checks.md"]) {
  test(`${file} does not prescribe a model edit for every blocked recording`, () => {
    const url = new URL(`../../skills/spec-guard/${file}`, import.meta.url);
    const lines = visibleLines(fs.readFileSync(url, "utf8").split("\n"));
    const blocked = lines.filter((line) =>
      /^On `blocked`|^- \*\*blocked\*\*:/.test(line)).join("\n");
    assert.ok(blocked, "The guide should describe a blocked recording");
    assert.doesNotMatch(blocked,
      /read the reason, fix the model with the operator|\. Fix the model with the operator and record again\./i);
  });
}
