import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the tracker README gives a usable claims-file example", () => {
  const readme = readFileSync("plugins/spec-workflow/review-tracker/README.md", "utf8");
  const example = readme.match(/^\s*- \*\*Claims\.\*\*[^\n]*`(\{[^\x60]*"claims"[^\x60]*\})`/m)?.[1];
  assert.ok(example, "the tracker README should show an object with a claims array");
  const { claims } = JSON.parse(example);
  assert.ok(Array.isArray(claims) && claims.length > 0);
  for (const field of ["file", "change", "reason"]) {
    assert.equal(typeof claims[0][field], "string", field);
    assert.ok(claims[0][field].trim(), field);
  }
});
