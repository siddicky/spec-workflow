import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { buildFixture } from "../../skills/spec-guard/scripts/conformance/traces.mjs";

const fixturePath = ".claude/specs/guard-integrity.conformance/KI-69/traces.normal.json";

function label(state) {
  const attempts = state.attempts.map(({ outcome, persisted }) =>
    `[outcome |-> ${JSON.stringify(outcome)}, persisted |-> ${persisted ? "TRUE" : "FALSE"}]`);
  return JSON.stringify([
    `attempts = <<${attempts.join(", ")}>>`,
    `section = ${JSON.stringify(state.section)}`,
    `status = ${JSON.stringify(state.status)}`,
    `lock = ${state.lock === "none" ? '"none"' : state.lock}`,
    `phase = (r1 :> ${JSON.stringify(state.phase.r1)} @@ r2 :> ${JSON.stringify(state.phase.r2)})`,
    `witnessed = ${state.witnessed ? "TRUE" : "FALSE"}`,
  ].map((field) => `/\\ ${field}`).join("\n"));
}

test("fixture construction checks the raw edge lines as well as the edge total", async (t) => {
  const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const steps = fixture.traces[0].edges.map((index) => fixture.edges[index]);
  const states = [fixture.init, ...steps.map((step) => step.to)].map((id) => fixture.states[id]);
  const nodes = states.map((state, index) =>
    `${index + 1} [label=${label(state)}${index === 0 ? ",style = filled" : ""}];`);
  const transitions = steps.map(({ action }, index) =>
    `${index + 1} -> ${index + 2} [label="${action}"];`);
  const terminal = new Set(["finished", "crashed", "crashedPersisted"]);
  const done = states.flatMap((state, index) =>
    Object.values(state.phase).every((phase) => terminal.has(phase))
      ? [`${index + 1} -> ${index + 1} [label="Done"];`]
      : []);
  assert.ok(done.length);

  const build = (loops) => buildFixture({
    dot: ["strict digraph DiskGraph {", ...nodes, ...transitions, ...loops, "}"].join("\n"),
    config: fixture.config,
    modelDigest: fixture.model_dir_digest,
    jarSha256: fixture.jar_sha256,
  });

  assert.equal(build(done).counts.non_stutter_edges, transitions.length);
  for (const [name, replacement] of [
    ["duplicate non-stutter edge", transitions[0]],
    ["stutter at Init", '1 -> 1 [label="Done"];'],
  ]) {
    await t.test(name, () => {
      assert.throws(() => build([...done.slice(0, -1), replacement]));
    });
  }
});
