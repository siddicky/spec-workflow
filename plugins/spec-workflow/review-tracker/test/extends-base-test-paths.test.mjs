import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { namedTestsAt } from "../bin/lane-iter.mjs";
import { git, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("resolve existing test files in the runner's own directory", async (t) => {
  const root = tmpRoot("rt-extends-path-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = makeRepo(root, "repo", {
    recipe: "none",
    files: {
      "test/root.test.mjs": "\n",
      "app/test/root.test.mjs": "\n",
      "app/test/app.test.mjs": "\n",
      "docs/README.md": "\n",
      "test/unit.test.mjs/nested.test.mjs": "\n",
    },
  });
  const base = git(repo, "rev-parse", "HEAD");

  const cases = [
    ["cd docs && node --test test/root.test.mjs", []],
    [
      "node --test test/root.test.mjs && cd app && node --test test/app.test.mjs",
      ["test/root.test.mjs", "app/test/app.test.mjs"],
    ],
    ["node --test test/unit.test.mjs", []],
  ];

  for (const [command, expected] of cases) {
    await t.test(command, () => {
      assert.deepEqual(namedTestsAt(repo, command, [], base).sort(), expected.sort());
    });
  }
});
