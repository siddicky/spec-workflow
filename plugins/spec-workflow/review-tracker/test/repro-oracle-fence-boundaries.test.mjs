import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";
import { contractPlanText } from "./helpers/contract-fixture.mjs";

const files = ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"];
const fields = "reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; interface price(order)";
const oracleProblems = (parsed) => parsed.problems.filter((problem) => problem.startsWith("reference oracle"));
const cannotRead = (line) =>
  `reference oracle section: cannot read "${line}": write \`- AC-<n>: reference step <N>; files ...; corpus ...; interface ...\``;

function parse(lines) {
  return parsePlan(contractPlanText({
    steps: [{ n: 2, files }, { n: 3, files: ["src/price.mjs"], depends: [2] }],
    acs: [{ ac: "AC-4", step: 3, cmd: "node test/oracle/price.oracle.mjs" }],
    extra: lines.join("\n"),
  }), process.env.PATH, process.cwd());
}

const entry = { ac: "AC-4", step: 2, files, corpus: "test/oracle/corpus/price/", min_cases: 100, interface: "price(order)" };
const earlierSection = [
  "## Background", "", "-     A background example.", "An explanatory sentence.",
  "   ~~~text", "Example output.", "   ~~~", "",
];

test("oracle parsing preserves the plan’s actual fence boundaries", async (t) => {
  await t.test("a closed fence in an earlier section does not hide a valid oracle", () => {
    const parsed = parse([...earlierSection, "## Reference oracles", "", `- AC-4: ${fields}`]);
    assert.deepEqual(parsed.referenceOracles, [entry]);
    assert.deepEqual(oracleProblems(parsed), []);
  });

  await t.test("a closed fence in an earlier section does not hide a malformed oracle", () => {
    const malformed = `- **AC-4**: ${fields}`;
    const parsed = parse([...earlierSection, "## Reference oracles", "", malformed]);
    assert.deepEqual(parsed.referenceOracles, []);
    assert.deepEqual(oracleProblems(parsed), [cannotRead(malformed)]);
  });

  await t.test("a fenced example in the oracle section stays hidden", () => {
    const parsed = parse([
      "## Reference oracles", "", `-     AC-4: ${fields}`, "An explanatory sentence.",
      "   ~~~text", "- **AC-9**: example output", "   ~~~",
    ]);
    assert.deepEqual(parsed.referenceOracles, [entry]);
    assert.deepEqual(oracleProblems(parsed), []);
  });

  await t.test("reparsing an indented line does not manufacture a fence", () => {
    const malformed = `**AC-4**: ${fields}`;
    const parsed = parse([
      "## Reference oracles", "", `-     AC-4: ${fields}`, "An explanatory sentence.",
      "    ~~~text", `  ${malformed}`, "    ~~~",
    ]);
    assert.deepEqual(parsed.referenceOracles, [entry]);
    assert.deepEqual(oracleProblems(parsed), [cannotRead(malformed)]);
  });
});
