// server/test-paths.mjs: plan globs (protected paths, test paths) are picomatch globs plus two local rules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { globToRe, isTestPath } from "../server/test-paths.mjs";

const m = (g, p) => globToRe(g).test(p);

test("braces and brackets match (they were literal text before)", () => {
  assert.ok(m("src/**/*.{ts,tsx}", "src/a/b.tsx"));
  assert.ok(m("src/**/*.{ts,tsx}", "src/b.ts"));
  assert.ok(!m("src/**/*.{ts,tsx}", "src/b.js"));
  assert.ok(m("lib/[ab].js", "lib/a.js"));
  assert.ok(!m("lib/[ab].js", "lib/c.js"));
});

test("the existing rules are unchanged", () => {
  assert.ok(m("./docs/", "docs/x/y.md"), "leading ./ dropped, trailing / covers the tree");
  assert.ok(m("**/*.md", "README.md"));
  assert.ok(!m("a/*.js", "a/b/c.js"), "* stays in one segment");
  assert.ok(m("a/**/c.js", "a/c.js"), "**/ may be empty");
  assert.ok(m("a?.js", "ab.js"));
  assert.ok(m("*.env", ".env"), "dotfiles match");
  assert.ok(m("config/.secrets/*", "config/.secrets/k"));
});

test("plan test-path globs extend the conventions", () => {
  assert.ok(isTestPath("pkg/foo_test.go"));
  assert.ok(!isTestPath("checks/foo.yaml"));
  assert.ok(isTestPath("checks/foo.yaml", ["checks/*.{yml,yaml}"]));
});
