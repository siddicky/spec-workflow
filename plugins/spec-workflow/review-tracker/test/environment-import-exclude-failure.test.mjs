import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("a failed exclude update leaves no imported recipe", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".import-exclude-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const recipe = ".spec-ralph/environment.json";
  write(path.join(source, recipe), recipeFor());
  git(root, "clone", "-q", source, target);

  const exclude = path.join(target, ".git", "info", "exclude");
  fs.rmSync(exclude, { force: true });
  fs.mkdirSync(exclude, { recursive: true });

  const cli = fileURLToPath(new URL("../bin/import-environment.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [cli, target, "--from", source], {
    encoding: "utf8",
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  });

  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(fs.existsSync(path.join(target, recipe)), false, run.stderr);
});
