import assert from "node:assert/strict";
import test from "node:test";
import { classifyRun } from "../server/repro-evidence.mjs";

const file = "/t/ProbeTest.php";

test("P-3.2 a failed PHPUnit setUp never proves the test body failed", async (t) => {
  const cases = [
    ["two one-line methods share the trace line", 4, [
      "    protected function setUp(): void { self::assertTrue(false, 'database is down'); } public function testBody(): void { self::assertTrue(true); }",
    ]],
    ["the setup parameter list starts on the next line", 6, [
      "    public function testBody(): void { self::assertTrue(true); }",
      "    protected function setUp",
      "    (): void { self::assertTrue(false, 'database is down'); }",
    ]],
    ["the setup declaration uses an uppercase PHP keyword", 6, [
      "    public function testBody(): void { self::assertTrue(true); }",
      "    protected FUNCTION setUp(): void",
      "    { self::assertTrue(false, 'database is down'); }",
    ]],
    ["the setup contains an anonymous class with a same-named method", 8, [
      "    public function testBody(): void { self::assertTrue(true); }",
      "    protected function setUp(): void",
      "    {",
      "        $client = new class { public function testBody(): bool { return true; } };",
      "        self::assertTrue(false, 'database is down');",
      "    }",
    ]],
  ];
  for (const [name, frame, methods] of cases) {
    await t.test(name, () => {
      const source = ["<?php", "final class ProbeTest extends PHPUnit\\Framework\\TestCase", "{", ...methods, "}"].join("\n");
      // Captured from PHPUnit 9.6.39 with the file path normalized.
      const text = [
        "There was 1 failure:",
        "",
        "1) ProbeTest::testBody",
        "database is down",
        "Failed asserting that false is true.",
        "",
        `${file}:${frame}`,
        "",
        "FAILURES!",
        "Tests: 1, Assertions: 1, Failures: 1.",
      ].join("\n");
      const result = classifyRun({ cmd: "phpunit ProbeTest.php", phase: "validate", exit: 1, text, file, source });
      assert.deepEqual([result.class, result.executed], ["unresolved", 0]);
    });
  }
});
