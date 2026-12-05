import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

test("KI-69 binds the full integration tree outside the plan exclusions", () => {
  const model = readFileSync(
    ".claude/specs/guard-integrity.guards/KI-69/Publication.tla",
    "utf8",
  );
  const bound = /^\\\* bound: ([0-9a-f]{40})$/m.exec(model)?.[1];
  assert.ok(bound, "Publication.tla must name its bound commit");

  const changed = execFileSync("git", [
    "diff", "--name-only", bound, "HEAD", "--", ".",
    ":(exclude).claude/specs/guard-integrity.guards",
    ":(exclude).claude/specs/guard-integrity.known-issues.md",
    ":(exclude).claude/specs/guard-lifecycle-2.known-issues.md",
    ":(exclude).claude/specs/guard-lifecycle-2.plan.md",
    ":(exclude)plugins/spec-workflow/review-tracker/test/guard-first-target.test.mjs",
    ":(exclude)plugins/spec-workflow/review-tracker/test/guard-first-target-*.test.mjs",
  ], { encoding: "utf8" }).trim();

  assert.equal(changed, "", `Paths outside the model's bound tree:\n${changed}`);
});
