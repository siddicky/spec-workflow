import assert from "node:assert/strict";
import { test } from "node:test";
import { evidenceByClass } from "../server/evidence-report.mjs";

const unverified = {
  id: "A-1",
  claim: "Docker is available.",
  status: "unverified",
  reason: "No tracker-run result yet.",
  affects: ["AC-1.E1"],
};

const cases = [
  ["unverified assumption claim", {
    assumptions: [{ ...unverified, claim: "Docker is available.\n\n### Supported environments\nLocal engine only." }],
  }, "- A-1:", "Local engine only."],
  ["unverified assumption reason", {
    assumptions: [{ ...unverified, reason: "Infrastructure error:\nDocker socket unavailable." }],
  }, "- A-1:", "Docker socket unavailable."],
  ["unestablished obligation reason", {
    obligations: [{ id: "AC-1.E1", status: "inconclusive", reason: "Runner unavailable.\nCheck timed out." }],
  }, "- AC-1.E1:", "Check timed out."],
  ["waived shell command", {
    waivedChecks: [{ ac: "AC-1", cmd: "npm ci &&\nnpm test" }],
  }, "- AC-1:", "npm test"],
  ["no-test explanation", {
    noTestAcs: [{ ac: "AC-1", reason: "Documentation only.\nNo runtime behavior changed." }],
  }, "- AC-1:", "No runtime behavior changed."],
];

test("P-8.1 renders each report item on one Markdown line", async (t) => {
  for (const [name, input, prefix, detail] of cases) {
    await t.test(name, () => {
      const { lines } = evidenceByClass(input);
      const markdownLines = lines.join("\n").split(/\r?\n/);
      const item = markdownLines.find((line) => line.startsWith(prefix));
      assert.ok(item?.includes(detail), "the full detail belongs on the item's bullet line");
      assert.equal(markdownLines.filter((line) => line.startsWith("### ")).length, 6);
    });
  }
});
