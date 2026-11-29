import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("P-3.5 clean-only refuses a malformed mutant alongside a valid one", (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "mutants-clean-malformed-"));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const overlay = path.join(scratch, "overlay");
  const mutants = path.join(scratch, "mutants");
  fs.mkdirSync(overlay);
  fs.mkdirSync(mutants);
  fs.writeFileSync(path.join(overlay, "clean.test.mjs"),
    'import { test } from "node:test";\ntest("clean control", () => {});\n');

  const source = JSON.parse(fs.readFileSync(
    new URL("./mutants/check-delta-node-zero-off.json", import.meta.url), "utf8"));
  fs.writeFileSync(path.join(mutants, "valid.json"), JSON.stringify({
    ...source,
    id: "valid",
    expect: {
      outcome: "survived",
      under: { kind: "node-test", file: "clean.test.mjs", test: "clean control" },
      reason: "The control checks suite execution.",
    },
  }));

  const runner = fileURLToPath(new URL("./mutants-run.mjs", import.meta.url));
  const run = () => spawnSync(process.execPath,
    [runner, "--set", "tuning", "--clean-only", "--dir", mutants, "--overlay", overlay],
    { env: childEnv(), encoding: "utf8" });

  const control = run();
  assert.equal(control.status, 0, `${control.stdout}\n${control.stderr}`);
  assert.match(control.stdout, /^CLEAN {"suites":1,"failed":0}$/m);

  fs.writeFileSync(path.join(mutants, "broken.json"), '{"id":"broken","set":"tuning"}');
  const mixed = run();
  assert.ifError(mixed.error);
  assert.equal(mixed.signal, null);
  assert.notEqual(mixed.status, 0, `${mixed.stdout}\n${mixed.stderr}`);
  assert.match(mixed.stdout, /^MUTANT broken \[tuning\] error:/m);
});
