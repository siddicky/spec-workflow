import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("the imported recipe keeps the target branch name verbatim", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".import-branch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const recipePath = ".spec-ralph/environment.json";
  write(path.join(source, recipePath), recipeFor());
  git(root, "clone", "-q", source, target);
  const branch = "feature\u00a0";
  git(target, "checkout", "-q", "-b", branch);
  const sink = { write() {} };

  assert.equal(importEnvironment({
    argv: [target, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  }), 0);
  const imported = JSON.parse(fs.readFileSync(path.join(target, recipePath), "utf8"));
  assert.equal(imported.base_branch, branch);
});
