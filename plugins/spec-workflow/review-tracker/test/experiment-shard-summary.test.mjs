import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("a successful experiment shard ends with a run-all summary", () => {
  const env = { ...process.env, RT_TD: fileURLToPath(new URL(".", import.meta.url)) };
  delete env.NODE_TEST_CONTEXT;

  const result = spawnSync("zsh", ["-f", "-c", `
    node() {
      if [[ $1 == "$RT_TD/experiment.mjs" ]]; then
        print -r -- "1 passed, 0 failed"
        return 0
      fi
      command node "$@"
    }
    source "$RT_TD/test-experiment.sh"
  `], { encoding: "utf8", env });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const lastLine = result.stdout.split("\n").filter(line => line.trim()).at(-1);
  assert.match(lastLine, /^(?:\\n)?[1-9][0-9]* passed, 0 failed$/);
});
