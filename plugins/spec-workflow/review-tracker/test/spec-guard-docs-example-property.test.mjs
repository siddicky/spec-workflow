import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the guard checkout example supplies the operator-approved property file", () => {
  const method = readFileSync(new URL("../../skills/spec-guard/property-checks.md", import.meta.url), "utf8");
  const example = method.slice(method.indexOf("## Example:"));
  const property = /^`Property\.md`[^\n]*\n\s*```[^\n]*\n([\s\S]*?)^```/m.exec(example)?.[1];

  assert.ok(property, "the worked example needs Property.md or its model is blocked before TLC starts");
  const lines = property.split("\n").map((line) => line.trim()).filter(Boolean);
  assert.ok(lines.some((line) => !line.startsWith("#") && !/^[A-Z][A-Za-z_-]*:/.test(line)), "agreed rule sentence");
  assert.match(property, /^Bounds:[ \t]+\S/m);
  assert.match(property, /^Assumptions:[ \t]+\S/m);
  assert.match(property, /^Rules:[ \t]+AtMostOneCharge[ \t]*$/m);
});
