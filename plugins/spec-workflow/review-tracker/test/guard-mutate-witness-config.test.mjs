import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { changesOf } from "../../skills/spec-guard/scripts/mutation-results.mjs";

const MODEL = "/virtual-guard";
const rules = [
  "---- MODULE Rules ----",
  "EXTENDS Integers",
  "CONSTANT Label",
  "VARIABLE left",
  "Init == left = 1",
  "Next == left' = 0",
  "Spec == Init /\\ [][Next]_left",
  "NeverOverdrawn == left >= 0",
  "AtGoal == left <= 0",
  "Witness == AtGoal",
  "====",
].join("\n");
const config = 'SPECIFICATION Spec\nCONSTANT Label = "goal"\nINVARIANT NeverOverdrawn\n';

test("witness-only changes stay excluded when the configuration mentions a helper as text", async (t) => {
  for (const [name, normal] of [
    ["without a textual mention", config],
    ["line comment", config + "\\* AtGoal is only used by Witness.\n"],
    ["block comment", config + "(* AtGoal is only used by Witness. *)\n"],
    ["string value", config.replace('"goal"', '"AtGoal"')],
  ]) {
    await t.test(name, (subtest) => {
      const files = new Map([["Rules.tla", rules], ["Normal.cfg", normal]]);
      subtest.mock.method(fs, "readdirSync", (dir) => {
        assert.equal(dir, MODEL);
        return [...files.keys()];
      });
      subtest.mock.method(fs, "readFileSync", (file) => {
        assert.equal(path.dirname(file), MODEL);
        assert.ok(files.has(path.basename(file)));
        return files.get(path.basename(file));
      });
      const changes = changesOf(MODEL, ["left"]);
      assert.ok(changes.some(({ before }) => before.startsWith("NeverOverdrawn ==")));
      assert.deepEqual(changes.filter(({ before }) => before.startsWith("AtGoal ==")), []);
    });
  }
});
