import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { buildFixture } from "../../skills/spec-guard/scripts/conformance/traces.mjs";

const root = ".claude/specs/guard-integrity.conformance/KI-69";
const terminal = new Set(["finished", "crashed", "crashedPersisted"]);

function label({ attempts, section, status, lock, phase, witnessed }) {
  const records = attempts.map(({ outcome, persisted }) =>
    `[outcome |-> "${outcome}", persisted |-> ${persisted ? "TRUE" : "FALSE"}]`);
  return JSON.stringify([
    `attempts = <<${records.join(", ")}>>`,
    `section = "${section}"`,
    `status = "${status}"`,
    `lock = ${lock === "none" ? '"none"' : lock}`,
    `phase = (r1 :> "${phase.r1}" @@ r2 :> "${phase.r2}")`,
    `witnessed = ${witnessed ? "TRUE" : "FALSE"}`,
  ].map((field) => `/\\ ${field}`).join("\n"));
}

for (const name of ["normal", "broken"]) {
  test(`AC-1 ${name} refuses ReleaseLock in place of TakeLock from Init`, () => {
    const fixture = JSON.parse(fs.readFileSync(`${root}/traces.${name}.json`, "utf8"));
    const ids = Object.keys(fixture.states);
    const node = new Map(ids.map((id, i) => [id, i + 1]));
    const nodes = ids.map((id) =>
      `${node.get(id)} [label=${label(fixture.states[id])}${id === fixture.init ? ",style = filled" : ""}];`);
    const edges = fixture.edges.map(({ from, to, action }) =>
      `${node.get(from)} -> ${node.get(to)} [label="${action}"];`);
    const loops = ids
      .filter((id) => Object.values(fixture.states[id].phase).every((p) => terminal.has(p)))
      .map((id) => `${node.get(id)} -> ${node.get(id)} [label="Done"];`);
    const build = (lines) => buildFixture({
      dot: ["strict digraph DiskGraph {", ...nodes, ...lines, ...loops, "}"].join("\n"),
      config: fixture.config,
      modelDigest: fixture.model_dir_digest,
      jarSha256: fixture.jar_sha256,
    });

    assert.deepEqual(build(edges).edges, fixture.edges);
    const index = fixture.edges.findIndex(({ from, action }) =>
      from === fixture.init && action === "TakeLock");
    assert.ok(index >= 0);
    const altered = edges.with(index, edges[index].replace('"TakeLock"', '"ReleaseLock"'));
    assert.throws(() => build(altered));
  });
}
