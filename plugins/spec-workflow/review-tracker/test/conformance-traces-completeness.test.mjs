import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const verifier = "plugins/spec-workflow/skills/spec-guard/scripts/conformance/verify-traces.mjs";
const fixturePath = ".claude/specs/guard-integrity.conformance/KI-69/traces.normal.json";

test("fixture verification requires a nonvacuous graph and complete traces", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trace-completeness-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const cases = [
    ["init-only", (fixture) => {
      fixture.states = { [fixture.init]: fixture.states[fixture.init] };
      fixture.edges = [];
      fixture.traces = [];
      fixture.counts = { states: 1, edges: 0, non_stutter_edges: 0 };
    }],
    ["cut-short", (fixture) => {
      const visits = new Map();
      for (const { edges } of fixture.traces) {
        for (const edge of edges) visits.set(edge, (visits.get(edge) ?? 0) + 1);
      }
      const trace = fixture.traces.find(({ edges }) =>
        edges.length > 1 && visits.get(edges.at(-1)) > 1);
      assert.ok(trace, "the fixture contains a shared final edge");
      const removed = fixture.edges[trace.edges.pop()];
      assert.equal(fixture.edges[trace.edges.at(-1)].to, removed.from);
      assert.equal(new Set(fixture.traces.flatMap(({ edges }) => edges)).size, fixture.edges.length);
    }],
  ];

  for (const [name, mutate] of cases) {
    await t.test(name, () => {
      const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
      mutate(fixture);
      const copy = path.join(dir, `${name}.json`);
      fs.writeFileSync(copy, JSON.stringify(fixture));
      const result = spawnSync(process.execPath, [verifier, "--fixture", copy], { encoding: "utf8" });
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stdout, /trace|terminal|sink|graph|coverage|count/i);
      assert.doesNotMatch(result.stdout, /traces ok/);
    });
  }
});
