import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { childEnv } from "./helpers/node-report.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

const cli = fileURLToPath(new URL("../bin/import-environment.mjs", import.meta.url));

test("a nested target cannot overwrite an exclude shared with the source", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), "rt-nested-exclude-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const state = path.join(root, "state");
  fs.mkdirSync(state);
  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor());
  const target = path.join(source, "nested");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const sourceInfo = path.join(source, ".git", "info");
  const targetInfo = path.join(target, ".git", "info");
  const sharedInfo = path.join(target, "shared-info");
  fs.renameSync(sourceInfo, sharedInfo);
  fs.symlinkSync(sharedInfo, sourceInfo);
  fs.rmSync(targetInfo, { recursive: true });
  fs.symlinkSync(sharedInfo, targetInfo);

  const sourceExclude = path.join(sourceInfo, "exclude");
  const original = "# source exclude\n";
  fs.writeFileSync(sourceExclude, original);
  const env = childEnv({ REVIEW_TRACKER_STATE_DIR: state });
  const targetRecipe = path.join(target, RECIPE_DIR, RECIPE_FILE);
  const ignored = spawnSync(
    "git",
    ["-C", target, "check-ignore", "-q", "--", `${RECIPE_DIR}/${RECIPE_FILE}`],
    { encoding: "utf8", env },
  );
  assert.ifError(ignored.error);
  assert.equal(ignored.status, 1, ignored.stderr);

  const result = spawnSync(process.execPath, [cli, target, "--from", source], {
    encoding: "utf8",
    env,
  });
  assert.ifError(result.error);
  assert.deepEqual(
    {
      exit: result.status,
      sourceExclude: fs.readFileSync(sourceExclude, "utf8"),
      targetRecipeExists: fs.existsSync(targetRecipe),
    },
    { exit: 1, sourceExclude: original, targetRecipeExists: false },
    `${result.stdout}${result.stderr}`,
  );
});
