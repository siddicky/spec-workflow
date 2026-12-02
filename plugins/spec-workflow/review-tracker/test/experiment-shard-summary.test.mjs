import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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

// Failure paths. Each case runs the real test-experiment.sh against a temporary test directory (RT_TD) that holds a stub
// experiment.mjs and, optionally, study-*.test.mjs files, so the real experiment.mjs never runs.
const script = fileURLToPath(new URL("./test-experiment.sh", import.meta.url));

function runShard(t, { experiment, studies = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "experiment-shard-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "experiment.mjs"), experiment);
  for (const [name, text] of Object.entries(studies)) fs.writeFileSync(path.join(dir, name), text);
  const env = { ...process.env, RT_TD: dir };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync("zsh", ["-f", script], { encoding: "utf8", env });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  const lastLine = result.stdout.split("\n").filter((line) => line.trim()).at(-1);
  return { status: result.status, lastLine, out: result.stdout + result.stderr };
}

const stub = (summary, code = 0) => `console.log(${JSON.stringify(summary)});\nprocess.exit(${code});\n`;
const passing = (n) => `import { test } from "node:test";\n${Array.from({ length: n }, (_, i) => `test("t${i}", () => {});`).join("\n")}\n`;

test("a failing experiment.mjs stub fails the shard", (t) => {
  const r = runShard(t, { experiment: stub("1 passed, 1 failed", 1) });
  assert.equal(r.lastLine, "1 passed, 1 failed", r.out);
  assert.notEqual(r.status, 0, r.out);
});

test("an experiment summary with failures fails the shard even when the stub exits 0", (t) => {
  const r = runShard(t, { experiment: stub("3 passed, 2 failed", 0) });
  assert.equal(r.lastLine, "3 passed, 2 failed", r.out);
  assert.notEqual(r.status, 0, r.out);
});

test("a failing study file fails the shard", (t) => {
  const r = runShard(t, {
    experiment: stub("1 passed, 0 failed"),
    studies: {
      "study-a.test.mjs": `import { test } from "node:test";\ntest("ok", () => {});\ntest("bad", () => { throw new Error("no"); });\n`,
    },
  });
  assert.equal(r.lastLine, "2 passed, 1 failed", r.out);
  assert.notEqual(r.status, 0, r.out);
});

test("a study file in which no test executes fails the shard", (t) => {
  const r = runShard(t, {
    experiment: stub("1 passed, 0 failed"),
    studies: { "study-a.test.mjs": `import { describe } from "node:test";\ndescribe("empty", () => {});\n` },
  });
  assert.equal(r.lastLine, "1 passed, 1 failed", r.out);
  assert.notEqual(r.status, 0, r.out);
});

test("a successful shard counts the experiment and every study test exactly", (t) => {
  const r = runShard(t, {
    experiment: stub("2 passed, 0 failed"),
    studies: { "study-a.test.mjs": passing(3), "study-b.test.mjs": passing(2) },
  });
  assert.equal(r.lastLine, "7 passed, 0 failed", r.out);
  assert.equal(r.status, 0, r.out);
});
