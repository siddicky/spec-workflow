import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/logrot.mjs", import.meta.url));
const logrot = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8" });

test("rotate prints the new name, list finds it", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "logrot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "app.log"), "x");
  const { stdout, status } = logrot("rotate", dir, "app.log");
  assert.equal(status, 0);
  assert.match(stdout, /^app\.log\.\d{8}T\d{6}Z\n$/);
  assert.equal(logrot("list", dir, "app.log").stdout, stdout);
});

test("wrong usage exits 2", () => {
  for (const args of [[], ["rotate"], ["shred", ".", "app.log"], ["list", ".", "app.log", "--all"]]) assert.equal(logrot(...args).status, 2);
});
