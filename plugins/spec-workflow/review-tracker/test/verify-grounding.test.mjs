// The plan-review verify skeleton checks each plan step against the spec's Project state and its Builds on line;
// the property-pin item is gone from it, the build-gate verify skeleton keeps its property-pin lines.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const { reviewSkeleton } = await import(path.join(TD, "../server/prompts.mjs"));

test("P-11.1 plan verify skeleton tells the reviewer to check each step against Project state and Builds on, ungrounded steps are must-fix EXPECTED", () => {
  const text = reviewSkeleton({ stage: "ralplan", role: "verify", lane: "codex" });
  const item = text.split("\n").find((l) => l.includes("## Project state") && l.includes("Builds on:"));
  assert.ok(item, "an item names the spec's ## Project state and the Builds on: line");
  // one numbered step carries the whole instruction, in this order (wording from plan step 4 / P-11.1)
  assert.match(item, /^\d+\. /, "the grounding item is one numbered step");
  assert.match(
    item,
    /read the spec's `## Project state`.*for each plan step, read its `Builds on:` line and check that every cited path exists.*and that the step respects each (?:stated )?limit/i,
    "reads Project state, then per plan step the Builds on line: cited paths exist and each limit is respected",
  );
  // both violations by name, and the classification attached to them in the same sentence
  assert.match(
    item,
    /report a step that ignores a stated limit,? or cites code that does not exist,? as a must-fix with `Realism: EXPECTED`/i,
    "a step that ignores a stated limit or cites code that does not exist is a must-fix with Realism: EXPECTED",
  );
  assert.equal(item.match(/must-fix/g).length, 1, "must-fix appears once, on the two violations");
  // the sentinel and contract are unchanged: still the verify sentinel and the voting contract
  assert.ok(text.includes("## Your stance: verify (you see the fix ledger)"));
  assert.ok(text.includes("{{LEDGER}}"));
});

test("P-11.2 plan verify skeleton has no property-pin item; the gate verify skeleton keeps its property-pin lines", () => {
  const plan = reviewSkeleton({ stage: "ralplan", role: "verify", lane: "codex" });
  assert.equal(/property pin/i.test(plan), false, "no property-pin wording in the plan verify skeleton");
  assert.equal(plan.includes("[property: model]"), false);
  assert.equal(plan.includes("## Property files"), false);
  assert.equal(/PROPERTY PINS in the AC list|model checker|CREDITED/.test(plan), false, "no property-pin guidance returns in another wording");
  const gate = reviewSkeleton({ stage: "gate", role: "verify", lane: "codex" });
  assert.match(gate, /PROPERTY PINS in the AC list are decided by a model checker/);
  assert.match(gate, /CREDITED and TOUCHED/);
  assert.match(gate, /NOT CHECKED/);
});
