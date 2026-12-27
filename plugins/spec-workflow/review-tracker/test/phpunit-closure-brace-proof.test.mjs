import assert from "node:assert/strict";
import test from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

test("P-3.2 a PHPUnit cleanup failure supplies no proof of a failing body", async (t) => {
  const file = "/t/CleanupTest.php";
  const cases = [
    ["a closing brace inside a string in a block closure", [
      "        $this->cleanup = function () {",
      '            $endOfRecord = "}";',
      '            self::assertSame("}" . PHP_EOL, $endOfRecord);',
      "        };",
    ]],
    ["a semicolon inside a string in an arrow closure", [
      '        $delimiter = ";";',
      '        $this->cleanup = fn () => ";" === $delimiter',
      '            ? self::assertSame("}" . PHP_EOL, "}") : null;',
    ]],
  ];
  // Both real PHPUnit failures printed these frames, with the path normalized.
  const text = [
    "There was 1 failure:",
    "",
    "1) CleanupTest::testBody",
    "Failed asserting that two strings are identical.",
    "--- Expected",
    "+++ Actual",
    "@@ @@",
    "-'}",
    "-'",
    "+'}'",
    "",
    file + ":10",
    file + ":5",
    "",
    "FAILURES!",
    "Tests: 1, Assertions: 2, Failures: 1.",
  ].join("\n");
  for (const [name, cleanup] of cases) {
    await t.test(name, () => {
      const source = [
        "<?php",
        "final class CleanupTest extends PHPUnit\\Framework\\TestCase {",
        "    private $cleanup;",
        "    protected function tearDown() {",
        "        ($this->cleanup)();",
        "    }",
        "    public function testBody() {",
        ...cleanup,
        "        self::assertTrue(true);",
        "    }",
        "}",
      ].join("\n");
      const result = classifyRun({ phase: "validate", cmd: "vendor/bin/phpunit CleanupTest.php", exit: 1, text, file, source });
      assert.deepEqual([result.class, result.executed], ["unresolved", 0]);
    });
  }
});
