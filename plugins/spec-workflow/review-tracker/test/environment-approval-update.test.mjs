import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { approveEnvironment } from "../bin/approve-environment.mjs";
import { approvedRecipe } from "../server/environment.mjs";

test("a response to the displayed hash cannot approve revised recipe bytes", async (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "environment-approval-test-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  fs.writeFileSync(path.join(repo, ".gitignore"), "/.spec-ralph/\n");
  const recipeDir = path.join(repo, ".spec-ralph");
  const stateDir = path.join(repo, "state");
  const file = path.join(recipeDir, "environment.json");
  fs.mkdirSync(recipeDir);

  const original = JSON.stringify({
    version: 1,
    services: ["app"],
    compose: { services: { app: { image: "example:1" } } },
  });
  fs.writeFileSync(file, original);
  const prefix = createHash("sha256").update(original).digest("hex").slice(0, 8);

  const stdin = new PassThrough();
  stdin.isTTY = true;
  const sink = { write: () => true };
  const result = approveEnvironment({
    argv: [repo],
    stdin,
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: stateDir },
  });

  fs.writeFileSync(file, original.replace("example:1", "example:2"));
  stdin.end(`${prefix}\n`);
  await result;

  assert.equal(approvedRecipe(stateDir, repo).approved, false);
});
