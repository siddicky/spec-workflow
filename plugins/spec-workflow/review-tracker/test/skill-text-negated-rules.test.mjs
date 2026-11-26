import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const pinFile = fileURLToPath(new URL("./skill-text.test.mjs", import.meta.url));
const cases = [
  {
    pin: "P-9.2",
    skill: "spec-interview",
    edits: [
      ['is empty, "None", or still Unknown', "is not empty"],
      [
        'Check `## Project state` first: if it is empty, "None" or has an Unknown entity behind it, do not offer the spec for approval; ask the round that settles it. ',
        "",
      ],
    ],
  },
  {
    pin: "P-17.1",
    skill: "spec-flow",
    edits: [
      ["a build closed `complete` and", "a build that has not closed `complete` and"],
    ],
  },
  {
    pin: "P-17.2",
    skill: "spec-flow",
    edits: [["and offer stage 4:", "and never offer stage 4:"]],
  },
];

for (const { pin, skill, edits } of cases) {
  test(`${pin} rejects the reversed skill rule`, () => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const pattern = pin.replace(".", "\\.");
    const run = spawnSync(process.execPath, [
      "--test-reporter=tap",
      `--test-name-pattern=^${pattern}`,
      "--input-type=module",
      "-e",
      `
        import assert from "node:assert/strict";
        import fs from "node:fs";
        import { pathToFileURL } from "node:url";

        const read = fs.readFileSync;
        fs.readFileSync = (file, ...args) => {
          let body = read(file, ...args);
          if (!String(file).endsWith(${JSON.stringify(`/${skill}/SKILL.md`)})) return body;
          for (const [original, replacement] of ${JSON.stringify(edits)}) {
            assert.ok(body.includes(original), "the original rule exists");
            body = body.replace(original, replacement);
          }
          return body;
        };
        await import(pathToFileURL(${JSON.stringify(pinFile)}).href);
      `,
    ], { encoding: "utf8", env });

    assert.ifError(run.error);
    const output = run.stdout + run.stderr;
    assert.match(run.stdout, /# tests 1\b/, output);
    assert.match(run.stdout, new RegExp(`^not ok 1 - ${pattern}\\b`, "m"), output);
  });
}
