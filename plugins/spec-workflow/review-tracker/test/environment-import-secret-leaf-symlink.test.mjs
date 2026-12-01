import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor, write } from "./helpers/realign.mjs";

test("an import reports a secret that is a symlink to the source's secret as missing", (t) => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(process.cwd(), ".import-secret-leaf-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  write(path.join(source, ".spec-ralph", "environment.json"), recipeFor({ secret_files: ["credential"] }));
  write(path.join(source, "credential"), "fixture\n");
  fs.symlinkSync(path.join(source, "credential"), path.join(target, "credential"));

  let out = "";
  let err = "";
  const code = importEnvironment({
    argv: [target, "--from", source],
    stdout: { write(chunk) { out += chunk; } },
    stderr: { write(chunk) { err += chunk; } },
    env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  });
  assert.equal(code, 0, err);
  assert.match(out, /missing secret file: credential\b/);
});
