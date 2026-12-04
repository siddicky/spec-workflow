import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("P-9.1 rejects starting verification before the operator's Go", () => {
  const program = `
    import fs from "node:fs";
    import assert from "node:assert/strict";
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      const text = read.call(this, file, ...args);
      if (!String(file).endsWith("/skills/spec-environment/SKILL.md")) return text;
      const original = "when spec-flow starts it after the operator's Go";
      assert.ok(text.includes(original), "the mutation target must exist");
      return text.replace(original, "when spec-flow starts it before the operator's Go");
    };
    await import("./plugins/spec-workflow/review-tracker/test/verification-map-skill-text.test.mjs");
  `;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    "--test-reporter=tap", "--input-type=module", "--eval", program,
  ], { encoding: "utf8", env });

  assert.ifError(result.error);
  assert.match(result.stdout, /^not ok \d+ - P-9\.1\b/m, result.stdout + result.stderr);
});
