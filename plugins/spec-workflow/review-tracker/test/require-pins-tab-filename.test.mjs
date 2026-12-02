import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the pin gate rejects a zero-test file with a tab in its name", (t) => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".require-pins-tab-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const good = path.join(dir, "good.test.mjs");
  const empty = path.join(dir, "empty\tx.test.mjs");
  fs.writeFileSync(good, 'import { test } from "node:test";\ntest("P-9.9 probe", () => {});\n');
  fs.writeFileSync(empty, "// no tests\n");

  const gate = fileURLToPath(new URL("./helpers/require-pins.mjs", import.meta.url));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [gate, "--pins", "P-9.9", good, empty], {
    encoding: "utf8",
    env,
  });

  assert.ifError(result.error);
  assert.match(result.stdout, /require-pins: 1 of 1 pins passed/);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stderr.includes(`${empty}: the file registers no tests`));
});
