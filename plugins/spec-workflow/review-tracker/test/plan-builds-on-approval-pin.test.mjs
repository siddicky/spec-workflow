import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("P-12.3 rejects disclosure in place of withholding approval", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  const run = spawnSync(process.execPath, [
    "--test-reporter=tap",
    "--test-name-pattern=^P-12\\.3",
    "--input-type=module",
    "-e",
    `
      import assert from "node:assert/strict";
      import fs from "node:fs";

      const read = fs.readFileSync;
      fs.readFileSync = (path, ...args) => {
        const body = read(path, ...args);
        if (!String(path).endsWith("/spec-ralplan/SKILL.md")) return body;
        const condition = "while the preview reports a";
        assert.ok(body.includes(condition), "the preview gate exists");
        return body.replace(
          condition,
          "until you have told the operator about the",
        );
      };

      await import("./plugins/spec-workflow/review-tracker/test/skill-text.test.mjs");
    `,
  ], { encoding: "utf8", env });

  assert.ifError(run.error);
  assert.match(run.stdout, /# tests 1\b/, run.stdout + run.stderr);
  assert.match(run.stdout, /not ok 1 - P-12\.3\b/, run.stdout + run.stderr);
});
