import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("P-6.9 detects a manual-evidence exemption from the zero-test rule", () => {
  const suite = fileURLToPath(new URL("./zero-test-property.test.mjs", import.meta.url));
  const checker = new URL("../bin/check-delta.mjs", import.meta.url).href;
  const hook = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (url !== ${JSON.stringify(checker)}) return loaded;
        const source = Buffer.from(loaded.source).toString("utf8");
        const before = "const nodeZero = executed === 0 && isNodeReport(text);";
        if (!source.includes(before)) throw new Error("Missing mutation target");
        const after = 'const nodeZero = executed === 0 && isNodeReport(text) && kind !== "manual_evidence";';
        return { ...loaded, source: source.replace(before, after) };
      }
    });
  `;
  const scrubbed = /^(?:NODE_TEST_CONTEXT|RT_PBT_.*|RT_TRACKER_ROOT|RT_ALLOW_TRACKER_ROOT|RT_TD|RT_IMPL_SEQ_DIR)$/;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !scrubbed.test(name)),
  );
  const args = [
    "--test", "--test-reporter=tap",
    "--test-name-pattern", "^P-6\\.9([^0-9]|$)", suite,
  ];
  const clean = spawnSync(process.execPath, args, { env, encoding: "utf8" });
  assert.ifError(clean.error);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /^ok \d+ - P-6\.9 /m);

  const preload = `data:text/javascript,${encodeURIComponent(hook)}`;
  const mutant = spawnSync(process.execPath, ["--import", preload, ...args], {
    env,
    encoding: "utf8",
  });
  assert.ifError(mutant.error);
  assert.match(
    mutant.stdout,
    /^not ok \d+ - P-6\.9 /m,
    `P-6.9 let the manual-evidence exemption survive\n${mutant.stdout}${mutant.stderr}`,
  );
  assert.match(mutant.stdout, /accepted for kind manual_evidence/);
  assert.equal(mutant.status, 1);
});
