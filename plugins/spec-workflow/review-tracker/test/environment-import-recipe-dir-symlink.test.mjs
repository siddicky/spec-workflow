import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("an import refuses a target whose .spec-ralph is a symlink without looking at the recipe path through it", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".import-recipe-dir-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");
  write(path.join(source, ".spec-ralph", "environment.json"), recipeFor({}));
  fs.symlinkSync(path.join(source, ".spec-ralph"), path.join(target, ".spec-ralph"), "dir");

  const probed = [];
  const lstat = fs.lstatSync;
  fs.lstatSync = (p, ...rest) => {
    probed.push(String(p));
    return lstat.call(fs, p, ...rest);
  };
  let err = "";
  let code;
  try {
    code = importEnvironment({
      argv: [target, "--from", source],
      stdout: { write() {} },
      stderr: { write(chunk) { err += chunk; } },
      env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
    });
  } finally {
    fs.lstatSync = lstat;
  }
  assert.equal(code, 1);
  assert.match(err, /is not a real directory/);
  assert.equal(probed.includes(path.join(target, ".spec-ralph", "environment.json")), false);
});
