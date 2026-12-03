import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readCoverage } from "../../skills/spec-guard/scripts/guard-maintain.mjs";

test("readCoverage accepts uppercase hexadecimal in the synced revision", (t) => {
  const model = fs.mkdtempSync(path.join(os.tmpdir(), "guard-coverage-uppercase-"));
  t.after(() => fs.rmSync(model, { recursive: true, force: true }));
  const coverage = {
    schema_version: 1,
    repos: { repo: { synced: "A6C41F423A345D7411300386D7359C33343A3818" } },
    items: [{
      repo: "repo", path: "a.js", symbol: "f",
      definition: "^function f\\(", lines: [1, 1],
    }],
  };
  fs.writeFileSync(path.join(model, "Coverage.json"), JSON.stringify(coverage));
  assert.deepEqual(readCoverage(model), { coverage });
});
