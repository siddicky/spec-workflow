import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { after, test } from "node:test";
import { checkPassed } from "../bin/check-delta.mjs";
import { storedTestRow, untrackedIn } from "../bin/lane-iter.mjs";
import { setupTestEnv } from "./helpers/env.mjs";
import { git, makeRepo, write } from "./helpers/realign.mjs";

let env;
after(() => env.cleanup());
env = setupTestEnv("stored-test-setup-state-");

const cases = [
  { name: "overwritten fixture", setup: "broken", check: "printf fixed > fixture.txt", passed: false },
  { name: "removed fixture", setup: "fixed", check: "rm fixture.txt", passed: true },
];

for (const { name, setup, check, passed } of cases) {
  test(name, async () => {
    const dir = makeRepo(env.root, name, { recipe: "none" });
    const commit = git(dir, "rev-parse", "HEAD");
    write(path.join(dir, "fixture.txt"), setup);
    const untracked = untrackedIn(dir);
    const source = `import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
test("fixture is fixed", () => {
  assert.equal(fs.readFileSync("fixture.txt", "utf8"), "fixed");
});
`;
    const file = "test/fixture.test.mjs";
    const content_file = path.join(env.root, `${name}.src`);
    write(content_file, source);
    execFileSync("/bin/sh", ["-c", check], { cwd: dir });
    const row = await storedTestRow(
      { ac: "repro R-1", repro: "R-1" },
      {
        id: "R-1",
        file,
        cmd: `node --test ${file}`,
        content_file,
        content_sha256: createHash("sha256").update(source).digest("hex"),
        failed_tests: ["fixture is fixed"],
      },
      commit,
      {
        dir,
        untracked,
        log: path.join(env.root, `${name}.log`),
        pathEnv: process.env.PATH,
        timeoutSec: 30,
        identify: () => undefined,
      },
    );
    assert.deepEqual([row.commit, row.exit, checkPassed(row)],
      [commit, passed ? 0 : 1, passed]);
  });
}
