import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the build skill requires proof for a plan step without an acceptance criterion", () => {
  const skill = readFileSync(
    new URL("../../skills/spec-ralph/SKILL.md", import.meta.url),
    "utf8",
  );
  const guidance = skill.split("## Local deployment evidence\n")[1]?.split("\n## ")[0];
  assert.ok(guidance, "the build proof guidance exists");
  assert.match(
    guidance,
    /(?:plan\s+)?steps?\b[^.!?\n]{0,100}\b(?:without|with no|has no|have no|lacks?)\s+(?:an?\s+)?(?:mapped\s+)?(?:acceptance\s+)?(?:criterion|criteria|ACs?)\b/i,
    "the operator should know that a plan step without an AC still needs a proof option",
  );
});
