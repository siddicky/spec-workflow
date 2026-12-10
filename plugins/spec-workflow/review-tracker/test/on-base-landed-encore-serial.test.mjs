import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { splitVerificationObligations, taskLanded } from "../server/impl.mjs";
import { runPooled, encoreAppKey } from "../bin/wave-merge.mjs";

const obligation = { claim: "check-x", cmd: "bash scripts/check.sh", state: "deferred", waiting_on: ["T-1", "T-2"], named_paths: [] };

test("a Verification obligation waiting on tasks resolved on_base is activated at the next merge", () => {
  const s = {
    verification_obligations: [obligation],
    tasks: [
      { id: "T-1", status: "skipped", resolution: { kind: "on_base", by_task: null } },
      { id: "T-2", status: "skipped", resolution: { kind: "on_base", by_task: null } },
    ],
    lanes: [],
  };
  assert.equal(taskLanded(s, "T-1"), true);
  const { activated, deferred } = splitVerificationObligations(s, []);
  assert.deepEqual(deferred, []);
  assert.equal(activated[0]?.claim, "check-x");
});

test("waived counts as landed; a task closed in favour of an open one still waits on that task", () => {
  const s = {
    verification_obligations: [{ ...obligation, waiting_on: ["T-1", "T-2"] }],
    tasks: [
      { id: "T-1", status: "skipped", resolution: { kind: "waived", by_task: null } },
      { id: "T-2", status: "skipped", resolution: { kind: "superseded_by", by_task: "T-3" } },
      { id: "T-3", status: "pending" },
    ],
    lanes: [],
  };
  assert.equal(taskLanded(s, "T-1"), true);
  assert.equal(taskLanded(s, "T-2"), false);
  const { activated, deferred } = splitVerificationObligations(s, []);
  assert.deepEqual(activated, []);
  assert.equal(deferred[0]?.claim, "check-x");
});

test("an unknown task id never counts as landed", () => {
  assert.equal(taskLanded({ tasks: [], lanes: [] }, "T-9"), false);
});

test("runPooled never runs two items with the same key at once and keeps the pool for the others", async () => {
  let running = 0;
  let maxRunning = 0;
  const live = new Map();
  let overlap = false;
  const items = [["a", 30], ["a", 10], [null, 20], [null, 20], ["a", 5], ["b", 15], ["b", 15]];
  const out = await runPooled(items, 4, async ([key, ms], i) => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    if (key && live.get(key)) overlap = true;
    if (key) live.set(key, true);
    await new Promise((r) => setTimeout(r, ms));
    if (key) live.set(key, false);
    running--;
    return i;
  }, ([key]) => key);
  assert.deepEqual(out, items.map((_, i) => i));
  assert.equal(overlap, false);
  assert.ok(maxRunning > 1, "items without a shared key still run side by side");
  assert.ok(maxRunning <= 4);
});

test("encoreAppKey names a directory holding encore.app and nothing else", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "encore-key-"));
  assert.equal(encoreAppKey(dir), null);
  fs.writeFileSync(path.join(dir, "encore.app"), "{}");
  assert.equal(encoreAppKey(dir), path.resolve(dir));
  assert.equal(encoreAppKey(null), null);
});
