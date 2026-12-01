import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("an exclude read error refuses import and preserves the existing files", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".exclude-read-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const recipe = ".spec-ralph/environment.json";
  write(path.join(source, recipe), recipeFor());
  git(root, "clone", "-q", source, target);
  const exclude = path.join(target, ".git", "info", "exclude");
  const before = Buffer.from("/local-only/\n");
  fs.writeFileSync(exclude, before);
  const read = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === exclude) throw Object.assign(new Error("read failed"), { code: "EIO" });
    return read(file, ...args);
  });

  const sink = { write() {} };
  let code;
  try {
    code = importEnvironment({
      argv: [target, "--from", source],
      stdout: sink,
      stderr: sink,
      env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
    });
  } finally {
    t.mock.restoreAll();
  }

  assert.deepEqual({
    code,
    recipeExists: fs.existsSync(path.join(target, recipe)),
    exclude: fs.readFileSync(exclude),
  }, { code: 1, recipeExists: false, exclude: before });
});
