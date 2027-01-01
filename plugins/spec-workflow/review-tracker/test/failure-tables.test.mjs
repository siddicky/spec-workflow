import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { failureTableProblems } from "../server/failure-tables.mjs";

const CONTRACT_CHECK = fileURLToPath(new URL("../bin/contract-check.mjs", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "failure-tables-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const specPath = path.join(dir, "spec.md");
const planPath = path.join(dir, "plan.md");
fs.writeFileSync(specPath, "# Spec\n");

const ROWS = {
  lost: "| lost | yes | the retry returns the first charge | P-2.1 |",
  late: "| late | yes | the late answer changes nothing | P-2.2 |",
  repeated: "| repeated | yes | one charge | P-2.3 |",
  "after a switch": "| after a switch | no | - | the provider cannot change during a charge |",
};

const PINS = [1, 2, 3].map((n) => `- P-2.${n} returns ${n}\n  no twin: an example`).join("\n");

const table = (call, changes = {}) =>
  [`### ${call}`, "", "| Case | Possible | Expected result | Pin or reason |", "|---|---|---|---|", ...Object.values({ ...ROWS, ...changes }).filter(Boolean), ""].join("\n");

const section = (...parts) => ["## Failure tables", "", ...parts].join("\n");

function check(answer, failureTables = "") {
  const stakes = answer === null ? "- Routine scale: small" : `- Moves money or ownership: ${answer}`;
  fs.writeFileSync(planPath, `# Plan\n\n## Stakes\n${stakes}\n\n${failureTables}\n## Pins\n\n${PINS}\n`);
  const run = spawnSync(process.execPath, [CONTRACT_CHECK, specPath, planPath], { encoding: "utf8" });
  return { status: run.status, ...JSON.parse(run.stdout) };
}

function assertRefused(result, ...named) {
  assert.equal(result.status, 1);
  assert.equal(result.ok, false);
  assert.equal(result.failure_table_problems.length, named.length, result.failure_table_problems.join("\n"));
  named.forEach(([call, row], i) => {
    assert.ok(result.failure_table_problems[i].includes(call), result.failure_table_problems[i]);
    assert.ok(result.failure_table_problems[i].includes(row), result.failure_table_problems[i]);
  });
}

function assertAccepted(result) {
  assert.deepEqual(result.failure_table_problems, []);
  assert.equal(result.ok, true);
  assert.equal(result.status, 0);
}

test("P-2.1 a money plan with a gap in a table is refused with the call and the row named", () => {
  assertAccepted(check("yes", section(table("Charge the card"))));
  const gaps = [
    ["lost", null],
    ["late", null],
    ["repeated", null],
    ["after a switch", null],
    ["lost", "| lost | yes | the retry returns the first charge | P-9.9 |"],
    ["late", "| late | yes | the late answer changes nothing | |"],
    ["repeated", "| repeated | yes | - | P-2.3 |"],
    ["after a switch", "| after a switch | no | - | - |"],
  ];
  for (const [row, line] of gaps) assertRefused(check("yes", section(table("Charge the card", { [row]: line }))), ["Charge the card", row]);
});

test("P-2.2 a money plan needs the section with a table or a None line with a reason", () => {
  for (const tables of ["", section()]) {
    const result = check("yes", tables);
    assert.equal(result.status, 1);
    assert.equal(result.failure_table_problems.length, 1);
    assert.match(result.failure_table_problems[0], /Failure tables/);
  }
  assertAccepted(check("yes", section("None: no outbound call, the work is one database transaction", "")));
});

test("P-2.3 a plan that moves no money, or does not say, gets the verdict it had before", () => {
  const incomplete = section(table("Charge the card", { late: null }));
  for (const answer of ["no", null]) {
    assertAccepted(check(answer));
    assertAccepted(check(answer, incomplete));
  }
});

test("P-2.4 every call is checked, also after one with a problem", () => {
  const second = table("Refund the card", { repeated: null });
  assertRefused(check("yes", section(table("Charge the card"), second)), ["Refund the card", "repeated"]);
  assertRefused(
    check("yes", section(table("Charge the card", { late: null }), second)),
    ["Charge the card", "late"],
    ["Refund the card", "repeated"],
  );
});

test("P-2.1 a placeholder as the whole expected result, reason or None reason is refused", () => {
  const call = "Charge the card";
  const places = [
    ["late", (text) => `| late | yes | ${text} | P-2.2 |`, "TBD", "the limit is still TBD by the provider"],
    ["after a switch", (text) => `| after a switch | no | - | ${text} |`, "n/a.", "N/A because the provider cannot change"],
  ];
  for (const [row, line, placeholder, sentence] of places) {
    assertAccepted(check("yes", section(table(call, { [row]: line(sentence) }))));
    assertRefused(check("yes", section(table(call, { [row]: line(placeholder) }))), [call, row]);
  }
  assertAccepted(check("yes", section("None: todo items stay local, no outbound call", "")));
  assertRefused(check("yes", section("None: Todo:", "")), ["Failure tables", "None: <reason>"]);
});

test("P-2.1 P-2.2 P-2.3 P-2.4 only what the plan itself shows counts", async (t) => {
  const pins = `\n## Pins\n\n${PINS}\n`;
  const call = "Charge the card";
  const bare = table(call).split("\n").slice(2).join("\n");
  const head = "## Stakes\n- Moves money or ownership: yes\n\n";
  const plan = (...parts) => `${head}${section(...parts)}${pins}`;
  const row = (id, line) => plan(table(call, { [id]: line }));
  const repeatedColumn = bare.split("\n").map((line, i) => `${line}${i === 0 ? " Pin or reason |" : i === 1 ? "---|" : " local |"}`);
  repeatedColumn[5] = "| after a switch | no | - | - | local |";
  const accepted = [];
  const undeclared = /names pin P-2\.1, which is not in ## Pins/;
  const notOneTable = /needs exactly one table/;
  const noReason = /no table and no "None: <reason>" line/;
  const declaredAs = (declaration) => `${head}${section(table(call))}\n## Pins\n\n${declaration}\n- P-2.2 returns 2\n- P-2.3 returns 3\n`;
  const withoutPinColumn = bare.split("\n").map((line) => `${line.split("|").slice(0, 4).join("|")}|`);
  const blankBesideNotes = [`### ${call}`, "", "| Case | Possible | Expected result | Pin or reason | Notes |", "|---|---|---|---|---|", "| lost | yes | | P-2.1 | local |", ROWS.late, ROWS.repeated, ROWS["after a switch"]];
  const rows = [
    ["P-2.1 a pin cell holds whole pin ids", row("lost", "| lost | yes | one charge | P-2.1_old |"), /row "lost": has "P-2\.1_old" in the pin cell/],
    ["P-2.1 a pin in a nested list is not declared", `${head}${section(table(call))}\n## Pins\n\n- An earlier plan:\n  - P-2.1 returns 1\n- P-2.2 returns 2\n- P-2.3 returns 3\n`, undeclared],
    ["P-2.1 a pin after the next heading is not declared", `${head}${section(table(call))}\n## Pins\n\nAppendix\n========\n\n${PINS}\n`, undeclared],
    ["P-2.1 a pin in a lazy quote line is not declared", declaredAs("> An earlier plan:\nP-2.1 returns 1"), undeclared],
    ["P-2.1 a pin in inline code is not declared", declaredAs("`P-2.1 returns 1`"), undeclared],
    ["P-2.1 a pin inside a multi-line code span is not declared", declaredAs("Earlier draft: `\nP-2.1 returns 1\n`"), undeclared],
    ["P-2.1 a pin inside a multi-line comment is not declared", declaredAs("Earlier draft: <!--\nP-2.1 returns 1\n-->"), undeclared],
    ["P-2.1 a table without the pin column is refused", plan(`### ${call}`, "", ...withoutPinColumn), notOneTable],
    ["P-2.1 a number in an impossible row is no reason", row("repeated", "| repeated | no | - | 123 |"), /row "repeated": is not possible but gives no reason/],
    ["P-2.1 text in another column fills no blank cell", plan(...blankBesideNotes), notOneTable],
    ["P-2.1 a comment is no pin", row("lost", "| lost | yes | one charge | <!-- P-2.1 --> |"), /row "lost": the pin or reason cell needs plain text/],
    ["P-2.1 a comment is no reason", row("repeated", "| repeated | no | - | <!-- TODO --> |"), /row "repeated": the pin or reason cell needs plain text/],
    ["P-2.2 a None line in inline code is an example", plan("`None: the work is one database transaction`"), noReason],
    ["P-2.2 a None reason may be inline code", plan("None: `one database transaction`"), accepted],
    ["P-2.3 inline code alone is no Stakes answer", "## Stakes\n\n`Moves money or ownership: yes`\n", accepted],
    ["P-2.3 a line inside a comment is no Stakes answer", "## Stakes\n\nEarlier draft: <!--\nMoves money or ownership: yes\n-->\n", accepted],
    ["P-2.3 a link label is no Stakes answer", "## Stakes\n\n[Moves money or ownership: yes](history.md)\n", accepted],
    ["P-2.3 image text is no Stakes answer", "## Stakes\n\n![Moves money or ownership: yes](history.png)\n", accepted],
    ["P-2.3 a line in the next section is no Stakes answer", "## Stakes\n\n- Routine scale: small\n\n## History\n\n- Moves money or ownership: yes\n", accepted],
    ["P-2.3 a quoted line is no Stakes answer", "## Stakes\n\n> Moves money or ownership: yes\n", accepted],
    ["P-2.3 inline code is no Stakes answer", "## Stakes\n\n- Moves money or ownership: no\n\n`Moves money or ownership: yes`\n", accepted],
    ["P-2.3 a line inside a code span is no Stakes answer", "## Stakes\n\nEarlier draft: `\nMoves money or ownership: yes\n`\n", accepted],
    ["P-2.3 a line that continues another list item is no Stakes answer", "## Stakes\n\n- An earlier draft:\n  Moves money or ownership: yes\n", accepted],
    ["P-2.2 a bold Stakes heading is read", "## **Stakes**\n- Moves money or ownership: yes\n", /no ## Failure tables section/],
    ["P-2.1 a table inside a list item is an example", plan(`### ${call}`, "", "- Example only:", "", bare.replace(/^/gm, "  ")), notOneTable],
    ["P-2.1 a call has one table", plan(table(call), bare), notOneTable],
    ["P-2.1 a repeated column hides no blank cell", plan(`### ${call}`, "", ...repeatedColumn), notOneTable],
    ["P-2.1 a pin is no reason", row("after a switch", "| after a switch | no | - | P-2.1 |"), /row "after a switch": is not possible but gives no reason/],
    ["P-2.1 a number is no reason", plan("None: 123"), noReason],
    ["P-2.1 a comment is no expected result", row("lost", "| lost | yes | <!-- TODO --> | P-2.1 |"), /row "lost": the expected result cell needs plain text/],
    ["P-2.2 a comment is no None reason", plan("None: <!-- TODO -->"), /"None:" line needs plain text/],
    ["P-2.2 the None reason stands on its line", plan("None: `\none database transaction`"), noReason],
    ["P-2.2 a None line in a list is an example", plan("- Example only:", "  - None: the work is one database transaction"), noReason],
    ["P-2.2 a None line beside a call contradicts it", plan(table(call), "None: the work is one database transaction"), /stands beside calls/],
    ["P-2.4 a table without a call heading is refused", plan(bare, "", table(call)), /a table has no ### call heading/],
    ["P-2.4 an empty heading names no call", plan("###", "", bare), /names no call/],
    ["P-2.4 a comment names no call", plan("### <!-- add call name -->", "", bare), /the call name needs plain text/],
    ["P-2.4 one call has one heading, however it is formatted", plan(table(call), table(`**${call}**`)), /more than one ### heading/],
    ["P-2.4 a second Failure tables section hides no call", plan("None: the work is one database transaction", "", "## Failure **tables**", "", table("Refund the card", { repeated: null })), /"Refund the card", row "repeated": missing/],
  ];
  for (const [name, text, problem] of rows) {
    await t.test(name, () => {
      const problems = failureTableProblems(text);
      if (problem === accepted) assert.deepEqual(problems, []);
      else assert.match(problems.join("\n"), problem);
    });
  }
});
