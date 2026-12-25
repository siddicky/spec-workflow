import assert from "node:assert/strict";
import { test } from "node:test";
import { twinRunner } from "../server/test-reports.mjs";

test("P-4.5 pnpm workspace commands get the Vitest JUnit flags", async (t) => {
  for (const cmd of [
    "pnpm --filter web exec vitest run a.test.ts",
    "SR_REPO=web cd packages && pnpm --filter web exec vitest run a.test.ts",
  ]) {
    await t.test(cmd, () => {
      const runner = twinRunner(cmd);
      assert.equal(runner?.kind, "junit", cmd);
      assert.deepEqual(runner.flags("/out/report.xml"), [
        "--reporter=default", "--reporter=junit", "--outputFile.junit=/out/report.xml",
      ]);
    });
  }
});

test("P-4.5 commands without an eligible test invocation have no reporter", async (t) => {
  for (const cmd of [
    "yarn run vitest run a.test.ts | tee log",
    "yarn run vitest run a.test.ts || true",
    "yarn run vitest run -- a.test.ts",
    "echo 'node --test a.test.mjs'",
  ]) {
    await t.test(cmd, () => assert.equal(twinRunner(cmd), null));
  }
});
