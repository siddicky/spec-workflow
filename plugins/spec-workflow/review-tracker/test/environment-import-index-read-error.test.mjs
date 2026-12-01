import { test } from "node:test";
import assert from "node:assert/strict";
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("a fatal Git index lookup refuses import without writing", (t) => {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(process.cwd(), ".import-index-error-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const recipe = ".spec-ralph/environment.json";
  write(path.join(source, recipe), recipeFor());
  git(root, "clone", "-q", source, target);
  const exclude = path.join(target, ".git", "info", "exclude");
  const before = fs.readFileSync(exclude);

  const spawn = cp.spawnSync;
  t.mock.method(cp, "spawnSync", (command, args, options) => {
    if (command === "git" && args[1] === target && args[2] === "ls-files") {
      return {
        status: 128,
        stdout: Buffer.alloc(0),
        stderr: Buffer.from("fatal: index file corrupt\n"),
      };
    }
    return spawn(command, args, options);
  });

  const sink = { write() {} };
  const code = importEnvironment({
    argv: [target, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  });

  assert.deepEqual(
    { code, installed: fs.existsSync(path.join(target, recipe)), exclude: fs.readFileSync(exclude) },
    { code: 1, installed: false, exclude: before },
  );
});
