import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("AC-7 the guard skill documents the product defect disposition", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-guard/SKILL.md", import.meta.url),
    "utf8",
  );
  const visible = skill
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "");
  assert.ok(
    /\bproduct defect\b/i.test(visible),
    "the visible skill text should name the failed guard's product defect disposition",
  );
});
