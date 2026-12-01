import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("a symlink followed by a parent component cannot redirect an import", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".import-parent-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const wrong = path.join(root, "wrong");
  const intended = path.join(root, "intended");
  const recipe = ".spec-ralph/environment.json";
  write(path.join(source, recipe), recipeFor());
  git(root, "clone", "-q", source, wrong);
  git(root, "clone", "-q", source, intended);

  const child = path.join(intended, "child");
  fs.mkdirSync(child);
  fs.symlinkSync(child, path.join(wrong, "jump"), "dir");
  const targetArg = `${wrong}${path.sep}jump${path.sep}..`;
  assert.equal(fs.realpathSync.native(targetArg), fs.realpathSync.native(intended));

  const sink = { write() {} };
  const status = importEnvironment({
    argv: [targetArg, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  });

  assert.equal(fs.existsSync(path.join(wrong, recipe)), false);
  assert.ok(status === 0 || status === 1, `unexpected status ${status}`);
  assert.equal(fs.existsSync(path.join(intended, recipe)), status === 0);
});
