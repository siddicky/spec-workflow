import assert from "node:assert/strict";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";

const tap = "TAP version 13\nok 1 - works\n1..1\n# tests 1\n# pass 1\n# fail 0\n";
const check = { cmd: "npm test", check_kind: "behavioral_test" };
const reason = "runner reported a test failure despite the command exiting zero";
const decision = (line = "") => {
  const { acceptance_valid, acceptance_reason } = checkResult(
    check, { exit: 0 }, { output: tap + line + "\n" },
  );
  return [acceptance_valid, acceptance_reason];
};

test("P-6.2 real failing summaries refuse an exit-zero check", async (t) => {
  assert.deepEqual(decision(), [true, undefined]);

  const phpunit = "There was 1 failure:";
  const mocha = "  1 failing";
  const pytest = "=================== 1 failed in 0.02s ===================";
  const doctest = "***Test Failed*** 1 failure.";
  const busted = "1 success / 1 failure / 0 errors / 0 pending : 0.1 seconds";
  const cases = [
    ["GNU Parallel --tag with an image name", "php:8\t", [phpunit, doctest]],
    ["GNU Parallel --tag with two job arguments", "api php:8\t", [phpunit, mocha, pytest]],
    ["Stern --timestamps with a standalone pod", "test runner 2025-12-27T09:00:00.123456789Z ", [phpunit, mocha, pytest]],
    ["Stern -A --timestamps with a standalone pod", "ci test runner 2025-12-27T09:00:00.123456789Z ", [phpunit, mocha, pytest]],
    ["Stern --timestamps=short", "test-abcde-x7k2p runner 12-27 09:00:00 ", [phpunit, mocha, pytest]],
    ["Stern -o raw --timestamps=short", "12-27 09:00:00 ", [phpunit, mocha, pytest]],
    ["Stern standalone pod without timestamps", "test runner ", [doctest]],
    ["Stern -A without timestamps", "ci test runner ", [doctest, busted]],
    ["util-linux logger -s with a PID", "<14>Dec 27 09:00:00 phpunit[123]: ", [phpunit]],
    ["util-linux logger RFC 3164 with a PID", "<14>Dec  7 09:00:00 builder phpunit[123]: ", [phpunit]],
    ["util-linux logger RFC 3164 with a capitalized hostname", "<14>Dec 27 09:00:00 Builder phpunit[123]: ", [phpunit]],
    ["util-linux logger RFC 5424 without PID or structured data", "<14>1 2025-12-27T09:00:00.123456Z builder phpunit - - - ", [phpunit]],
    ["util-linux logger RFC 5424", '<14>1 2025-12-27T09:00:00.123456+00:00 builder phpunit 123 - [timeQuality tzKnown="1" isSynced="0"] ', [phpunit]],
    ["Nx or Lerna streaming", "api: ", [doctest]],
    ["Turborepo single-package streaming", "test: ", [doctest]],
    ["Bun --filter in line mode", "api test: ", [doctest]],
    ["node-tap terminal report", "", ["     FAIL  t.mts 1 failed of 2 14ms"]],
  ];

  for (const [name, prefix, rows] of cases) {
    for (const row of rows) {
      await t.test("P-6.2 " + name + " / " + row.trim(), () => {
        assert.deepEqual(decision(prefix + row), [false, reason]);
      });
    }
  }
});
