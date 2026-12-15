import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

const cmd = "node --test tests/repro.test.mjs";
const classify = (input) =>
  classifyRun({ phase: "validate", cmd, monotonicGate: true, ...input });

for (const title of ["handles hookFailed", "describes failureType: metadata"]) {
  test(title, () => {
    const report = `TAP version 13
# Subtest: ${title}
ok 1 - ${title} # SKIP
1..1
# tests 1
# pass 0
# fail 0
# cancelled 0
# skipped 1
`;
    assert.equal(classify({ exit: 0, report }).unresolved_kind, "test_shape");
  });
}

test("a deselected file has a preliminary zero plan and a final file entry", () => {
  const report = `TAP version 13
1..0
# Subtest: tests/repro.test.mjs
ok 1 - tests/repro.test.mjs
  ---
  type: 'file'
  ...
1..1
# tests 1
# pass 1
# fail 0
# cancelled 0
`;
  assert.equal(classify({ exit: 0, text: report, report }).unresolved_kind, "test_shape");
});
