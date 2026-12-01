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

function setup(t, { nested }) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), "rt-exclude-id-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  const source = makeRepo(root, "source", { recipe: "none" });
  write(path.join(source, RECIPE_DIR, RECIPE_FILE), recipeFor());
  const target = nested ? path.join(source, "nested") : path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");
  const env = childEnv({ REVIEW_TRACKER_STATE_DIR: state });
  const run = () => spawnSync(process.execPath, [cli, target, "--from", source], { encoding: "utf8", env });
  return { source, target, run };
}

test("a nested target with its own .git/info still imports and keeps its own exclude", (t) => {
  const { source, target, run } = setup(t, { nested: true });
  const sourceExclude = path.join(source, ".git", "info", "exclude");
  fs.writeFileSync(sourceExclude, "# source exclude\n");
  const result = run();
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(fs.readFileSync(sourceExclude, "utf8"), "# source exclude\n");
  assert.match(fs.readFileSync(path.join(target, ".git", "info", "exclude"), "utf8"), /\/\.spec-ralph\/\n$/);
});

test("a target exclude hard-linked to the source's exclude is refused", (t) => {
  const { source, target, run } = setup(t, { nested: false });
  const sourceExclude = path.join(source, ".git", "info", "exclude");
  const targetExclude = path.join(target, ".git", "info", "exclude");
  fs.writeFileSync(sourceExclude, "# source exclude\n");
  fs.rmSync(targetExclude, { force: true });
  fs.linkSync(sourceExclude, targetExclude);
  const result = run();
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.equal(fs.readFileSync(sourceExclude, "utf8"), "# source exclude\n");
  assert.equal(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)), false);
});

test("a target whose info directory is the source's, with no exclude file yet, is refused", (t) => {
  const { source, target, run } = setup(t, { nested: false });
  const sourceInfo = path.join(source, ".git", "info");
  fs.rmSync(path.join(sourceInfo, "exclude"), { force: true });
  const targetInfo = path.join(target, ".git", "info");
  fs.rmSync(targetInfo, { recursive: true });
  fs.symlinkSync(sourceInfo, targetInfo);
  const result = run();
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.equal(fs.existsSync(path.join(sourceInfo, "exclude")), false);
  assert.equal(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)), false);
});
