import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("import refuses when the source exclude reaches the target info directory through a second link, below it", (t) => {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(process.cwd(), ".import-exclude-parent-chain-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const recipe = ".spec-ralph/environment.json";
  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, recipe), recipeFor());
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const sourceExclude = path.join(source, ".git", "info", "exclude");
  const targetInfo = path.join(target, ".git", "info");
  fs.rmSync(targetInfo, { recursive: true });
  fs.unlinkSync(sourceExclude);
  const hop = path.join(root, "hop");
  fs.symlinkSync(path.join(targetInfo, "exclude"), hop);
  fs.symlinkSync(hop, sourceExclude);

  const env = childEnv({ REVIEW_TRACKER_STATE_DIR: path.join(root, "state") });
  const ignored = spawnSync("git", ["-C", target, "check-ignore", "-q", "--", recipe], { env });
  assert.ifError(ignored.error);
  assert.equal(ignored.status, 1, String(ignored.stderr));
  assert.equal(fs.existsSync(sourceExclude), false);

  const cli = fileURLToPath(new URL("../bin/import-environment.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [cli, target, "--from", source], { env, encoding: "utf8" });
  assert.ifError(run.error);
  assert.deepEqual({
    status: run.status,
    sourceExcludeResolves: fs.existsSync(sourceExclude),
    targetInfoExists: fs.existsSync(targetInfo),
    targetRecipeExists: fs.existsSync(path.join(target, recipe)),
  }, {
    status: 1,
    sourceExcludeResolves: false,
    targetInfoExists: false,
    targetRecipeExists: false,
  }, run.stdout + run.stderr);
  assert.equal(fs.readlinkSync(sourceExclude), hop);
  assert.ok(run.stderr.includes(targetInfo), run.stderr);
});
