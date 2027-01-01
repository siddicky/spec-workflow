import { after, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { reachableTests } from "../server/reachability.mjs";
import { initGitRepo, setupTestEnv } from "./helpers/env.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-reachability-inventory-");

const { dir } = initGitRepo(path.join(env.root, "repo"), {
  "package.json": "{}",
  "src/cart.mjs": "export const cart = 1;\n",
  "src/total.mjs": 'export { cart } from "./cart.mjs";\n',
  "test/cart.test.mjs": 'import "../src/cart.mjs";\n',
  "test/fixtures/sample.test.mjs": 'import "../../src/cart.mjs";\n',
  "test/fixtures/cart.test.json": "{}",
  ".claude/specs/evidence/demo.test.mjs": 'import "../../../src/total.mjs";\n',
  "checks/custom.mjs": "",
  "rust/Cargo.toml": '[package]\nname = "inventory"\nversion = "0.1.0"\n',
  "rust/src/lib.rs": "",
  "rust/tests/suite.rs": "mod cart;\nmod guide;\nmod normal;\nmod support;\n",
  "rust/tests/cart/mod.rs": "#[ test ]\nfn cart() {}\n",
  "rust/tests/guide/mod.rs": 'pub const EXAMPLE: &str = "#[test]";\n',
  "rust/tests/normal/mod.rs": "#[test]\nfn total() {}\n",
  "rust/tests/support/mod.rs": "// #[test]\npub fn helper() {}\n",
});

const realTests = [
  "rust/tests/cart/mod.rs",
  "rust/tests/normal/mod.rs",
  "rust/tests/suite.rs",
  "test/cart.test.mjs",
];

const cases = [
  {
    name: "manifest fallback lists only tests",
    changed: "package.json",
    testGlobs: [],
    fallback: true,
    tests: realTests,
    direct: [],
  },
  {
    name: "a plan glob adds its custom check",
    changed: "package.json",
    testGlobs: ["checks/*.mjs"],
    fallback: true,
    tests: ["checks/custom.mjs", ...realTests],
    direct: [],
  },
  {
    name: "a source change does not list direct fixtures or transitive archived examples",
    changed: "src/cart.mjs",
    testGlobs: [],
    fallback: false,
    tests: ["test/cart.test.mjs"],
    direct: ["test/cart.test.mjs"],
  },
];

for (const { name, changed, testGlobs, fallback, tests, direct } of cases) {
  test(`P-5.3 ${name}`, () => {
    const result = reachableTests({ repo: dir, changedFiles: [changed], testGlobs });
    assert.deepEqual(
      {
        fallback: result.fallback_all,
        tests: result.tests,
        direct: result.direct,
        transitive: result.transitive,
      },
      { fallback, tests, direct, transitive: [] },
    );
  });
}
