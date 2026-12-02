import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importFile, writeImportRecord } from "../server/environment.mjs";

test("a failed first provenance publish leaves the state directory unchanged", (t) => {
  const state = path.resolve("fixture-state");
  const target = path.resolve("fixture-target");
  const options = { resolved: true };
  const record = importFile(state, target, options);
  const directories = new Set([state]);
  const files = new Map();

  t.mock.method(fs, "mkdirSync", (name) => {
    if (directories.has(name)) return undefined;
    directories.add(name);
    return name;
  });
  t.mock.method(fs, "writeFileSync", (name, contents) => {
    files.set(name, contents);
  });
  t.mock.method(fs, "linkSync", () => {
    throw Object.assign(new Error("injected publish failure"), { code: "EIO" });
  });
  t.mock.method(fs, "unlinkSync", (name) => {
    if (!files.delete(name)) {
      throw Object.assign(new Error("missing file"), { code: "ENOENT" });
    }
  });
  t.mock.method(fs, "rmdirSync", (name) => {
    directories.delete(name);
  });

  assert.throws(() => writeImportRecord(state, target, { target }, options), { code: "EIO" });
  assert.equal(files.size, 0);
  assert.equal(directories.has(path.dirname(record)), false, "the failed write left the imports directory");
});
