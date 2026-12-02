import fs from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyExcludePlan } from "../server/environment.mjs";

test("a failed staging open preserves another writer's file", (t) => {
  const files = new Map();
  t.mock.method(fs, "writeFileSync", (file) => {
    // This writer's open was interrupted before creation. Another writer
    // installs its file at the staging path before cleanup can run.
    files.set(file, "other writer");
    throw Object.assign(new Error("interrupted open"), { code: "EINTR" });
  });
  t.mock.method(fs, "unlinkSync", (file) => files.delete(file));

  assert.throws(() => applyExcludePlan({
    file: "/fixture/info/exclude",
    existing: Buffer.alloc(0),
    mode: null,
    content: Buffer.from("/.spec-ralph/\n"),
  }), { code: "EINTR" });

  assert.deepEqual([...files.values()], ["other writer"]);
});
