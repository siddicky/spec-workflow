import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadRecipe } from "../server/environment.mjs";

test("Compose may reference a different file with the same basename as a secret", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "environment-distinct-secret-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  fs.writeFileSync(path.join(repo, ".gitignore"), "/.env\n");
  fs.writeFileSync(path.join(repo, ".env"), "LOCAL_ONLY=1\n");
  fs.mkdirSync(path.join(repo, "config"));
  fs.writeFileSync(path.join(repo, "config", ".env"), "APP_MODE=test\n");
  fs.mkdirSync(path.join(repo, ".spec-ralph"));
  fs.writeFileSync(path.join(repo, ".spec-ralph", "environment.json"), JSON.stringify({
    version: 1,
    base_branch: "main",
    services: ["app"],
    secret_files: [".env"],
    compose: { services: { app: { image: "example:1", env_file: "config/.env" } } },
  }));

  assert.deepEqual(loadRecipe(repo).problems, []);
});
