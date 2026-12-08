import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { git, makeRepo, read, tmpRoot, write } from "./helpers/realign.mjs";

const waveMerge = fileURLToPath(new URL("../bin/wave-merge.mjs", import.meta.url));

test("rerunning an unrecorded first merge keeps the host baseline on the run base", (t) => {
  const root = tmpRoot("rt-baseline-unrecorded-retry-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const diagnostic = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.";
  const repo = makeRepo(root, "repo", {
    recipe: "none",
    files: {
      "scripts/red.sh": `git rev-parse HEAD\nprintf '%s\\n' '${diagnostic}'\nexit 2\n`,
    },
  });
  const base = git(repo, "rev-parse", "HEAD");
  const integration = "fixture-integration";
  const lane = "fixture-lane";
  git(repo, "branch", integration, base);
  git(repo, "switch", "-c", lane);
  write(path.join(repo, "candidate.txt"), "lane change\n");
  git(repo, "add", "candidate.txt");
  git(repo, "commit", "-qm", "lane change");

  const manifest = path.join(root, "merge-manifest.json");
  const outDir = path.join(root, "out");
  write(manifest, {
    wave: 1,
    baseline: true,
    changed_from: base,
    lanes: [{ id: "L-1", task_id: "T-1", branch: lane }],
    checks: { verification: [{ cmd: "bash scripts/red.sh" }] },
  });

  const runMerge = () => {
    execFileSync(process.execPath, [
      waveMerge,
      "--repo", repo,
      "--worktree", path.join(root, "merge-worktree"),
      "--branch", integration,
      "--manifest", manifest,
      "--path-env", process.env.PATH ?? "/usr/bin:/bin",
      "--out-dir", outDir,
    ], { encoding: "utf8", timeout: 30_000 });
    return read(path.join(outDir, "result.json"));
  };
  const baselineOutput = (result) => {
    assert.equal(result.baseline.length, 1);
    return fs.readFileSync(result.baseline[0].log, "utf8");
  };

  const first = runMerge();
  assert.notEqual(first.head_sha, base, "the lane must land before the retry");
  assert.equal(baselineOutput(first), `${base}\n${diagnostic}\n`);

  const retry = runMerge();
  assert.equal(baselineOutput(retry), `${base}\n${diagnostic}\n`);
});
