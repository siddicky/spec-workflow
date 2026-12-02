import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { recordApproval } from "../server/environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("an approval record under the native XDG state path blocks import", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".xdg-approval-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const recipe = ".spec-ralph/environment.json";
  write(path.join(source, recipe), recipeFor());
  git(root, "clone", "-q", source, target);
  write(path.join(target, recipe), recipeFor());

  const intended = path.join(root, "intended");
  const decoy = path.join(root, "decoy");
  fs.mkdirSync(path.join(intended, "child"), { recursive: true });
  fs.mkdirSync(decoy);
  fs.symlinkSync(path.join(intended, "child"), path.join(decoy, "jump"), "dir");
  const xdg = `${decoy}/jump/..`;
  assert.equal(fs.realpathSync.native(xdg), intended);
  recordApproval(path.join(intended, "review-tracker"), target);
  fs.unlinkSync(path.join(target, recipe));

  const sink = { write() {} };
  const code = importEnvironment({
    argv: [target, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { XDG_STATE_HOME: xdg },
  });

  assert.deepEqual({ code, recipeExists: fs.existsSync(path.join(target, recipe)) },
    { code: 1, recipeExists: false });
});
