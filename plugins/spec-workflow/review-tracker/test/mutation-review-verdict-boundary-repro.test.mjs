import assert from "node:assert/strict";
import { test } from "node:test";
import { decideMutation, withReview } from "../../skills/spec-guard/scripts/mutation-results.mjs";

test("P-9.4 only a single verdict with evidence settles a change", async (t) => {
  const change = { file: "Budget.tla", id: "number@9:12.1", outcome: "open" };
  const caught = { file: "Budget.tla", id: "number@10:12.1", outcome: "caught" };
  const other = { file: "Rules.tla", id: "number@6:12.1", outcome: "open" };
  const places = {
    configurations: ["Normal.cfg"],
    lines: { "Budget.tla": 20, "Rules.tla": 20 },
  };
  const key = ({ file, id }) => `${file}:${id}`;
  const verdict = (entry, reason) => `CHANGE ${key(entry)}: HARMLESS — ${reason}`;
  const good = verdict(change, "Budget.tla:9 excludes the changed amount from reachable spending actions.");
  const otherLine = verdict(other, "Rules.tla:6 checks the same balance after every spend.");
  const evidenceCases = [
    ["a pointer with no reason", "Please refer to Budget.tla:9 for further details."],
    ["an explicit lack of evidence", "I could not find supporting evidence at Budget.tla:9."],
    ["an unchecked citation", "The changed amount appears unreachable, but I did not check Budget.tla:9."],
    ["a malformed location", "The spend branch rejects amounts above the remaining balance at Budget.tla:9..x."],
  ];
  const cases = evidenceCases.map(([name, evidence]) => [name, verdict(change, evidence), [caught, change]]);
  cases.push(["evidence on the next line", good.replace("— ", "—\u2028"), [caught, change]]);
  for (const conflict of ["__AFFECTS__", "__NOT SURE__"]) {
    const answer = `${good}\n${otherLine}; CHANGE ${key(change)}: ${conflict} — the changed bound can permit overspending.`;
    cases.push([`a second verdict in Markdown: ${conflict}`, answer, [caught, change, other]]);
  }

  for (const [name, answer, changes] of cases) {
    await t.test(name, () => {
      const reviewed = withReview(changes, { answer, places });
      assert.deepEqual([reviewed[1].outcome, decideMutation(reviewed).isComplete], ["open", false]);
    });
  }
});
