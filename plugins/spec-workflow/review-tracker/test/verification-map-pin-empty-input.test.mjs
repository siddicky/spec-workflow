import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("an input file that registers no tests fails the pin gate", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-empty-pin-input-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pins = ["P-9.1", "P-9.2", "P-9.3", "P-9.4", "P-9.5"];
  const good = path.join(root, "good.test.mjs");
  const empty = path.join(root, "empty.test.mjs");
  fs.writeFileSync(good, [
    'import { test } from "node:test";',
    ...pins.map((pin) => `test("${pin} fixture pin", () => {});`),
  ].join("\n"));
  fs.writeFileSync(empty, "// registers no tests\n");

  const gate = fileURLToPath(new URL("./helpers/require-pins.mjs", import.meta.url));
  const run = (...files) => spawnSync(
    process.execPath, [gate, "--pins", pins.join(","), ...files], { encoding: "utf8" },
  );
  const baseline = run(good);
  assert.ifError(baseline.error);
  assert.equal(baseline.status, 0, baseline.stdout + baseline.stderr);
  const mixed = run(good, empty);
  assert.ifError(mixed.error);
  assert.equal(mixed.status, 1, mixed.stdout + mixed.stderr);
});
