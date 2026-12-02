import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { importFile, writeImportRecord } from "../server/environment.mjs";

test("a failed provenance write leaves no published record", (t) => {
  const state = path.resolve("fixture-state");
  const target = path.resolve("fixture-target");
  const options = { resolved: true };
  const file = importFile(state, target, options);
  const staging = `${file}.fixture.tmp`;
  const files = new Map();

  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", (name, bytes) => files.set(name, bytes));
  t.mock.method(fs, "linkSync", (from, to) => files.set(to, files.get(from)));
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });

  let injectFailure = true;
  t.mock.method(fs, "unlinkSync", (name) => {
    if (injectFailure && name === staging && files.has(file)) {
      injectFailure = false;
      throw Object.assign(new Error("injected staging cleanup failure"), { code: "EIO" });
    }
    files.delete(name);
  });

  let failure;
  try {
    writeImportRecord(state, target, { target }, { ...options, tmp: staging });
  } catch (error) {
    failure = error;
  }

  if (failure) {
    assert.equal(failure.code, "EIO");
    assert.equal(files.has(file), false, "a failed write left a final provenance record");
  } else {
    assert.deepEqual(JSON.parse(files.get(file)), { target });
    assert.equal(files.has(staging), false);
  }
});
