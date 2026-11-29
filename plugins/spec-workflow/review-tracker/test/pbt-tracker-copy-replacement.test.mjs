import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { COPY_MARKER, makeTrackerCopy, readPbtEnv } from "./helpers/pbt.mjs";

test("P-6.7 refuses a marked replacement at a former private-copy path", (t) => {
  const copy = makeTrackerCopy();
  const original = `${copy}-original`;
  t.after(() => {
    fs.rmSync(copy, { recursive: true, force: true });
    fs.rmSync(original, { recursive: true, force: true });
  });
  const env = { RT_TRACKER_ROOT: copy, RT_ALLOW_TRACKER_ROOT: "1" };
  assert.equal(readPbtEnv(env).trackerRoot, copy);

  fs.renameSync(copy, original);
  fs.mkdirSync(copy);
  fs.writeFileSync(path.join(copy, COPY_MARKER), "");

  assert.throws(() => readPbtEnv(env), /RT_TRACKER_ROOT/);
});
