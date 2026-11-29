import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("P-6.5 rejects a control log its npm script cannot produce", () => {
  const suite = new URL("./zero-test-property.test.mjs", import.meta.url);
  const args = [
    "--test", "--test-reporter=tap", "--test-name-pattern", "^P-6\\.5 ",
    fileURLToPath(suite),
  ];
  const options = { env: childEnv(), encoding: "utf8", timeout: 30000 };
  const baseline = spawnSync(process.execPath, args, options);
  assert.ifError(baseline.error);
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);

  const hook = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (url !== ${JSON.stringify(suite.href)}) return loaded;
        const source = Buffer.from(loaded.source).toString("utf8");
        const original = 'const inner = controlOf(reporter).cmd;';
        assertTarget(source.includes(original));
        return {
          ...loaded,
          source: source.replace(original,
            'const inner = cmd === "npm test" ? "node --version" : controlOf(reporter).cmd;'),
        };
      },
    });
    function assertTarget(found) {
      if (!found) throw new Error("Missing P4 wrapper mutation target");
    }
  `;
  const preload = `data:text/javascript,${encodeURIComponent(hook)}`;
  const changed = spawnSync(process.execPath, ["--import", preload, ...args], options);
  assert.ifError(changed.error);
  assert.match(changed.stdout, /^not ok \d+ - P-6\.5 /m,
    `P-6.5 credited a pytest control for node --version\n${changed.stdout}${changed.stderr}`);
});
