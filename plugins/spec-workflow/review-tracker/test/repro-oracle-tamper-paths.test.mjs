import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePlan, tamperFailures } from "../server/impl.mjs";
import { referenceDigests } from "../bin/wave-merge.mjs";
import { contractPlanText } from "./helpers/contract-fixture.mjs";

const reference = "plugins/spec-workflow/review-tracker/server/reference-oracle.mjs";
const harness = "plugins/spec-workflow/review-tracker/test/reference-oracle-runner.test.mjs";
const corpus = "test/oracle/corpus/price/";
const c1 = `${corpus}c1.json`;

function entry(ref, dir) {
  const parsed = parsePlan(contractPlanText({
    steps: [
      { n: 2, files: [ref, harness] },
      { n: 3, files: ["src/price.mjs"], depends: [2] },
    ],
    acs: [{ ac: "AC-4", step: 3, cmd: `node ${harness}` }],
    extra: [
      "## Reference oracles", "",
      `- AC-4: reference step 2; files \`${ref}\`, \`${harness}\`; corpus \`${dir}\`; interface price(order)`,
    ].join("\n"),
  }), process.env.PATH, process.cwd());
  assert.deepEqual(parsed.problems, []);
  return parsed.referenceOracles[0];
}

for (const dir of [`./${corpus}`, "test/oracle/./corpus/price/", "test/oracle/corpus//price/"]) {
  test(`corpus spelling ${dir} still rejects a rewrite`, () => {
    const { ac, corpus: declared } = entry(reference, dir);
    const failures = tamperFailures({ changed_files: [{ path: c1, status: "M" }] },
      {}, [], [], [], { corpus: [{ ac, dir: declared }] });
    assert.deepEqual(failures.map(({ exit, path, reason }) => ({ exit, path, reason })), [{
      exit: "corpus-append-only", path: c1, reason: `corpus file ${c1} is append-only`,
    }]);
  });
}

for (const ref of [reference.replace("/server/", "/server/./"), reference.replace("/server/", "/server//")]) {
  test(`frozen path spelling ${ref} still rejects an edit`, () => {
    const oracle = entry(ref, corpus);
    const { files, digest } = referenceDigests(process.cwd(), "HEAD", [oracle])[oracle.ac];
    assert.equal(typeof digest, "string");
    const frozen = Object.fromEntries(files.map(({ path }) => [path, oracle.ac]));
    const failures = tamperFailures({ changed_files: [{ path: reference, status: "M" }] },
      {}, [], [], [], { frozen });
    assert.deepEqual(failures.map(({ exit, path, reason }) => ({ exit, path, reason })), [{
      exit: "frozen-reference", path: reference, reason: `frozen reference ${reference}`,
    }]);
  });
}
