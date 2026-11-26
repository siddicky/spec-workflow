import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadRecipe } from "../server/environment.mjs";

test("a Dockerfile resolved from its build context cannot be a declared secret", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "environment-secret-dockerfile-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);

  fs.mkdirSync(path.join(repo, "docker"));
  fs.mkdirSync(path.join(repo, ".spec-ralph"));
  fs.writeFileSync(path.join(repo, ".gitignore"), "/docker/Dockerfile.local\n");
  fs.writeFileSync(path.join(repo, "docker", "Dockerfile.local"), "FROM scratch\n");
  fs.writeFileSync(path.join(repo, ".spec-ralph", "environment.json"), JSON.stringify({
    version: 1,
    services: ["app"],
    secret_files: ["docker/Dockerfile.local"],
    compose: {
      services: {
        app: { build: { context: "docker", dockerfile: "Dockerfile.local" } },
      },
    },
  }));

  assert.match(loadRecipe(repo).problems.join("\n"), /referred to by the Compose model/);
});
