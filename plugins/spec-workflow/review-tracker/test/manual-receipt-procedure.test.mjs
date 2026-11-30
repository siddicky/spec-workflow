import assert from "node:assert/strict";
import test from "node:test";
import * as Orb from "../server/orbstack.mjs";

test("a verified placeholder cannot satisfy an approved final artifact procedure", () => {
  const approved = {
    phase: "final", service: "web", argv: ["cat", "receipt.md"],
    artifact_path: "receipt.md", expected: "artifact copied", observation: "the final QA copy is present",
  };
  assert.equal(Orb.manualReceiptMatches?.(approved, {
    outcome: "verified", service: "web", argv: ["echo", "copy pending"],
    expected: "copy pending", observation: "copy pending",
  }), false);
  assert.equal(Orb.manualReceiptMatches(approved, { ...approved, outcome: "verified" }), false);
  assert.equal(Orb.manualReceiptMatches(approved, { ...approved, outcome: "verified", artifact_sha256: "a".repeat(64) }), true);
  assert.equal(Orb.manualReceiptMatches(approved, { ...approved, service: "other" }), false);
  assert.equal(Orb.manualReceiptMatches("read receipt.md", { outcome: "verified" }), true);
});
