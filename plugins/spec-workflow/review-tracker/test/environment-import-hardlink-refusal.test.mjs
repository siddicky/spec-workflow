import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("a source recipe with two hard links is refused before it is read", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".import-hardlink-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const relativeRecipe = path.join(".spec-ralph", "environment.json");
  const sourceRecipe = path.join(source, relativeRecipe);
  const alias = path.join(source, "local-recipe.json");
  write(alias, recipeFor());
  fs.mkdirSync(path.dirname(sourceRecipe));
  fs.linkSync(alias, sourceRecipe);
  assert.equal(fs.lstatSync(sourceRecipe).nlink, 2);

  const readFileSync = fs.readFileSync;
  let sourceReads = 0;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === sourceRecipe) sourceReads++;
    return readFileSync(file, ...args);
  });

  const sink = { write() {} };
  const code = importEnvironment({
    argv: [target, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  });

  assert.deepEqual(
    { code, sourceReads, targetExists: fs.existsSync(path.join(target, relativeRecipe)) },
    { code: 1, sourceReads: 0, targetExists: false },
  );
});
