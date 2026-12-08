import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { applyDelta, observationOf } from "../bin/check-delta.mjs";

test("an empty nonzero candidate log still reports a capped baseline", (t) => {
  const output = Array.from({ length: 200 }, (_, index) =>
    `src/f${index}.ts(1,1): error TS2322: incompatible type`
  ).join("\n");
  const baseline = observationOf({ exit: 2, output });
  const log = "empty-check.log";
  const { statSync, readFileSync } = fs;
  t.mock.method(fs, "statSync", (name, ...args) =>
    name === log ? { size: 0 } : statSync(name, ...args)
  );
  t.mock.method(fs, "readFileSync", (name, ...args) =>
    name === log ? "" : readFileSync(name, ...args)
  );

  const row = applyDelta({ baseline_sigs: baseline.sigs }, { exit: 2, log });
  assert.equal(row.delta_incomplete, true);
  assert.equal(row.delta_reason, "signature list capped");
});
