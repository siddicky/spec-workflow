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
  assert.match(item, /each plan step/);
  assert.match(item, /every cited path exists/);
  assert.match(item, /limit/);
  assert.match(item, /must-fix/);
  assert.match(item, /Realism: EXPECTED/);
  // the sentinel and contract are unchanged: still the verify sentinel and the voting contract
  assert.ok(text.includes("## Your stance: verify (you see the fix ledger)"));
  assert.ok(text.includes("{{LEDGER}}"));
});

test("P-11.2 plan verify skeleton has no property-pin item; the gate verify skeleton keeps its property-pin lines", () => {
  const plan = reviewSkeleton({ stage: "ralplan", role: "verify", lane: "codex" });
  assert.equal(/property pin/i.test(plan), false, "no property-pin wording in the plan verify skeleton");
  assert.equal(plan.includes("[property: model]"), false);
  assert.equal(plan.includes("## Property files"), false);
  const gate = reviewSkeleton({ stage: "gate", role: "verify", lane: "codex" });
  assert.match(gate, /PROPERTY PINS in the AC list are decided by a model checker/);
  assert.match(gate, /CREDITED and TOUCHED/);
  assert.match(gate, /NOT CHECKED/);
});
