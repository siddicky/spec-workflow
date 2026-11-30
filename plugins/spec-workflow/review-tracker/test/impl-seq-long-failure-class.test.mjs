import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("impl-seq distinguishes failures with the same long message prefix", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "impl-seq-class-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

  const prefix =
    "after record_wave_gate: the acceptance check has a long description " +
    "that stays the same across both failure messages and then reports a ";
  const original = {
    tape: [7, 8, 9],
    calls: 3,
    message: `${prefix}missing result`,
  };
  const different = { tape: [7], calls: 1, message: `${prefix}failed result` };
  const same = { tape: [7, 8], calls: 2, message: original.message };

  const spec = path.join(scratch, "spec.json");
  fs.writeFileSync(spec, JSON.stringify({ ...original, offers: [different, same] }));

  const driver = fileURLToPath(new URL("./impl-seq.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [
    driver, "--server", scratch, "--work", scratch, "--self-test", spec,
  ], { env: childEnv(), encoding: "utf8" });

  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const line = run.stdout.match(/^SELFTEST (.+)$/m);
  assert.ok(line, run.stdout);
  const { evaluated, result } = JSON.parse(line[1]);

  assert.deepEqual(
    evaluated.slice(0, 2).map(({ tape, accepted }) => ({ tape, accepted })),
    [{ tape: different.tape, accepted: false }, { tape: same.tape, accepted: true }],
  );
  assert.deepEqual(result?.tape, same.tape);
});
