import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

test("a repeated remote change holds after its commit becomes local", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-remote-repeat-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  Object.assign(process.env, {
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
    REVIEW_TRACKER_JEV_FAKE: "1",
  });
  const server = await import("../server/review-tracker.mjs");
  const { tools } = server;
  // Builds here run under old rules: the setter is called when the server exports one.
  for (const [name, fn] of Object.entries(server)) if (typeof fn === "function" && /(old|legacy).*rules/i.test(name)) fn(true);
  const call = (name, args) => tools[name].run(args);
  const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  const commit = (dir, message) => git(dir, "-c", "user.name=Fixture",
    "-c", "user.email=fixture@localhost", "-c", "commit.gpgsign=false",
    "commit", "-qm", message);

  const repo = path.join(root, "repo");
  const remote = path.join(root, "remote");
  const clone = path.join(root, "clone");
  git(root, "init", "-q", "-b", "main", repo);
  fs.writeFileSync(path.join(repo, "README.md"), "base\n");
  git(repo, "add", ".");
  commit(repo, "base");
  git(root, "init", "--bare", "-q", remote);
  git(remote, "fetch", repo, "main:main");
  git(remote, "symbolic-ref", "HEAD", "refs/heads/main");
  git(repo, "remote", "add", "origin", remote);

  const plan = path.join(root, "repeat.plan.md");
  fs.writeFileSync(plan, `# fixture
> Status: APPROVED by user

## Steps

1. **Preserve existing readme.** Files: \`README.md\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |

## Verification

- \`test -f README.md\`
`);
  const build = await call("create_impl_run", {
    plan_path: plan, repo, path_env: process.env.PATH,
    qa_mcp_servers: { playwright: null },
  });
  const run = { run_id: build.run_id };
  await call("resolve_task", {
    ...run, task_id: "T-1", resolution: "on_base", reason: "existing behavior",
  });
  await call("route_wave", { ...run, candidates: [] });

  const observe = async (first = false) => {
    const assignment = await call(first ? "assign_wave_merge" : "retry_wave_verification", run);
    const result = spawnSync("/bin/sh", ["-c", assignment.command], {
      encoding: "utf8", timeout: 60000,
    });
    assert.equal(result.status, 0, result.stderr);
    return call("record_wave_merge", run);
  };

  git(root, "clone", "-q", remote, clone);
  fs.writeFileSync(path.join(clone, "feature.txt"), "feature\n");
  git(clone, "add", ".");
  commit(clone, "feature");
  const sha = git(clone, "rev-parse", "HEAD");
  const ref = "refs/heads/feature";
  const publish = () => git(remote, "fetch", "-q", clone, `HEAD:${ref}`);
  publish();
  assert.notEqual(spawnSync("git", ["-C", repo, "cat-file", "-e", sha]).status, 0);
  assert.deepEqual((await observe(true)).remote_holds, []);

  git(repo, "fetch", "-q", "origin", ref);
  assert.equal(git(repo, "rev-parse", "FETCH_HEAD"), sha);
  git(remote, "update-ref", "-d", ref);
  assert.deepEqual((await observe()).remote_holds, []);

  publish();
  const result = await observe();
  assert.deepEqual(result.remote_holds.map((hold) => hold.classification), [
    "possible_publication",
  ]);
});
