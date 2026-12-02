import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { writeImportRecord } from "../server/environment.mjs";

test("a failed staging open preserves another writer's file", (t) => {
  const state = path.resolve("fixture-state");
  const target = path.resolve("fixture-target");
  const staging = path.join(state, "imports", "existing.tmp");
  const otherBytes = "another writer's record\n";
  const files = new Map([[staging, otherBytes]]);

  const failOpen = () => {
    throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
  };

  t.mock.method(fs, "mkdirSync", () => undefined);
  t.mock.method(fs, "openSync", failOpen);
  t.mock.method(fs, "writeFileSync", failOpen);
  t.mock.method(fs, "unlinkSync", (name) => {
    files.delete(name);
  });

  assert.throws(
    () => writeImportRecord(state, target, { target }, { resolved: true, tmp: staging }),
    { code: "EMFILE" },
  );
  assert.equal(files.get(staging), otherBytes);
});
