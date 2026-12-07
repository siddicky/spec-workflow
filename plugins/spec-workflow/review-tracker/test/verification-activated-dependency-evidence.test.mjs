import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, makeRepo, read, write } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

test("P-13.5 activated host Verification records the merge's dependency changes", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".activated-deps-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = makeRepo(root, "repo", {
    recipe: "none", files: { "package.json": "{}\n", "package-lock.json": "{}\n" },
  });
  const base = git(repo, "rev-parse", "HEAD");
  git(repo, "branch", "integration");
  git(repo, "checkout", "-b", "lane");
  write(path.join(repo, "package.json"), '{"name":"fixture"}\n');
  write(path.join(repo, "package-lock.json"), '{"lockfileVersion":3}\n');
  write(path.join(repo, "src/a.ts"), "export {};\n");
  git(repo, "add", "package.json", "package-lock.json", "src/a.ts");
  git(repo, "commit", "-qm", "land producer and dependency changes");

  const worktree = path.join(root, "merge");
  const manifest = path.join(root, "manifest.json");
  const out = path.join(root, "out");
  const cmd = "test -f src/a.ts";
  const claim = commandClaim(cmd);
  write(manifest, {
    wave: 1, changed_from: base, lanes: [{ id: "L-1", branch: "lane" }],
    checks: { activated_verification: [{
      cmd, claim, named_paths: ["src/a.ts"], lanes: ["L-1"], waiting_on: ["T-1"],
    }] },
  });

  const runner = fileURLToPath(new URL("../bin/wave-merge.mjs", import.meta.url));
  const ran = spawnSync(process.execPath, [
    runner, "--repo", repo, "--worktree", worktree, "--branch", "integration",
    "--manifest", manifest, "--out-dir", out, "--path-env", process.env.PATH,
  ], { encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  const row = read(path.join(out, "result.json")).activated_verification.find((item) => item.claim === claim);
  assert.equal(row.exit, 0);
  assert.deepEqual(row.dependency_changes, ["package-lock.json", "package.json"]);
});
