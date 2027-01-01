import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { reachableTests } from "../server/reachability.mjs";
import { initGitRepo } from "./helpers/env.mjs";

test("P-5.1 Rust grouped and test-gated imports name direct callers", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".reach-rust-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { dir } = initGitRepo(path.join(root, "repo"), {
    "Cargo.toml": '[package]\nname = "shop"\nversion = "0.1.0"\nedition = "2021"\n',
    "src/lib.rs": "pub mod cart;\npub mod total;\n",
    "src/cart.rs": "pub fn cart() {}\n",
    "src/total.rs": "pub fn total() {}\n",
    "tests/grouped.rs": "use shop::{cart::cart, total::total};\n#[test] fn check() { cart(); total(); }\n",
    "tests/gated.rs": "#[cfg(test)] mod unit { use shop::cart::cart; #[test] fn check() { cart(); } }\n",
  });
  const result = reachableTests({ repo: dir, changedFiles: ["src/cart.rs"] });
  const expected = ["tests/gated.rs", "tests/grouped.rs"];
  assert.deepEqual(
    { tests: result.tests, direct: result.direct, transitive: result.transitive },
    { tests: expected, direct: expected, transitive: [] },
  );
});
