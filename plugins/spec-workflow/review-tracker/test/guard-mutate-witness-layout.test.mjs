import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { changesOf } from "../../skills/spec-guard/scripts/mutation-results.mjs";
import { mutationsOf } from "../server/mutation-rules.mjs";

test("witness-only helpers stay out of the mutation inventory across layouts", async (t) => {
  const folder = "/virtual-guard";
  for (const [name, prefix, indirect] of [
    ["unindented helper", "", false],
    ["indented helper", "  ", false],
    ["helper after a block comment", "(* goal predicate *) ", false],
    ["indented helper read through another definition", "  ", true],
  ]) {
    await t.test(name, (st) => {
      const tla = [
        "---- MODULE Rules ----", "EXTENDS Integers", "CONSTANT Floor", "VARIABLE x",
        "Init == x = 1", "Step == x' = Floor", "Next == Step",
        "Spec == Init /\\ [][Next]_x", "Rule == x >= 0",
        prefix + "AtGoal == x <= 0",
        ...(indirect ? ["GoalReached == AtGoal"] : []),
        "Witness == " + (indirect ? "GoalReached" : "AtGoal"), "====",
      ].join("\n");
      const files = new Map([
        ["Rules.tla", tla],
        ["Normal.cfg", "SPECIFICATION Spec\nCONSTANT Floor = 0\nINVARIANT Rule\n"],
        ["Broken.cfg", "SPECIFICATION Spec\nCONSTANT Floor = -1\nINVARIANT Rule\n"],
      ]);
      st.mock.method(fs, "readdirSync", () => [...files.keys()]);
      st.mock.method(fs, "readFileSync", (file) => files.get(path.basename(file)));
      const isGoal = ({ before }) => /\bAtGoal ==/.test(before);
      assert.ok(mutationsOf(tla, "tla").some(isGoal));
      const changes = changesOf(folder, ["x"]);
      assert.ok(changes.some(({ before }) => before.startsWith("Rule ==")));
      assert.deepEqual(changes.filter(isGoal).map(({ after }) => after), []);
    });
  }
});
