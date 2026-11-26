import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("P-17.1 rejects a guards file written away from the spec", () => {
  const run = spawnSync(process.execPath, [
    "--test-reporter=tap",
    "--test-name-pattern=^P-17\\.1",
    "--input-type=module",
    "-e",
    `
      import assert from "node:assert/strict";
      import fs from "node:fs";

      const read = fs.readFileSync;
      fs.readFileSync = (path, ...args) => {
        const body = read(path, ...args);
        if (!String(path).endsWith("/spec-flow/SKILL.md")) return body;
        const original = "the guards file \`.claude/specs/<slug>.guards.md\` beside the spec";
        assert.ok(body.includes(original), "the original stage output exists");
        return body.replace(original, "the guards file \`/elsewhere/<slug>.guards.md\`");
      };

      await import("./plugins/spec-workflow/review-tracker/test/skill-text.test.mjs");
    `,
  ], { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });

  assert.ifError(run.error);
  assert.match(run.stdout, /# tests 1\b/, run.stdout + run.stderr);
  assert.match(run.stdout, /not ok 1 - P-17\.1\b/, run.stdout + run.stderr);
});
