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

test("import accepts a target exclude distinct from the file a declared secret reaches", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".exclude-identity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const state = path.join(root, "state");
  fs.mkdirSync(state);
  git(root, "clone", "-q", source, target);
  git(target, "checkout", "-q", "-b", "feature");

  const exclude = path.join(target, ".git", "info", "exclude");
  const secret = `${exclude}\\`;
  fs.writeFileSync(exclude, "# target exclude\n");
  fs.writeFileSync(secret, "SECRET=1\n");
  fs.symlinkSync(secret, path.join(source, "secret-link"));
  write(
    path.join(source, RECIPE_DIR, RECIPE_FILE),
    JSON.stringify(recipeFor({ secret_files: ["secret-link"] })),
  );
  assert.notEqual(fs.statSync(exclude).ino, fs.statSync(secret).ino);

  const result = spawnSync(process.execPath, [cli, target, "--from", source], {
    encoding: "utf8",
    env: childEnv({ REVIEW_TRACKER_STATE_DIR: state }),
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.ok(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)));
  assert.equal(fs.readFileSync(secret, "utf8"), "SECRET=1\n");
});
