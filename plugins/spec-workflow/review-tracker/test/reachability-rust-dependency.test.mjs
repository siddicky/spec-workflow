import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cleanChildEnv, initGitRepo, TRACKER_ROOT } from "./helpers/env.mjs";

const root = fs.mkdtempSync(path.join(process.cwd(), ".reachable-rust-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const ownTest = "src/lib.rs";
const dependencyTest = "vendor/price-dep/src/lib.rs";
const { dir } = initGitRepo(path.join(root, "repo"), {
  "Cargo.toml": [
    "[package]",
    'name = "cart"',
    'version = "0.1.0"',
    'edition = "2021"',
    "[workspace]",
    'exclude = ["vendor/price-dep"]',
    "[dependencies]",
    'price-dep = "0.1"',
    "[patch.crates-io]",
    'price-dep = { path = "vendor/price-dep" }',
    "",
  ].join("\n"),
  [ownTest]: [
    "#[cfg(test)]",
    "mod tests {",
    "    #[test]",
    "    fn cart_price() { assert_eq!(price_dep::price(), 1); }",
    "}",
    "",
  ].join("\n"),
  "vendor/price-dep/Cargo.toml": [
    "[package]",
    'name = "price-dep"',
    'version = "0.1.0"',
    'edition = "2021"',
    "",
  ].join("\n"),
  [dependencyTest]: [
    "pub fn price() -> u32 { 1 }",
    "#[test]",
    "fn dependency_price() { assert_eq!(price(), 1); }",
    "",
  ].join("\n"),
});

function listedFor(changed) {
  const result = spawnSync(
    process.execPath,
    [path.join(TRACKER_ROOT, "bin/reachable-tests.mjs"), "--repo", dir, "--changed", changed, "--json"],
    { encoding: "utf8", env: cleanChildEnv() },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("manifest fallback lists the workspace test without the dependency test", () => {
  const result = listedFor("Cargo.toml");
  assert.equal(result.fallback_all, true);
  assert.match(result.fallback_reason, /manifest/);
  assert.deepEqual(result.tests, [ownTest]);
});

test("a changed dependency source file is absent from the test list", () => {
  assert.ok(!listedFor(dependencyTest).tests.includes(dependencyTest));
});
