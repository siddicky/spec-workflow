import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("P-6.5 refuses an impossible positive control before judging either row", () => {
  const suite = new URL("./zero-test-property.test.mjs", import.meta.url);
  const title = "P-6.5 direct control exit probe";
  const probe = `
test(${JSON.stringify(title)}, () => {
  let judged = 0;
  const compare = P4((row) => {
    judged++;
    return { accepted: row.log.startsWith("TAP version") };
  });
  assert.throws(() => compare({
    command: controlOf("node-tap"),
    kind: "behavioral_test",
    strict: true,
    lines: ["built"],
    exit: 1,
  }));
  assert.equal(judged, 0, "an impossible control must never reach the judge");
});
`;
  const hook = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (url !== ${JSON.stringify(suite.href)}) return loaded;
        return {
          ...loaded,
          source: Buffer.from(loaded.source).toString("utf8") + ${JSON.stringify(probe)},
        };
      },
    });
  `;
  const run = spawnSync(process.execPath, [
    "--import", `data:text/javascript,${encodeURIComponent(hook)}`,
    "--test", "--test-reporter=tap", "--test-name-pattern", `^${title}$`,
    fileURLToPath(suite),
  ], { env: childEnv(), encoding: "utf8", timeout: 30000 });

  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^ok \d+ - P-6\.5 direct control exit probe$/m);
});
