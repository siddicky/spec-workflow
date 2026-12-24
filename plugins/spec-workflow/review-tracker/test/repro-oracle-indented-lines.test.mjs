import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";
import { contractPlanText } from "./helpers/contract-fixture.mjs";

const fields =
  "reference step 2; files `src/ref/price.mjs`, `test/oracle/price.oracle.mjs`; corpus `test/oracle/corpus/price/`; interface price(order)";

const cases = [
  ["four-space bullet", `    - **AC-4**: ${fields}`],
  ["tab-indented numbered item", `\t1. AC-4: ${fields}`],
  ["four-space bare AC", `    **AC-4**: ${fields}`],
  ["indented blockquoted bullet", `>     - **AC-4**: ${fields}`],
];

test("malformed oracle declarations outside a fence remain plan problems after indentation", async (t) => {
  for (const [label, line] of cases) {
    await t.test(label, () => {
      const plan = contractPlanText({
        steps: [
          { n: 2, files: ["src/ref/price.mjs", "test/oracle/price.oracle.mjs"] },
          { n: 3, files: ["src/price.mjs"], depends: [2] },
        ],
        acs: [{ ac: "AC-4", step: 3, cmd: "node test/oracle/price.oracle.mjs" }],
        extra: `## Reference oracles\n\n${line}`,
      });
      const parsed = parsePlan(plan, process.env.PATH, process.cwd());

      assert.deepEqual(parsed.referenceOracles, []);
      assert.deepEqual(parsed.problems.filter((p) => p.startsWith("reference oracle")), [
        `reference oracle section: cannot read "${line.trim()}": write \`- AC-<n>: reference step <N>; files ...; corpus ...; interface ...\``,
      ]);
    });
  }
});
