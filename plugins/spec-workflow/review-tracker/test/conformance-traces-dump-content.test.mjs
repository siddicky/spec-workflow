import assert from "node:assert/strict";
import { test } from "node:test";
import { compareDumpWithFixture } from "../../skills/spec-guard/scripts/conformance/traces.mjs";

const init = {
  attempts: [], section: "none", status: "open", lock: "none",
  phase: { r1: "idle", r2: "idle" }, witnessed: false,
};

function dot(attempts, witnessed, extraEdge = "") {
  const label = [
    `/\\ attempts = ${attempts}`,
    '/\\ section = "none"',
    '/\\ status = "open"',
    '/\\ lock = "none"',
    '/\\ phase = (r1 :> "idle" @@ r2 :> "idle")',
    `/\\ witnessed = ${witnessed}`,
  ].join("\n");
  return `strict digraph DiskGraph {\n1 [label=${JSON.stringify(label)},style = filled];\n${extraEdge}}`;
}

test("P-1.6 dump equality accounts for all state values and non-stutter edges", async (t) => {
  const cases = [
    ["an empty set replaces the attempts tuple", init, ["<<>>", "FALSE"], ["{}", "FALSE"]],
    ["a string replaces the witnessed Boolean", init, ["<<>>", "FALSE"], ["<<>>", '"FALSE"']],
    [
      "a string replaces the persisted Boolean",
      { ...init, attempts: [{ outcome: "stale", persisted: false }] },
      ['<<[outcome |-> "stale", persisted |-> FALSE]>>', "FALSE"],
      ['<<[outcome |-> "stale", persisted |-> "FALSE"]>>', "FALSE"],
    ],
    [
      "an indented non-stutter edge is added",
      init,
      ["<<>>", "FALSE"],
      ["<<>>", "FALSE", '  1 -> 1 [label="Crash",color="black"];\n'],
    ],
  ];

  for (const [name, state, matching, altered] of cases) {
    await t.test(name, () => {
      const fixture = { states: { initial: state }, edges: [] };
      assert.equal(compareDumpWithFixture(dot(...matching), fixture), null);
      assert.notEqual(compareDumpWithFixture(dot(...altered), fixture), null);
    });
  }
});
