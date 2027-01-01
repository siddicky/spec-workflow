import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { cleanChildEnv, initGitRepo, setupTestEnv, TRACKER_ROOT } from "./helpers/env.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-effect-git-scope-");

test("the requested repository determines the diff", async (t) => {
  const selected = initGitRepo(path.join(env.root, "selected"), { "README.md": "# Selected\n" });
  const other = initGitRepo(path.join(env.root, "other"), { "README.md": "# Other\n" });
  const base = selected.head();
  writeFileSync(path.join(selected.dir, "selected.mjs"), "export const now = Date.now();\n");
  selected.git("add", "-A");
  selected.git("commit", "-qm", "use the clock");
  const args = [
    path.join(TRACKER_ROOT, "bin", "effect-surface.mjs"),
    "--repo", selected.dir, "--base", base, "--head", selected.head(), "--json",
  ];
  const cases = {
    "inherited Git directory": { GIT_DIR: path.join(other.dir, ".git") },
    "external order file": {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "diff.orderFile",
      GIT_CONFIG_VALUE_0: path.join(env.root, "missing-order"),
    },
  };
  for (const [label, extra] of Object.entries(cases)) {
    await t.test(label, () => {
      const result = spawnSync(process.execPath, args, { encoding: "utf8", env: cleanChildEnv(extra) });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout).effects, [
        { kind: "clock", file: "selected.mjs", line: 1, match: "Date.now" },
      ]);
    });
  }
});
