import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { reachableTests } from "../server/reachability.mjs";
import { initGitRepo } from "./helpers/env.mjs";

const rows = [
  ["delete a literal dynamic import", 'import("./cart.mjs");', null],
  ["replace a computed import", "export const load = (name) => import(name);",
    'export const load = () => undefined;'],
  ["delete a computed require", "exports.load = (name) => require(name);", null],
];

for (const [name, before, after] of rows) {
  test(`P-5.3 ${name}`, (t) => {
    const root = fs.mkdtempSync(path.join(process.cwd(), ".reach-remove-loader-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const { dir, head, git } = initGitRepo(path.join(root, "repo"), {
      "src/loader.cjs": before,
      "src/cart.mjs": "",
      "test/consumer.test.mjs": "",
      "test/unrelated.test.mjs": "",
    });
    const base = head();
    const loader = path.join(dir, "src/loader.cjs");
    if (after === null) fs.unlinkSync(loader);
    else fs.writeFileSync(loader, after);

    const working = reachableTests({ repo: dir, base });
    git("commit", "-qam", name);
    const committed = reachableTests({ repo: dir, base, head: head() });
    for (const result of [working, committed]) {
      assert.equal(result.fallback_all, true);
      assert.match(result.fallback_reason, /src\/loader\.cjs/);
      assert.deepEqual(result.tests, ["test/consumer.test.mjs", "test/unrelated.test.mjs"]);
    }
  });
}
