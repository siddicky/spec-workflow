import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the build skill does not require receipts for unprovable claims", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-ralph/SKILL.md", import.meta.url),
    "utf8",
  );
  const section = skill.split("## Local deployment evidence\n")[1]?.split("\n## ")[0];
  assert.ok(section, "the local deployment guidance exists");
  const universalReceiptRule =
    /`complete`\s+needs a receipt[^.\n]*\bfor every acceptance criterion, pin and approved Verification command(?=\s*\()/i;
  assert.doesNotMatch(
    section,
    universalReceiptRule,
    "completion receipts apply to checked claims, with an exception for operator-given unprovable reasons",
  );
});
