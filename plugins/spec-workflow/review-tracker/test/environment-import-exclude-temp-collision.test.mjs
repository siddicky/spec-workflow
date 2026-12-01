import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("an exclude staging collision preserves the other writer's file", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".exclude-collision-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const relativeRecipe = path.join(".spec-ralph", "environment.json");
  write(path.join(source, relativeRecipe), recipeFor());
  git(root, "clone", "-q", source, target);

  const exclude = path.join(target, ".git", "info", "exclude");
  write(exclude, "/local-only/\n");
  const before = fs.readFileSync(exclude);
  const otherBytes = Buffer.from("another writer's data\n");
  const writeFileSync = fs.writeFileSync;
  let collision;
  t.mock.method(fs, "writeFileSync", (file, data, options) => {
    if (typeof file === "string" && path.dirname(file) === path.dirname(exclude) &&
        file !== exclude && options?.flag === "wx" && collision === undefined) {
      collision = file;
      writeFileSync(file, otherBytes, { flag: "wx" });
    }
    return writeFileSync(file, data, options);
  });

  const sink = { write() {} };
  const code = importEnvironment({
    argv: [target, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  });
  t.mock.restoreAll();

  assert.ok(collision, "the exclude staging write encountered the collision");
  assert.equal(code, 1);
  assert.equal(fs.existsSync(path.join(target, relativeRecipe)), false);
  assert.deepEqual(fs.readFileSync(exclude), before);
  assert.equal(fs.existsSync(collision), true, "the other writer's file must survive");
  assert.deepEqual(fs.readFileSync(collision), otherBytes);
});
