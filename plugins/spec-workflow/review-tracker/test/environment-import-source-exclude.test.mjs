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

test("import refuses an exclude shared with the source through its ..cache directory", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), "rt-exclude-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor());
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const sharedInfo = path.join(source, "..cache");
  const sourceInfo = path.join(source, ".git", "info");
  fs.renameSync(sourceInfo, sharedInfo);
  fs.symlinkSync(sharedInfo, sourceInfo);
  const targetInfo = path.join(target, ".git", "info");
  fs.rmSync(targetInfo, { recursive: true });
  fs.symlinkSync(sharedInfo, targetInfo);

  const sourceExclude = path.join(sourceInfo, "exclude");
  const original = "# source exclude\n";
  fs.writeFileSync(sourceExclude, original);
  const env = childEnv({ REVIEW_TRACKER_STATE_DIR: state });
  const ignored = spawnSync(
    "git",
    ["-C", target, "check-ignore", "-q", "--", `${RECIPE_DIR}/${RECIPE_FILE}`],
    { encoding: "utf8", env },
  );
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
      targetRecipeExists: fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)),
    },
    { exit: 1, sourceExclude: original, targetRecipeExists: false },
    `${result.stdout}${result.stderr}`,
  );
});
