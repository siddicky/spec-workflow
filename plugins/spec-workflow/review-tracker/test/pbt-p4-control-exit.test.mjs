import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("P-6.5 passing Node controls carry the exit status of a passing run", () => {
  const suite = new URL("./zero-test-property.test.mjs", import.meta.url);
  const title = "probe P4 Node control exit";
  const probe = `
test(${JSON.stringify(title)}, () => {
  const observed = [];
  for (const input of fc.sample(freeLog, { seed: 0x5eed05, numRuns: 300 })) {
    if (input.command.runner !== "node-tap") continue;
    P4((row) => {
      if (/^# pass 1$/m.test(row.log) && /^# fail 0$/m.test(row.log)) {
        observed.push(row.exit);
      }
      return { accepted: /^TAP version/m.test(row.log) };
    })(input);
  }
  assert.ok(observed.length > 0, "the generator exercised Node TAP controls");
  assert.deepEqual([...new Set(observed)], [0], "a passing Node run exits 0");
});
`;
  const hook = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, nextLoad) {
        const result = nextLoad(url, context);
        if (url !== ${JSON.stringify(suite.href)}) return result;
        return {
          ...result,
          source: Buffer.from(result.source).toString() + ${JSON.stringify(probe)},
        };
      },
    });
  `;
  const result = spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(hook)}`,
    "--test", "--test-reporter=tap", "--test-name-pattern", `^${title}$`,
    fileURLToPath(suite),
  ], { env: childEnv(), encoding: "utf8", timeout: 30000 });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^ok \d+ - probe P4 Node control exit$/m);
});
