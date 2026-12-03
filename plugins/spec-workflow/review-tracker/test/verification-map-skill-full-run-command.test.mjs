import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("P-9.5 rejects shortened verification run commands", () => {
  const program = String.raw`
    import fs from "node:fs";
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      const contents = read.call(this, file, ...args);
      if (!String(file).endsWith("/skills/spec-environment/SKILL.md")) return contents;
      return contents.replaceAll(
        /node \$\{CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/review-tracker\/bin\/(?=verify-map\.mjs run)/g,
        "",
      );
    };
    await import("./plugins/spec-workflow/review-tracker/test/verification-map-skill-text.test.mjs");
  `;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [
    "--test-reporter=tap", "--input-type=module", "--eval", program,
  ], { encoding: "utf8", env });
  assert.ifError(result.error);
  assert.match(result.stdout, /^not ok \d+ - P-9\.5\b/m, result.stdout + result.stderr);
});
