import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { childEnv } from "./helpers/node-report.mjs";
import { git, makeRepo, recipeFor, tmpRoot, write } from "./helpers/realign.mjs";

const cli = fileURLToPath(new URL("../bin/import-environment.mjs", import.meta.url));

test("import refuses a symlinked exclude even when the recipe is already ignored", (t) => {
  const root = tmpRoot("rt-ignored-symlink-exclude-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const secret = path.join(source, ".env.local");
  write(secret, "SECRET=1\n");
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor({
    secret_files: [".env.local"],
  }));
  write(path.join(target, ".gitignore"), `/${RECIPE_DIR}/${RECIPE_FILE}\n`);
  const exclude = path.join(target, ".git", "info", "exclude");
  fs.rmSync(exclude, { force: true });
  fs.symlinkSync(secret, exclude);

  const result = spawnSync(process.execPath, [cli, target, "--from", source], {
    encoding: "utf8",
    env: childEnv({ REVIEW_TRACKER_STATE_DIR: state }),
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.equal(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)), false);
});
