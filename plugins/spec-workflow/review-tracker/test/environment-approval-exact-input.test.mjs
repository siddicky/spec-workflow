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

test("approval requires the exact hash prefix", async (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "environment-exact-input-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  fs.writeFileSync(path.join(repo, ".gitignore"), "/.spec-ralph/\n");
  const recipeDir = path.join(repo, ".spec-ralph");
  fs.mkdirSync(recipeDir);
  const bytes = JSON.stringify({
    version: 1,
    services: ["app"],
    compose: { services: { app: { image: "example:1" } } },
  });
  fs.writeFileSync(path.join(recipeDir, "environment.json"), bytes);

  const prefix = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const sink = { write: () => true };
  const stateDir = path.join(repo, "state");
  const result = approveEnvironment({
    argv: [repo],
    stdin,
    stdout: sink,
    stderr: sink,
    env: { REVIEW_TRACKER_STATE_DIR: stateDir },
  });

  stdin.end(` ${prefix} \n`);
  const code = await result;
  assert.deepEqual(
    { accepted: code === 0, approved: approvedRecipe(stateDir, repo).approved },
    { accepted: false, approved: false },
  );
});
