import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  claimsToConfirm, confirmedClaims, readClaimAnswers, unconfirmedClaims,
} from "../server/mutation.mjs";

const before = "export const value = (n) => { const m = Number(n); return m > 10 ? 10 : m; };";
const row = {
  id: "comparison@1:61",
  file: "src/value.mjs",
  line: 1,
  original: ">",
  replacement: ">=",
  before,
  after: before.replace(" > ", " >= "),
  outcome: "survived",
  file_sha256: createHash("sha256").update(before).digest("hex"),
  claim: { reason: "Both branches return ten at the boundary" },
};
const lane = { history: [{ failing: [], mutation: { rows: [row] } }] };
const claims = claimsToConfirm({ lane });

test("P-5.2 reasons hidden by the rendered reply cannot confirm an equivalent change", async (t) => {
  const cases = {
    "hidden HTML element": ["<span hidden>both branches return ten</span>"],
    "hidden HTML styling": ['<span style="display: none">both branches return ten</span>'],
    "reference image alternative text": ["![both branches return ten][figure]", "", "[figure]: diagram.png"],
    "link title wrapped onto another line": ['[see code](#reason "See the source code', 'here")'],
    "placeholder in a link with a wrapped title": ['[why no input tells them apart](#reason "See the source code', 'here")'],
  };

  for (const [name, [reason, ...rest]] of Object.entries(cases)) {
    await t.test(name, () => {
      const answers = readClaimAnswers({
        lines: [`CLAIM 1: EQUIVALENT — ${reason}`, ...rest],
        claims,
      });
      assert.deepEqual({
        unconfirmed: unconfirmedClaims({ lane, answers }).map(({ n }) => n),
        stored: confirmedClaims({ claims, answers, by: { model: "gpt-6.2-sol" } }),
      }, { unconfirmed: [1], stored: [] });
    });
  }
});
