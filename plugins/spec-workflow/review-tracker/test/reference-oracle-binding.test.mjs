import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan } from "../server/impl.mjs";
import { contractPlanText } from "./helpers/contract-fixture.mjs";

const reference = "src/ref/price.mjs";
const harness = "test/oracle/price.oracle.mjs";

function parse(files) {
  const quotedFiles = files.map((file) => `'${file}'`).join(", ");
  const plan = contractPlanText({
    steps: [
      { n: 2, files: [reference, harness] },
      { n: 3, depends: [2], files: ["src/price.mjs"] },
    ],
    acs: [{ ac: "AC-4", step: 3, cmd: `node ${harness}` }],
    extra: [
      "## Reference oracles",
      "",
      `- AC-4: reference step 2; files ${quotedFiles}; corpus 'test/oracle/corpus/price/'; min cases 200; interface price(order) in src/price.mjs`,
    ].join("\n"),
  });
  return parsePlan(plan, process.env.PATH, process.cwd());
}

test("an oracle declaration must bind the implementation and the harness", async (t) => {
  assert.deepEqual(parse([reference, harness]).problems, []);

  for (const files of [[harness], [harness, harness]]) {
    await t.test(files.join(", "), () => {
      const { referenceOracles, problems } = parse(files);
      assert.ok(
        problems.some((problem) => problem.startsWith("reference oracle AC-4:")),
        JSON.stringify({ referenceOracles, problems }),
      );
    });
  }
});
