import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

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

const table = (call, changes = {}) =>
  [`### ${call}`, "", "| Case | Possible | Expected result | Pin or reason |", "|---|---|---|---|", ...Object.values({ ...ROWS, ...changes }).filter(Boolean), ""].join("\n");

const section = (...parts) => ["## Failure tables", "", ...parts].join("\n");

function check(answer, failureTables = "") {
  const stakes = answer === null ? "- Routine scale: small" : `- Moves money or ownership: ${answer}`;
  const pins = [1, 2, 3].map((n) => `- P-2.${n} returns ${n}\n  no twin: an example`).join("\n");
  fs.writeFileSync(planPath, `# Plan\n\n## Stakes\n${stakes}\n\n${failureTables}\n## Pins\n\n${pins}\n`);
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
