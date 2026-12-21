import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const verifier = "plugins/spec-workflow/skills/spec-guard/scripts/conformance/verify-traces.mjs";
const original = ".claude/specs/guard-integrity.conformance/KI-69/traces.normal.json";

test("the CLI names independent bad steps in the same trace", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-step-diagnostics-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  for (const kind of ["foreign edge", "missing index"]) {
    await t.test(kind, () => {
      const fixture = JSON.parse(fs.readFileSync(original, "utf8"));
      const trace = fixture.traces.find(({ edges }) => edges.length >= 4);
      assert.ok(trace);

      const expected = [];
      for (const step of [2, 4]) {
        const state = fixture.edges[trace.edges[step - 2]].to;
        const index = kind === "foreign edge"
          ? fixture.edges.findIndex((edge) => edge.from !== state)
          : fixture.edges.length + step;
        trace.edges[step - 1] = index;
        const reason = kind === "foreign edge"
          ? `does not start at ${state}`
          : "is not an edge of the graph";
        expected.push(`trace ${trace.id} step ${step}: edge ${index} ${reason}`);
      }

      const copy = path.join(dir, `${kind}.json`);
      fs.writeFileSync(copy, JSON.stringify(fixture));
      const result = spawnSync(process.execPath, [verifier, "--fixture", copy], { encoding: "utf8" });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      for (const diagnostic of expected) {
        assert.ok(result.stdout.includes(diagnostic), `missing ${diagnostic}`);
      }
    });
  }
});
