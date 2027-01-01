import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";

let T;
after(() => T?.cleanup());
T = setupTestEnv("rt-runner-fixtures-");
delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

test("test-shaped fixtures do not turn small repositories into large suites", async (t) => {
  for (const [runner, tests, fixtures, config, settings] of [
    ["pytest", "tests", "tests/fixtures", "pytest.ini", "[pytest]\nnorecursedirs = fixtures\n"],
    ["jest", "__tests__", "__tests__/fixtures", "jest.config.cjs",
      'module.exports = { testPathIgnorePatterns: ["/fixtures/"] };\n'],
  ]) {
    await t.test(runner, () => {
      const cwd = path.join(T.root, runner);
      for (const dir of [".git", fixtures, ".claude/specs"]) {
        fs.mkdirSync(path.join(cwd, dir), { recursive: true });
      }
      fs.writeFileSync(path.join(cwd, config), settings);
      for (let i = 0; i < 4; i++) {
        const name = runner === "pytest" ? `test_real${i}.py` : `real${i}.js`;
        fs.writeFileSync(path.join(cwd, tests, name), "");
      }
      for (let i = 0; i < 20; i++) {
        const name = runner === "pytest" ? `test_sample${i}.py` : `sample${i}.js`;
        fs.writeFileSync(path.join(cwd, fixtures, name), "");
        fs.writeFileSync(path.join(cwd, ".claude/specs", `feature${i}.md`), "");
      }
      assert.equal(blockedReason(runner, cwd), null);
    });
  }
});
