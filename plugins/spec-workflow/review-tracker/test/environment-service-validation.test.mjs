import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadRecipe } from "../server/environment.mjs";

test("a required service must be explicitly defined in the Compose model", (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "environment-service-test-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", repo]);
  const recipeDir = path.join(repo, ".spec-ralph");
  fs.mkdirSync(recipeDir);
  fs.writeFileSync(path.join(recipeDir, "environment.json"), JSON.stringify({
    version: 1,
    services: ["constructor"],
    compose: { services: { app: { image: "example:1" } } },
  }));

  assert.ok(loadRecipe(repo).problems.some((problem) => problem.includes("constructor")));
});
