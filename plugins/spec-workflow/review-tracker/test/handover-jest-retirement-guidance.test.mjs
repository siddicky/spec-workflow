import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
const release = readme.split("\n## 0.46.1 ")[1]?.split("\n## ")[0] ?? "";
const retirement = release.split("\n").find((line) => line.includes("`disposition_repro`")) ?? "";

test("the upgrade note names the current revision and decision fields", () => {
  for (const field of ["expected_revision", "reason", "decision_ref"]) {
    assert.ok(retirement.includes(`\`${field}\``), `retirement guidance omits ${field}`);
  }
  assert.match(retirement, /\b(?:current|latest|fresh)\b/);
});

test("the finished-result exception identifies the lane's recorded running status", () => {
  const exception = retirement.match(/[^.]*usable result[^.]*/i)?.[0] ?? "";
  assert.match(exception, /`running`/);
});
