import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the v1.9 fixture records each wave's changed paths", async (t) => {
  const script = fileURLToPath(new URL("./test-impl-v19.sh", import.meta.url));
  const root = mkdtempSync(join(tmpdir(), "rt-v19-changed-paths-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // Redirect the harness's fixed test directory into this run's scratch directory.
  const env = { ...process.env, FIXTURE_ROOT: root, RT_TD: dirname(script), NODE: process.execPath };
  delete env.REVIEW_TRACKER_NO_STDIO;
  const shell = spawnSync("zsh", ["-fc", `
    cd() {
      if [[ $# == 1 && $1 == /tmp ]]; then
        builtin cd -- "$FIXTURE_ROOT"
      else
        builtin cd "$@"
      fi
    }
    source "$1"
  `, "fixture", script], { env, encoding: "utf8", timeout: 120_000 });
  assert.ifError(shell.error);

  const repo = join(root, "rt-impl19", "repo");
  const state = JSON.parse(readFileSync(join(repo, ".spec-ralph", "tracker.json"), "utf8"));
  assert.deepEqual(state.waves.map((wave) => wave.n), [1, 2, 3], shell.stdout + shell.stderr);

  for (const [index, wave] of state.waves.entries()) {
    await t.test(`wave ${wave.n}`, () => {
      const from = index === 0 ? state.base_sha : state.waves[index - 1].merge.head_sha;
      const diff = execFileSync("git", [
        "-C", repo, "diff", "--name-only", "--no-renames", "-z", from, wave.merge.head_sha,
      ], { encoding: "utf8" });
      assert.deepEqual(wave.merge.changed_paths, diff.split("\0").filter(Boolean).sort());
    });
  }
});
