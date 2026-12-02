import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

// Rule: a target-side path whose resolved parent directory is in the source is refused by the directory; its final
// component (here a declared secret) gets no lstat, stat, realpath, open or read.
test("import refuses a target exclude whose directory is in the source before touching the file", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".exclude-parent-decides-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");
  const secret = path.join(source, "private", "exclude");
  write(secret, "SECRET=1\n");
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor({ secret_files: ["private/exclude"] }));
  fs.rmSync(path.join(target, ".git", "info"), { recursive: true });
  // reached through a symlink-then-.. spelling: the lexical path is not the resolved one
  fs.symlinkSync(path.join(source, "private"), path.join(target, "hop"));
  fs.symlinkSync(path.join(target, "hop"), path.join(target, ".git", "info"));

  const touched = [];
  const spy = (obj, name) => {
    const orig = obj[name];
    return t.mock.method(obj, name, function (file, ...args) {
      if (typeof file === "string" && path.basename(file) === "exclude" && file.includes("private")) touched.push(`${name} ${file}`);
      return orig.call(this, file, ...args);
    });
  };
  const spies = [spy(fs, "lstatSync"), spy(fs, "statSync"), spy(fs, "readFileSync"), spy(fs, "openSync"), spy(fs, "readlinkSync"), spy(fs.realpathSync, "native")];
  let output = "";
  const sink = { write: (c) => { output += c; } };
  let code;
  try {
    code = importEnvironment({ argv: [target, "--from", source], stdout: sink, stderr: sink, env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state } });
  } finally {
    for (const s of spies) s.mock.restore();
  }
  assert.equal(code, 1, output);
  assert.match(output, /the git exclude file of the target .* lies inside the source checkout/);
  assert.deepEqual(touched, []);
});
