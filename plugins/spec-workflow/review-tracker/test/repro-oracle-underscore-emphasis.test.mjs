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

test("a bare declaration wrapped in Markdown underscore emphasis is refused", async (t) => {
  for (const marker of ["_", "__"]) {
    await t.test(marker, () => {
      const line = `${marker}AC-4${marker}: ${fields}`;
      const parsed = parse(["## Reference oracles", "", line]);
      assert.deepEqual(parsed.referenceOracles, []);
      assert.deepEqual(oracleProblems(parsed), [cannotRead(line)]);
    });
  }
});
