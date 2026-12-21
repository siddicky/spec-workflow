import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { referenceDigests } from "../bin/wave-merge.mjs";

test("the shared oracle is judged against its own exit-time reference", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oracle-shared-end-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, "repo");
  const worktree = path.join(root, "worktree");
  const out = path.join(root, "out");
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync("git", [
    "-c", "user.name=Test", "-c", "user.email=test@example.test",
    "-c", "commit.gpgsign=false", ...args,
  ], { cwd: repo, encoding: "utf8" }).trim();
  const write = (file, content) => fs.writeFileSync(path.join(repo, file), content);

  git("init", "-q", "-b", "integ");
  write("reference.txt", "1\n");
  write("harness.mjs", [
    'import fs from "node:fs";',
    'fs.writeFileSync("reference.txt", "2\\n");',
    'const expected = Number(fs.readFileSync("reference.txt", "utf8"));',
    'for (let i = 0; i < 200; i++) {',
    '  if (i * 2 !== i * expected) throw new Error("result differs from reference");',
    '}',
    'console.log("REFERENCE AC-4: cases=200 seed=42 corpus=0\\nREFERENCE AC-4: holds");',
  ].join("\n"));
  git("add", ".");
  git("commit", "-qm", "freeze reference");
  const ac = "AC-4";
  const files = ["reference.txt", "harness.mjs"];
  const freeze = referenceDigests(repo, git("rev-parse", "HEAD"), [{ ac, files }])[ac];
  git("checkout", "-qb", "lane1");
  write("lane.txt", "landed\n");
  git("add", "lane.txt");
  git("commit", "-qm", "land lane");
  git("checkout", "-q", "--detach", "integ");

  const cmd = "node harness.mjs";
  const manifest = path.join(root, "manifest.json");
  fs.writeFileSync(manifest, JSON.stringify({
    wave: 1,
    lanes: [{ id: "L-1", task_id: "T-1", branch: "lane1" }],
    checks: {
      verification: [{ cmd }, { cmd: "git checkout -- reference.txt" }],
      local: [{
        task_id: "T-1", cmd, oracle: {
          ac, files, corpus: "corpus/", min_cases: 200, frozen_files: freeze.files,
        },
      }],
    },
  }));
  const merge = fileURLToPath(new URL("../bin/wave-merge.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [
    merge, "--repo", repo, "--worktree", worktree, "--branch", "integ",
    "--manifest", manifest, "--out-dir", out, "--path-env", process.env.PATH,
    "--check-concurrency", "1",
  ], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(fs.readFileSync(path.join(out, "result.json"), "utf8"));
  assert.equal(result.verification[1].exit, 0);
  assert.equal(result.local_checks[0].log, result.verification[0].log);
  assert.equal(result.local_checks[0].oracle.pass, false);
  assert.equal(result.local_checks[0].acceptance_reason, "reference oracle AC-4: reference files changed during the check");
  assert.equal(result.all_checks_passed, false);
});
