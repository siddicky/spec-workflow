import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("import succeeds without statting an unrelated source secret", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".secret-stat-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const secret = path.join(source, ".env.local");
  write(secret, "SECRET=1\n");
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor({
    secret_files: [".env.local"],
  }));

  const stat = fs.statSync;
  const secretStats = [];
  const spy = t.mock.method(fs, "statSync", function (file, ...args) {
    if (file === secret) secretStats.push(file);
    return stat.call(this, file, ...args);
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

  assert.equal(code, 0, output);
  assert.deepEqual(secretStats, []);
});
