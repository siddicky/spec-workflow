import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

// Each place the Project state approval gate is stated must be pinned by P-9.2 on its own:
// deleting either one must fail the pin.
const cases = [
  {
    name: "the Project state entity’s own approval-gate sentence",
    pattern: String.raw`/ ?The spec is not offered for approval while [^\n]+/`,
  },
  {
    name: "the later approval instruction",
    pattern: String.raw`/Check `+"`## Project state`"+String.raw` first: if it is empty[^\n]*?ask the round that settles it\. /`,
  },
];

for (const { name, pattern } of cases) {
  test(`P-9.2 rejects deletion of ${name}`, () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;

    const run = spawnSync(process.execPath, [
      "--test-reporter=tap",
      "--test-name-pattern=^P-9\\.2",
      "--input-type=module",
      "-e",
      String.raw`
        import assert from "node:assert/strict";
        import fs from "node:fs";

        const read = fs.readFileSync;
        fs.readFileSync = (file, ...args) => {
          const text = read(file, ...args);
          if (!String(file).endsWith("/spec-interview/SKILL.md")) return text;
          const sentence = text.match(${pattern});
          assert.ok(sentence, "the original approval-gate sentence exists");
          return text.replace(sentence[0], "");
        };

        await import("./plugins/spec-workflow/review-tracker/test/skill-text.test.mjs");
      `,
    ], { encoding: "utf8", env });

    assert.ifError(run.error);
    const output = run.stdout + run.stderr;
    assert.match(run.stdout, /# tests 1\b/, output);
    assert.match(run.stdout, /^not ok 1 - P-9\.2\b/m, output);
  });
}
