import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { reachableTests } from "../server/reachability.mjs";
import { initGitRepo } from "./helpers/env.mjs";

test("P-5.1 a linked directory cannot break reachability for another source", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".reach-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { dir } = initGitRepo(path.join(root, "repo"), {
    "vendor/nested/helper.mjs": "",
    "src/main.mjs": "",
    "test/check.test.mjs": 'import "../src/main.mjs";',
  });
  const adjacent = path.join(root, "adjacent");
  fs.mkdirSync(adjacent);
  fs.symlinkSync("nested", path.join(adjacent, "nested"), "dir");
  fs.rmSync(path.join(dir, "vendor"), { recursive: true });
  fs.symlinkSync("../adjacent", path.join(dir, "vendor"), "dir");

  let result;
  assert.doesNotThrow(() => {
    result = reachableTests({ repo: dir, changedFiles: ["src/main.mjs"] });
  });
  assert.deepEqual(result.tests, ["test/check.test.mjs"]);
});
