import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { judge } from "../../skills/spec-guard/scripts/replay-trace.mjs";

test("replay withholds verdicts for malformed guard directives", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-invalid-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "Rules.tla"), String.raw`---- MODULE Rules ----
EXTENDS Integers
VARIABLE x
Init == x = 0
Step(n) == x' = x + n
Next == Step(1)
Spec == Init /\ [][Next]_x
Rule == x >= 0
====
`);

  const config = path.join(dir, "Normal.cfg");
  const valid = "SPECIFICATION Spec\nINVARIANT Rule\n";
  const run = [
    { action: "Init", inputs: {}, state: { x: 0 } },
    { action: "Step", inputs: { n: 1 }, state: { x: 1 } },
  ];

  fs.writeFileSync(config, valid);
  const baseline = judge(dir, [run], ["x"]);
  assert.deepEqual(baseline.runs, [{ accepted: true }], baseline.reason);

  for (const [name, contents] of [
    ["repeated operand", valid.replace("Spec\n", "Spec Spec\n")],
    ["stray punctuation", valid.replace("Spec\n", "Spec,\n")],
    ["invalid deadlock switch", `${valid}CHECK_DEADLOCK maybe\n`],
  ]) {
    await t.test(name, () => {
      fs.writeFileSync(config, contents);
      const result = judge(dir, [run], ["x"]);
      assert.equal(result.runs, undefined, JSON.stringify(result));
    });
  }
});
