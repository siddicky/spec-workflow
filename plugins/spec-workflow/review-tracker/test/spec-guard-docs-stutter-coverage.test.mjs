import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("P-11.2 rejects a second unconditional stutter action in Next", () => {
  const child = String.raw`
    import fs from "node:fs";
    const read = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      const source = read.call(this, file, ...args);
      if (typeof file !== "string" || !file.endsWith("/spec-guard/property-checks.md")) return source;
      const changed = source.replace(/^Next == (.*)$/m, (_line, next) =>
        "Wait == UNCHANGED vars\nNext == " + next + " \\/ Wait");
      if (changed === source) throw new Error("Could not add the unconditional Wait to Next");
      return changed;
    };
    await import(${JSON.stringify(new URL("./spec-guard-docs.test.mjs", import.meta.url).href)});
  `;
  const run = spawnSync(process.execPath, [
    "--input-type=module",
    "--test-name-pattern=^P-11\\.2 ",
    "--test-reporter=tap",
    "--eval", child,
  ], { encoding: "utf8", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });

  assert.ifError(run.error);
  const output = run.stdout + run.stderr;
  assert.equal(run.status, 1, output);
  assert.match(output, /^not ok \d+ - P-11\.2 /m);
});
