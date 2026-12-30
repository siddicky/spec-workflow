import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { TRACKER_ROOT } from "./helpers/env.mjs";
import { git, makeRepo, read, tmpRoot, write } from "./helpers/realign.mjs";
import { reportLines } from "../server/test-lifecycle.mjs";

function fixture(t) {
  const root = tmpRoot("rt-lifecycle-host-environment-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = makeRepo(root, "repo", {
    recipe: "none",
    files: { "package.json": '{"name":"original"}\n' },
  });
  const base = git(repo, "rev-parse", "HEAD");
  write(path.join(repo, "new.txt"), "new\n");
  git(repo, "add", "new.txt");
  git(repo, "commit", "-qm", "add changed path");
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "branch", "integration");

  function merge(wave, changedFrom, commands) {
    const manifest = path.join(root, `wave-${wave}.json`);
    const out = path.join(root, `wave-${wave}`);
    write(manifest, {
      wave,
      lanes: [],
      test_lifecycle: true,
      changed_from: changedFrom,
      checks: {
        verification: commands.map((cmd) => ({
          cmd,
          check_kind: "static_assertion",
        })),
      },
    });
    execFileSync(process.execPath, [
      path.join(TRACKER_ROOT, "bin", "wave-merge.mjs"),
      "--repo", repo,
      "--worktree", path.join(root, "integration"),
      "--branch", "integration",
      "--manifest", manifest,
      "--out-dir", out,
      "--path-env", process.env.PATH,
      "--check-concurrency", "1",
    ], { timeout: 60_000 });
    return read(path.join(out, "result.json"));
  }

  return { base, head, merge };
}

test("checks that receive different changed-file lists are fresh executions", (t) => {
  const { base, head, merge } = fixture(t);
  const cmd = 'cat "$SPEC_RALPH_CHANGED_FILES"';
  const first = merge(1, base, [cmd]);
  const second = merge(2, head, [cmd]);
  const [before, after] = [first.verification[0], second.verification[0]];
  assert.deepEqual([before.exit, after.exit], [0, 0]);
  assert.deepEqual(before.files, after.files);
  assert.equal(fs.readFileSync(before.log, "utf8"), "new.txt\n");
  assert.equal(fs.readFileSync(after.log, "utf8"), "");

  const row = reportLines({
    test_lifecycle: true,
    waves: [{ n: 1, merge: first }, { n: 2, merge: second }],
  }).find((line) => line.startsWith("| merge |"));
  assert.match(row, /^\| merge \| 2 \| .* \| 0 \| 0 s \|$/);
});

test("a later check records the dependency state it starts with", (t) => {
  const { head, merge } = fixture(t);
  const { verification } = merge(1, head, [
    "cat package.json",
    `printf '%s\\n' '{"name":"changed"}' > package.json`,
    "cat ./package.json",
  ]);
  const [before, rewrite, after] = verification;
  assert.deepEqual(verification.map(({ exit }) => exit), [0, 0, 0]);
  assert.equal(fs.readFileSync(before.log, "utf8"), '{"name":"original"}\n');
  assert.equal(fs.readFileSync(after.log, "utf8"), '{"name":"changed"}\n');

  const fingerprint = (row) => row.environment_fingerprint ?? row.environment?.fingerprint;
  assert.equal(typeof fingerprint(before), "string");
  assert.equal(typeof fingerprint(after), "string");
  assert.equal(fingerprint(rewrite), fingerprint(before));
  assert.notEqual(fingerprint(after), fingerprint(before));
});
