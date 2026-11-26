import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadRecipe } from "../server/environment.mjs";

test("Compose cannot refer to a declared secret using an equivalent path", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "environment-secret-path-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);

  fs.writeFileSync(path.join(repo, ".gitignore"), "/secrets/\n");
  fs.mkdirSync(path.join(repo, "secrets"));
  fs.writeFileSync(path.join(repo, "secrets", "local.env"), "EXAMPLE=value\n");
  fs.mkdirSync(path.join(repo, ".spec-ralph"));
  const recipeFile = path.join(repo, ".spec-ralph", "environment.json");

  for (const envFile of ["secrets/local.env", "secrets//local.env"]) {
    fs.writeFileSync(recipeFile, JSON.stringify({
      version: 1,
      services: ["app"],
      secret_files: ["secrets/local.env"],
      compose: {
        services: { app: { image: "example:1", env_file: envFile } },
      },
    }));

    assert.match(
      loadRecipe(repo).problems.join("\n"),
      /referred to by the Compose model/,
      envFile,
    );
  }
});
