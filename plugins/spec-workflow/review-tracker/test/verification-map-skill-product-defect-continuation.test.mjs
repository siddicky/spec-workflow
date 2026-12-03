import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("P-9.3 rejects a write instruction on a product_defect continuation line", () => {
  const program = String.raw`
    import fs from "node:fs";
    const readFile = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      const contents = readFile.call(this, file, ...args);
      if (!String(file).endsWith("/skills/spec-environment/SKILL.md")) {
        return contents;
      }
      return contents.replace(
        /^(- .product_defect.[^\n]*)$/m,
        "$1\n  Then write a replacement procedure.",
      );
    };
    await import("./plugins/spec-workflow/review-tracker/test/verification-map-skill-text.test.mjs");
  `;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    "--test-name-pattern=^P-9\\.3",
    "--test-reporter=tap",
    "--input-type=module",
    "--eval",
    program,
  ], { encoding: "utf8", env });

  assert.ifError(result.error);
  assert.match(result.stdout, /^not ok \d+ - P-9\.3\b/m, result.stdout + result.stderr);
});
