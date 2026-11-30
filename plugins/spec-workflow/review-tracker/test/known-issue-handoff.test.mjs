import assert from "node:assert/strict";
import test from "node:test";
import { knownIssuePresent } from "../server/impl.mjs";

test("a known issue handoff requires an exact durable issue row", () => {
  const rows = [
    "| ID | Trigger | Status |",
    "| --- | --- | --- |",
    "| KI-12 | overwritten fixtures | open |",
    "| KI-1 | late notice | open |",
  ].join("\n");
  assert.equal(knownIssuePresent(rows, "KI-1"), true);
  assert.equal(knownIssuePresent(rows, "KI-2"), false);
  assert.equal(knownIssuePresent("See KI-2 (open)", "KI-2"), false);
  assert.equal(knownIssuePresent("| KI-20 | unrelated | open |", "KI-2"), false);
});
