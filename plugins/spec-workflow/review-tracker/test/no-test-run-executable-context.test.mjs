import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { COMPANION_ROOT, setupTestEnv } from "./helpers/env.mjs";
import { blockedReason } from "../companions/_shared/no-test-run.mjs";

let T;
after(() => T?.cleanup());
T = setupTestEnv("rt-runner-context-");
delete process.env.SPEC_RALPH_ALLOW_FULL_SUITE;

test("the guard uses the executable, repository, and effective assignment", async (t) => {
  const large = path.join(T.root, "large repo");
  const small = path.join(T.root, "small");
  for (const dir of [large, small]) fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  for (let i = 0; i < 16; i++) fs.writeFileSync(path.join(large, `t${i}.test.js`), "");
  fs.writeFileSync(path.join(large, "jest@dev.mjs"), "export default {};\n");
  const continued = ["pyt\\", "est"].join("\n");

  for (const [command, cwd] of [
    ["npm exec --call=jest", large],
    ["npx --call=vitest", large],
    ["python3 -mpytest", large],
    ["cd '../large repo' && jest", small],
    ["SPEC_RALPH_ALLOW_FULL_SUITE=1 SPEC_RALPH_ALLOW_FULL_SUITE=0 jest", large],
    ["npm exec jest SPEC_RALPH_ALLOW_FULL_SUITE=1 --", large],
    [continued, large],
  ]) {
    await t.test(`blocks ${JSON.stringify(command)}`, () => {
      assert.match(blockedReason(command, cwd) ?? "", /reachable-tests\.mjs/);
    });
  }

  for (const command of [
    `node --eval 'console.log("ready") //jest'`,
    `php -r 'echo "ready"; //pest'`,
    "npx vitest -c ./jest@dev.mjs t0.test.js",
  ]) {
    await t.test(`allows ${command}`, () => {
      assert.equal(blockedReason(command, large), null);
    });
  }

  await t.test("the POSIX prefilter forwards the continued runner name", () => {
    const hook = path.join(COMPANION_ROOT, "_shared", "no-test-run");
    const result = spawnSync("/bin/sh", [`${hook}.sh`, process.execPath, `${hook}.mjs`], {
      input: JSON.stringify({ tool_name: "Bash", cwd: large, tool_input: { command: continued } }),
      encoding: "utf8",
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /reachable-tests\.mjs/);
  });
});
