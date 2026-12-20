import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

test("AC-9 stage 3 tells the final brief to account for bounded-model evidence", () => {
  const skill = fs.readFileSync(
    "plugins/spec-workflow/skills/spec-flow/SKILL.md",
    "utf8",
  ).replace(/<!--[\s\S]*?-->/g, "");

  const stage3 = skill
    .split(/\r?\n[ \t]*\r?\n/)
    .find((paragraph) => paragraph.startsWith("**Contract obligations (stage 3 only).**"));
  assert.ok(stage3, "expected the stage-3 contract paragraph");

  const brief = stage3.match(/final brief[\s\S]*?Evidence by class[\s\S]*/i)?.[0];
  assert.ok(brief, "expected the final brief's evidence-class instructions");
  assert.match(
    brief,
    /bounded[- ]model|lists? (?:all|every|(?:the )?six)\b/i,
    "the brief must account for the bounded-model bucket, including when it is empty",
  );
});
