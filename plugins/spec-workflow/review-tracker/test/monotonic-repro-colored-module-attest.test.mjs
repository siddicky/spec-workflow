import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyRun } from "../server/repro-evidence.mjs";

const report = `TAP version 13
ok 1 - disabled # SKIP
1..1
# tests 1
# pass 0
# fail 0
# cancelled 0
# skipped 1
`;

const cases = [
  ["CommonJS", "\x1b[31mError: Cannot find module 'fixture-dependency'\x1b[0m"],
  ["ESM", "\x1b[31mError [ERR_MODULE_NOT_FOUND]: Cannot find package 'fixture-dependency'\x1b[0m"],
];

for (const [name, text] of cases) {
  test(name, () => {
    const result = classifyRun({
      phase: "validate",
      cmd: "node --test tests/repro.test.mjs",
      exit: 1,
      text,
      report,
      monotonicGate: true,
    });
    assert.equal(result.class, "unresolved");
    assert.equal(result.unresolved_kind, "infra");
  });
}
