import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tracker = path.resolve(here, "..");
const server = new URL("../server/review-tracker.mjs", import.meta.url).href;

// stderr written while the server starts belongs to no sequence: the run fails with a startup error, offers no replay (none is
// needed: starting the server reproduces it), and does not pass by clearing the text before the first sequence
test("stderr written during server startup fails the run with a startup error and no replay", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-startup-stderr-")));
  try {
    fs.writeFileSync(path.join(root, "review-tracker.mjs"), `
process.stderr.write("fixture startup diagnostic\\n");
export * from ${JSON.stringify(server)};
`);
    const state = path.join(root, "state");
    fs.mkdirSync(state, { recursive: true });
    const child = spawnSync(process.execPath, [
      path.join(here, "impl-seq.mjs"), "--server", root, "--work", path.join(root, "work"), "--mode", "real", "--seeds", "5081",
    ], {
      encoding: "utf8",
      env: childEnv({
        REVIEW_TRACKER_JEV_FAKE: "1",
        REVIEW_TRACKER_STATE_DIR: state,
        REVIEW_TRACKER_COMPANION_ROOT: path.join(tracker, "companions"),
        SPEC_RALPH_SERVER_ROOT: tracker,
      }),
      timeout: 90_000,
    });
    assert.ifError(child.error);
    const out = child.stdout + child.stderr;
    assert.equal(child.status, 1, out);
    assert.match(out, /^FAIL: real server wrote to stderr during startup, before any sequence:$/m);
    assert.match(out, /^fixture startup diagnostic$/m);
    assert.match(out, /^  startup error: no sequence ran, so there is no counterexample to replay/m);
    assert.doesNotMatch(out, /^  (counterexample|replay): /m);
    assert.doesNotMatch(out, /^SUMMARY /m);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
