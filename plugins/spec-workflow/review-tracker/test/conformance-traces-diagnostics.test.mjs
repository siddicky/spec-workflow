import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const verifier = "plugins/spec-workflow/skills/spec-guard/scripts/conformance/verify-traces.mjs";
const fixturePath = ".claude/specs/guard-integrity.conformance/KI-69/traces.normal.json";

test("P-1.3 the model digest mismatch is reported alongside malformed graph data", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-diagnostics-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cases = [
    ["missing-phase", (f) => { delete f.states[f.edges[0].from].phase; }],
    ["missing-attempts", (f) => {
      const create = f.edges.find(({ action }) => action === "CreateAttempt");
      delete f.states[create.to].attempts;
    }],
    ["uncovered-edge-with-string-params", (f) => {
      f.edges[0].params = "r1";
      f.traces = f.traces.filter(({ edges }) => !edges.includes(0));
    }],
  ];

  for (const [name, mutate] of cases) {
    await t.test(name, () => {
      const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
      const actual = fixture.model_dir_digest;
      const altered = "0".repeat(64);
      fixture.model_dir_digest = altered;
      mutate(fixture);
      const copy = path.join(dir, `${name}.json`);
      fs.writeFileSync(copy, JSON.stringify(fixture));
      const result = spawnSync(process.execPath, [verifier, "--fixture", copy], { encoding: "utf8" });
      assert.equal(result.status, 1);
      assert.ok(result.stdout.includes(`model digest ${altered} differs from ${actual}`),
        result.stdout + result.stderr);
    });
  }
});
