import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { importEnvironment } from "../bin/import-environment.mjs";
import { git, makeRepo, recipeFor } from "./helpers/realign.mjs";

test("malformed UTF-8 is refused before creating the target recipe", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".import-utf8-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = makeRepo(root, "source", { recipe: "none" });
  const target = path.join(root, "target");
  const recipePath = ".spec-ralph/environment.json";
  fs.mkdirSync(path.join(source, ".spec-ralph"));
  const json = JSON.stringify(recipeFor({ setup_cmds: ["echo MARKER"] }));
  const bytes = Buffer.from(json.replace("MARKER", "\xff"), "latin1");
  fs.writeFileSync(path.join(source, recipePath), bytes);
  git(root, "clone", "-q", source, target);
  const sink = { write() {} };

  assert.equal(importEnvironment({
    argv: [target, "--from", source],
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: path.join(root, "state") },
  }), 1);
  assert.equal(fs.existsSync(path.join(target, recipePath)), false);
});
