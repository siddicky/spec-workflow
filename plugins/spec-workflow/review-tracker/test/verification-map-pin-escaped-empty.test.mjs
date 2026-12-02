import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// A file name with `#` is TAP-escaped (`\#`) in the stream, so the pin gate must not read it as a registered test.
test("a TAP-escaped filename cannot count as a registered test", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "require-pins-escaped-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const good = path.join(dir, "good.test.mjs");
  const empty = path.join(dir, "empty#x.test.mjs");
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
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stderr.includes(`${empty}: the file registers no tests`), result.stderr);
});
