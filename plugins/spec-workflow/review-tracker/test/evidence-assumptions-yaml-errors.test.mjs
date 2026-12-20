import assert from "node:assert/strict";
import test from "node:test";
import { parseSpecAssumptions } from "../server/contract.mjs";

const unresolved = /(?:A-1|assumptions block).*unresolved alias.*missing/i;
const cases = [
  ["claim alias", "A-1: {claim: *missing}", unresolved],
  ["check alias", "A-1: {claim: x, check: *missing}", unresolved],
  ["entry alias", "A-1: *missing", unresolved],
  ["id alias", "*missing : {claim: x}", unresolved],
  ["field name alias", "A-1: {claim: x, *missing : y}", unresolved],
  ["alias inside a collection key", "[*missing]: {claim: x}", /unresolved alias.*missing|bad assumption id/i],
  ["cyclic collection as an id", "&key [*key]: {claim: x}", /bad assumption id/i],
  ["cyclic collection as a field name", "A-1: {claim: x, &key [*key]: y}", /A-1: unknown key/i],
  ["duplicate id with another invalid key", "A-1: {claim: x}\nA-1: {claim: y}\n[*missing]: {claim: z}", /invalid YAML/i],
];

for (const [name, body, diagnostic] of cases) {
  test(`registry reports ${name} as a problem`, () => {
    const spec = ["## Assumptions", "~~~assumptions", body, "~~~", ""].join("\n");
    const result = parseSpecAssumptions(spec);
    assert.deepEqual(result.assumptions, {});
    assert.ok(
      result.problems.some((problem) => diagnostic.test(problem)),
      JSON.stringify(result.problems),
    );
  });
}
