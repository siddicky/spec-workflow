import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { writeImportRecord } from "../server/environment.mjs";

test("provenance rollback reports the imports directory when another writer makes it nonempty", (t) => {
  const state = path.resolve("fixture-state");
  const target = path.resolve("fixture-target");
  const imports = path.join(state, "imports");
  const concurrentRecord = path.join(imports, "concurrent.json");
  const directories = new Set([state]);
  const files = new Map();
  const failure = (code) => Object.assign(new Error(code), { code });

  t.mock.method(fs, "mkdirSync", (name) => {
    if (directories.has(name)) return undefined;
    directories.add(name);
    return name;
  });
  t.mock.method(fs, "writeFileSync", (name, bytes) => files.set(name, bytes));
  t.mock.method(fs, "linkSync", () => {
    files.set(concurrentRecord, "another writer's record");
    throw failure("EIO");
  });
  t.mock.method(fs, "unlinkSync", (name) => {
    if (!files.delete(name)) throw failure("ENOENT");
  });
  t.mock.method(fs, "rmdirSync", (name) => {
    if ([...files.keys()].some((file) => path.dirname(file) === name)) {
      throw failure("ENOTEMPTY");
    }
    directories.delete(name);
  });

  let thrown;
  assert.throws(
    () => writeImportRecord(state, target, { target }, { resolved: true }),
    (error) => {
      thrown = error;
      return error.code === "EIO";
    },
  );
  assert.deepEqual([...files], [[concurrentRecord, "another writer's record"]]);
  assert.equal(directories.has(imports), true);
  assert.ok(
    thrown.leftovers?.some((entry) => entry.includes(imports) && entry.includes("ENOTEMPTY")),
    `expected rollback to report ${imports} and ENOTEMPTY`,
  );
});
