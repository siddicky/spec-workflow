import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readJUnit } from "../server/test-reports.mjs";

const fixture = readFileSync(new URL("./fixtures/junit/vitest.xml", import.meta.url), "utf8");

test("P-4.5 the unmodified report carries five test results", () => {
  assert.deepEqual(readJUnit(fixture).map(({ result }) => result), [
    "failed", "passed", "skipped", "failed", "failed",
  ]);
});

test("P-4.3 malformed JUnit text supplies no testcase evidence", async (t) => {
  const cases = [
    ["CDATA terminator in ordinary character data", fixture.replace("✓ fake passed", "]]>")],
    ["non-XML whitespace after the root", fixture + "\u00a0"],
  ];
  for (const [title, xml] of cases) {
    await t.test(title, () => assert.equal(readJUnit(xml), null));
  }
});
