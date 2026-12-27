import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { claimsToConfirm, confirmedClaims, readClaimAnswers, unconfirmedClaims } from "../server/mutation.mjs";

const before = "export const value = (n) => (n > 10 ? 10 : n);";
const row = {
  id: "comparison@1:32",
  file: "src/value.mjs",
  line: 1,
  original: ">",
  replacement: ">=",
  before,
  after: "export const value = (n) => (n >= 10 ? 10 : n);",
  outcome: "survived",
  file_sha256: createHash("sha256").update(before).digest("hex"),
  claim: { reason: "both return 10 at the boundary" },
};
const lane = { history: [{ failing: [], mutation: { rows: [row] } }] };
const claims = claimsToConfirm({ lane });

test("P-5.2 a response with no explanation cannot confirm a claim", async (t) => {
  for (const reason of ["N/A", "No reason provided.", "**<why no input tells them apart>**"]) {
    await t.test(reason, () => {
      const answers = readClaimAnswers({ lines: [`CLAIM 1: EQUIVALENT — ${reason}`], claims });
      assert.deepEqual({
        unansweredGate: unconfirmedClaims({ lane, answers }).map(({ n }) => n),
        stored: confirmedClaims({ claims, answers, by: { model: "gpt-6.2-sol" } }),
      }, { unansweredGate: [1], stored: [] });
    });
  }
});
