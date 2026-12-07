import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const guidanceFile = pathToFileURL(resolve(
  "plugins/spec-workflow/review-tracker/test/verification-guidance.test.mjs",
)).href;
await import(guidanceFile);

const preload = `
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  const [guidanceFile, fixture] = process.argv.slice(1);
  const skill = new URL("../../skills/spec-ralph/SKILL.md", guidanceFile).href;
  const readFile = fs.readFileSync;
  fs.readFileSync = (path, ...options) =>
    path instanceof URL && path.href === skill ? fixture : readFile(path, ...options);
  syncBuiltinESMExports();
  await import(guidanceFile);
`;

test("a fenced example inside a blockquote cannot supply the blocked disposition", () => {
  const requiredProse = [
    "A `ready` item means there is nothing to do.",
    "For a `baseline-captured` item there is nothing to do: its failures are the baseline and only new ones count.",
    "For a `deferred` item there is nothing to do: it runs once the named step lands.",
  ].join("\n\n");
  const example = "A `blocked` item asks you to fix the reason it names.";
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  for (const prefix of ["", "> "]) {
    const fence = ["~~~markdown", example, "~~~"].map(line => prefix + line).join("\n");
    const fixture = requiredProse + "\n\nHistorical example:\n\n" + fence + "\n";
    const run = spawnSync(process.execPath, [
      "--test-name-pattern=^P-18.1 ", "--test-reporter=tap",
      "--input-type=module", "--eval", preload, guidanceFile, fixture,
    ], { env, encoding: "utf8" });
    assert.ifError(run.error);
    const output = run.stdout + run.stderr;
    assert.match(output, /no sentence names `blocked` with its action/, output);
    assert.equal(run.status, 1, output);
  }
});
