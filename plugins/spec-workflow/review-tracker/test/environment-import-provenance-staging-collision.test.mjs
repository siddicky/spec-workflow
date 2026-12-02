import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importEnvironment } from "../bin/import-environment.mjs";
import { importFile, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";
import { makeRepo } from "./helpers/realign.mjs";

test("a staging collision preserves the other writer's file", (t) => {
  const root = fs.mkdtempSync(path.resolve(".provenance-collision-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "state");
  const imports = path.join(state, "imports");
  fs.mkdirSync(imports, { recursive: true });
  const source = makeRepo(root, "source", { recipe: "unapproved" });
  const target = path.join(root, "target");
  execFileSync("git", ["clone", "-q", source, target]);

  const originalWrite = fs.writeFileSync;
  const otherBytes = "another writer's staged record\n";
  let staging;
  t.mock.method(fs, "writeFileSync", (name, data, options) => {
    if (
      typeof name === "string" &&
      path.dirname(name) === imports &&
      name.endsWith(".tmp") &&
      options?.flag === "wx" &&
      staging === undefined
    ) {
      staging = name;
      originalWrite(name, otherBytes, { flag: "wx" });
    }
    return originalWrite(name, data, options);
  });

  let stderr = "";
  const code = importEnvironment({
    argv: [target, "--from", source],
    stdout: { write: () => true },
    stderr: { write: (chunk) => { stderr += chunk; return true; } },
    env: { ...process.env, REVIEW_TRACKER_STATE_DIR: state },
  });

  assert.ok(staging, stderr);
  assert.equal(code, 1, stderr);
  assert.match(stderr, /EEXIST/);
  assert.equal(fs.existsSync(path.join(target, RECIPE_DIR, RECIPE_FILE)), false);
  assert.equal(fs.existsSync(importFile(state, target)), false);
  assert.deepEqual(fs.readdirSync(imports), [path.basename(staging)]);
  assert.equal(fs.readFileSync(staging, "utf8"), otherBytes);
});
