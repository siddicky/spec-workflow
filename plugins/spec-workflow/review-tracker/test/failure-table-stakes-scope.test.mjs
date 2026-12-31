import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

test("examples and neighboring sections do not supply a Stakes answer", async (t) => {
  const examples = {
    "quote only": "Earlier draft:\n\n> Moves money or ownership: yes",
    "no plus an earlier quoted yes": "- Moves money or ownership: no\n\nEarlier draft:\n\n> Moves money or ownership: yes",
    "history table": "| Previous decision |\n|---|\n| Moves money or ownership: yes |",
    "subheading only": "### Moves money or ownership: yes",
    "neighboring heading": "- Routine scale: small\n\nChange history\n--------------\n\n- Moves money or ownership: yes",
  };
  for (const [name, body] of Object.entries(examples)) {
    await t.test(name, () => assert.deepEqual(failureTableProblems(`## Stakes\n\n${body}\n`), []));
  }
});
