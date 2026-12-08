import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { applyDelta, checkPassed, checkResult, failureSignatureList } from "../bin/check-delta.mjs";

test("a host delta check names a capped candidate when exit zero ran no tests", (t) => {
  const log = "candidate.log";
  const diagnostics = Array.from({ length: 200 }, (_, index) =>
    `src/f${index}.ts(1,1): error TS2322: incompatible type`
  ).join("\n");
  const output = diagnostics + "\n1..0\n# tests 0\n# pass 0\n# fail 0\n";
  const { statSync, readFileSync } = fs;
  t.mock.method(fs, "statSync", (name, ...args) =>
    name === log ? { size: Buffer.byteLength(output) } : statSync(name, ...args)
  );
  t.mock.method(fs, "readFileSync", (name, ...args) =>
    name === log ? output : readFileSync(name, ...args)
  );

  assert.equal(failureSignatureList(log).capped, true);
  const check = { cmd: "node --test", baseline_sigs: [] };
  const row = applyDelta(check, checkResult(check, { exit: 0, log }));
  assert.equal(row.acceptance_valid, false);
  assert.equal(checkPassed(row), false);
  assert.deepEqual([row.delta_incomplete, row.delta_reason], [true, "signature list capped"]);
});
