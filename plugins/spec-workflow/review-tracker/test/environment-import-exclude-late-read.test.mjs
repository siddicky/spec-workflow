import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("an exclude read error cannot refuse after publishing the recipe", (t) => {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(process.cwd(), ".import-late-read-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const recipe = ".spec-ralph/environment.json";
  write(path.join(source, recipe), recipeFor());
  git(root, "clone", "-q", source, target);

  const final = path.join(target, recipe);
  const exclude = path.join(target, ".git", "info", "exclude");
  const before = Buffer.from("/local-only/\n");
  fs.writeFileSync(exclude, before);

  let reads = 0;
  let published = false;
  const read = fs.readFileSync;
  const link = fs.linkSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (file === exclude && ++reads > 1) {
      throw Object.assign(new Error("exclude read failed"), { code: "EIO" });
    }
    return read(file, ...args);
  });
  t.mock.method(fs, "linkSync", (from, to) => {
    link(from, to);
    if (to === final) published = true;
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

  if (code === 0) {
    assert.equal(fs.existsSync(final), true);
    assert.match(fs.readFileSync(exclude, "utf8"), /^\/\.spec-ralph\/$/m);
  } else {
    assert.equal(code, 1);
    assert.equal(fs.existsSync(final), false);
    assert.deepEqual(fs.readFileSync(exclude), before);
    assert.equal(published, false, "the refused import exposed the recipe");
  }
});
