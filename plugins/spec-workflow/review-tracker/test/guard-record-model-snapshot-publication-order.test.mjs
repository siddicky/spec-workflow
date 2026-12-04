import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the guarded status write remains the last write of a credited recording", () => {
  const historySuite = fileURLToPath(
    new URL("./guard-record-history.test.mjs", import.meta.url),
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;

  const run = spawnSync(process.execPath, [
    "--test",
    "--test-reporter=tap",
    "--test-name-pattern",
    "^P-8\\.6 a crash at every write of a credited pass",
    historySuite,
  ], { env, encoding: "utf8" });

  assert.ifError(run.error);
  const out = run.stdout + run.stderr;
  assert.equal(run.status, 0, out);
  // a pattern that matches nothing exits 0 too: the named inner test must have run and passed
  const lines = out.split("\n");
  const at = lines.findIndex((l) => /^ok \d+ - P-8\.6 a crash at every write of a credited pass/.test(l));
  assert.ok(at >= 0, `the inner P-8.6 test did not run and pass:\n${out}`);
  assert.match(lines.slice(at + 1, at + 6).join("\n"), /^\s+type: 'test'$/m, `the ok line carries a test block:\n${out}`);
  const pass = /^# pass (\d+)$/m.exec(out);
  assert.ok(pass && Number(pass[1]) >= 1, `# pass >= 1:\n${out}`);
  assert.match(out, /^# fail 0$/m, out);
});
