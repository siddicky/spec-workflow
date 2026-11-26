import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadRecipe } from "../server/environment.mjs";

test("a Compose env_file symlink to a declared secret is refused", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "rt-env-symlink-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);

  for (const dir of [".spec-ralph", "secrets", "config"]) {
    fs.mkdirSync(path.join(repo, dir));
  }
  fs.writeFileSync(path.join(repo, ".gitignore"), "/secrets/\n");
  fs.writeFileSync(path.join(repo, "secrets", "local.env"), "EXAMPLE=value\n");
  fs.symlinkSync("../secrets/local.env", path.join(repo, "config", "app.env"));

  const recipeFile = path.join(repo, ".spec-ralph", "environment.json");
  const problemsFor = (envFile) => {
    fs.writeFileSync(recipeFile, JSON.stringify({
      version: 1,
      services: ["app"],
      secret_files: ["secrets/local.env"],
      compose: {
        services: { app: { image: "alpine", env_file: envFile } },
      },
    }));
    return loadRecipe(repo).problems.join("\n");
  };

  assert.match(problemsFor("secrets/local.env"), /referred to by the Compose model/);
  assert.match(problemsFor("config/app.env"), /referred to by the Compose model/);
});
