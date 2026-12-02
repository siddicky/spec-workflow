import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("import refuses a target exclude in the source without resolving the secret file", (t) => {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(process.cwd(), ".exclude-secret-resolution-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const secret = path.join(source, "private", "exclude");
  write(secret, "SECRET=1\n");
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor({
    secret_files: ["private/exclude"],
  }));
  const info = path.join(target, ".git", "info");
  fs.rmSync(info, { recursive: true });
  fs.symlinkSync(path.dirname(secret), info);

  const native = fs.realpathSync.native;
  const resolutions = [];
  const spy = t.mock.method(fs.realpathSync, "native", function (file, ...args) {
    const resolved = native.call(this, file, ...args);
    if (resolved === secret) resolutions.push(file);
    return resolved;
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
  assert.match(output, /the git exclude file of the target .* lies inside the source/);
  assert.deepEqual(resolutions, [], "the importer resolved the declared source secret");
});
