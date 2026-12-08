import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../../../", import.meta.url));
const modelPath = ".claude/specs/guard-integrity.guards/KI-69/Publication.tla";
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

test("KI-69 binds the full integration tree outside the plan exclusions", () => {
  const model = readFileSync(new URL(`../../../../${modelPath}`, import.meta.url), "utf8");
  const bound = /^\\\* bound: ([0-9a-f]{40})$/m.exec(model)?.[1];
  assert.ok(bound, "Publication.tla must name its bound commit");

  // Compare the tree that published this model. Later changes belong to later builds.
  const published = git("log", "-1", "--format=%H", "--", modelPath).trim();
  assert.match(published, /^[0-9a-f]{40}$/);
  assert.equal(git("show", `${published}:${modelPath}`), model);
  git("merge-base", "--is-ancestor", bound, published);
  const changed = git(
    "diff", "--name-only", bound, published, "--", ".",
    ":(exclude).claude/specs/guard-integrity.guards",
    ":(exclude).claude/specs/guard-integrity.known-issues.md",
    ":(exclude).claude/specs/guard-lifecycle-2.known-issues.md",
    ":(exclude).claude/specs/guard-lifecycle-2.plan.md",
    ":(exclude)plugins/spec-workflow/review-tracker/test/guard-first-target.test.mjs",
    ":(exclude)plugins/spec-workflow/review-tracker/test/guard-first-target-*.test.mjs",
  ).trim();

  assert.equal(changed, "", `Paths outside the model's bound tree:\n${changed}`);
});
