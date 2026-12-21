import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { checkFixture } from "../../skills/spec-guard/scripts/conformance/traces.mjs";

const root = ".claude/specs/guard-integrity.conformance/KI-69";

for (const name of ["normal", "broken"]) {
  test(`AC-1 ${name} reports a wrong non-stutter count alongside a stray Done loop`, () => {
    const fixture = JSON.parse(fs.readFileSync(`${root}/traces.${name}.json`, "utf8"));
    const trace = fixture.traces[0];
    const id = fixture.edges[trace.edges.at(-1)].to;
    const pins = { modelDigest: fixture.model_dir_digest, jarPin: fixture.jar_sha256 };
    assert.deepEqual(checkFixture(fixture, pins), []);

    fixture.edges.push({ from: id, to: id, action: "Done", params: {} });
    fixture.counts.non_stutter_edges++;

    const problems = checkFixture(fixture, pins);
    assert.ok(problems.some((p) => p.includes("Done self-loop")));
    assert.ok(problems.some((p) => /^counts disagree: non_stutter_edges\b/.test(p)),
      problems.join("\n"));
  });
}
