import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rotate } from "../src/rotate.mjs";
import { listRotated } from "../src/files.mjs";
import { readManifest } from "../src/manifest.mjs";

const NOW = Date.parse("2026-01-05T10:15:00.250Z");

function logs(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "logrot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, write: (name, text) => fs.writeFileSync(path.join(dir, name), text) };
}

test("moves the log aside and records it", (t) => {
  const { dir, write } = logs(t);
  write("app.log", "one\n");
  assert.equal(rotate(dir, "app.log", { now: NOW }), "app.log.20260105T101500Z");
  assert.equal(fs.readFileSync(path.join(dir, "app.log"), "utf8"), "");
  assert.deepEqual(readManifest(dir).files["app.log.20260105T101500Z"], { log: "app.log", rotatedAt: "2026-01-05T10:15:00.250Z", bytes: 4 });
  assert.equal(rotate(dir, "app.log", { now: NOW }), null);
});

test("numbers rotations within one second", (t) => {
  const { dir, write } = logs(t);
  for (const want of ["", "-2", "-3"]) {
    write("app.log", "x");
    assert.equal(rotate(dir, "app.log", { now: NOW }), `app.log.20260105T101500Z${want}`);
  }
});

test("lists only the log's own rotated files", (t) => {
  const { dir, write } = logs(t);
  for (const name of ["app.log", "app.log.20260105T101500Z", "app.log.20260104T101500Z.gz", "app.log.bak", "app.log.1", "app.log.20260105T101500Z-1", "other.log.20260105T101500Z"]) write(name, "x");
  assert.deepEqual(listRotated(dir, "app.log").map((r) => r.file).sort(), ["app.log.20260104T101500Z.gz", "app.log.20260105T101500Z"]);
});
