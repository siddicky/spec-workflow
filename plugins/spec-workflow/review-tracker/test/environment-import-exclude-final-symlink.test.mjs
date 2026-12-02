import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("import refuses a symlinked target exclude without statting its source-secret referent", (t) => {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(process.cwd(), ".exclude-final-symlink-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const secret = path.join(source, "private.env");
  write(secret, "SECRET=1\n");
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor({
    secret_files: ["private.env"],
  }));

  const exclude = path.join(target, ".git", "info", "exclude");
  fs.unlinkSync(exclude);
  fs.symlinkSync(secret, exclude);

  const secretStats = [];
  const originalStat = fs.statSync;
  const spy = t.mock.method(fs, "statSync", function (file, ...args) {
    if (file === secret) secretStats.push(file);
    return originalStat.call(this, file, ...args);
  });
  let output = "";
  const sink = { write: (chunk) => { output += chunk; } };
  let code;
  try {
    code = importEnvironment({
      argv: [target, "--from", source],
      stdout: sink,
      stderr: sink,
      env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state },
    });
  } finally {
    spy.mock.restore();
  }

  assert.equal(code, 1, output);
  assert.equal(fs.readlinkSync(exclude), secret);
  assert.equal(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)), false);
  assert.deepEqual(secretStats, [], "the importer statted the source secret");
});
