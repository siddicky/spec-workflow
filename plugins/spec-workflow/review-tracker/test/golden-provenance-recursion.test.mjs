import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

test("P-9.4 provenance rejects a nonrecursive mentions recipe", () => {
  const suite = new URL("./golden-fixtures.test.mjs", import.meta.url);
  const args = [
    "--test", "--test-reporter=tap",
    "--test-name-pattern", "^P-9\\.4 provenance$",
    fileURLToPath(suite),
  ];
  const options = { env: childEnv(), encoding: "utf8" };
  const baseline = spawnSync(process.execPath, args, options);
  assert.ifError(baseline.error);
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);
  assert.match(baseline.stdout, /^ok \d+ - P-9\.4 provenance$/m);

  const hook = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (url !== ${JSON.stringify(suite.href)}) return loaded;
        const source = Buffer.from(loaded.source).toString("utf8");
        const original = '["ls-tree", "-r", "-z", BASE.full]';
        if (!source.includes(original)) throw new Error("Missing recipe mutation target");
        return {
          ...loaded,
          source: source.replace(original, '["ls-tree", "-z", BASE.full]'),
        };
      },
    });
  `;
  const preload = `data:text/javascript,${encodeURIComponent(hook)}`;
  const changed = spawnSync(process.execPath, ["--import", preload, ...args], options);
  assert.ifError(changed.error);
  assert.match(
    changed.stdout,
    /^not ok \d+ - P-9\.4 provenance$/m,
    changed.stdout + changed.stderr,
  );
  assert.equal(changed.status, 1);
});
