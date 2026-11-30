import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("the shell's pinned-seed child identifies both completed seeds", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "rt-t18-seeds-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const runDir = path.join(scratch, "run");
  const script = fileURLToPath(new URL("./test-impl-seq.sh", import.meta.url));
  const env = childEnv({ RT_IMPL_SEQ_DIR: runDir, NODE: process.execPath });
  delete env.SEQ_INPROC;
  delete env.SEQ_REAL;

  const run = spawnSync("bash", ["-c", 'exec zsh "$1"', "t18", script], {
    env,
    encoding: "utf8",
    timeout: 900_000,
    maxBuffer: 1 << 26,
  });

  assert.ifError(run.error);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /^PASS: the seeds that found a defect pass$/m);

  const output = fs.readFileSync(path.join(runDir, "seq-out", "seeds.txt"), "utf8");
  const completed = Array.from(output.matchAll(/^ok: seed (\d+)\b/gm),
    ([, seed]) => Number(seed));
  assert.deepEqual(completed, [12684, 1199]);
});
