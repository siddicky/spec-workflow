import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import "./helpers/replay-guard.mjs";
import { judge, pinnedChecker } from "../../skills/spec-guard/scripts/replay-trace.mjs";

const cases = [
  {
    name: "a transition veto still applies to a taken step",
    next: String.raw`(Step(1) \/ Step(2)) /\ (x = 7 \/ ~Block)`,
    step: { action: "Step", inputs: { n: 1 }, state: { x: 1 } },
  },
  {
    name: "a required predicate still permits a step the code refused",
    next: String.raw`Step(1) /\ (x > 0 \/ Block)`,
    step: { action: "Step", inputs: { n: 1 }, state: { x: 0 }, refused: true },
  },
];

for (const { name, next, step } of cases) {
  test(name, (t) => {
    assert.equal(pinnedChecker().reason, undefined);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-next-semantics-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    fs.writeFileSync(path.join(dir, "Rules.tla"), String.raw`---- MODULE Rules ----
EXTENDS Integers
VARIABLE x
Init == x = 0
Step(n) == x < 4 /\ x' = x + n
Block == x' = x + 1
Next == ${next}
Spec == Init /\ [][Next]_x
Rule == x >= 0
====
`);
    fs.writeFileSync(path.join(dir, "Normal.cfg"), "SPECIFICATION Spec\nINVARIANT Rule\n");

    const start = { action: "Init", inputs: {}, state: { x: 0 } };
    const result = judge(dir, [[start, step]], ["x"]);
    assert.notEqual(result.runs?.[0]?.accepted, true, JSON.stringify(result));
  });
}
