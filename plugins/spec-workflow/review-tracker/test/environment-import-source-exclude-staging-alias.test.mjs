import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { importEnvironment } from "../bin/import-environment.mjs";
import { RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("import refuses before publishing a file the source reads as its exclude", (t) => {
  const repo = fileURLToPath(new URL("../../../../", import.meta.url));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(repo, ".import-staging-alias-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor());
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const sourceExclude = path.join(source, ".git", "info", "exclude");
  const targetExclude = path.join(target, ".git", "info", "exclude");
  const originalTargetExclude = fs.readFileSync(targetExclude);
  const suffix = Buffer.from("12a4b6c8", "hex");
  const staging = `${targetExclude}.${process.pid}.${suffix.toString("hex")}.tmp`;
  fs.unlinkSync(sourceExclude);
  fs.symlinkSync(staging, sourceExclude);
  assert.equal(fs.existsSync(sourceExclude), false);

  // Fix the random suffix so the pre-existing symlink names the staging file.
  t.mock.method(crypto, "randomBytes", () => Buffer.from(suffix));
  let stderr = "";
  const status = importEnvironment({
    argv: [target, "--from", source],
    stdout: { write() {} },
    stderr: { write(chunk) { stderr += chunk; } },
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  });

  assert.equal(status, 1, stderr);
  assert.ok(stderr.includes(staging), stderr);
  assert.ok(stderr.includes(sourceExclude), stderr);
  assert.equal(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)), false);
  assert.deepEqual(fs.readFileSync(targetExclude), originalTargetExclude);
  assert.equal(fs.readlinkSync(sourceExclude), staging);
  assert.equal(fs.existsSync(sourceExclude), false);
});
