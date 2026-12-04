import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";

test("create_run refuses an open review tracker whose state format is absent or incompatible", async (t) => {
  const baseDir = path.join(process.cwd(), `review-format-${randomUUID()}`);
  const stateDir = path.join(baseDir, "state");
  const trackerPath = path.join(baseDir, "review-run", "tracker.json");
  const indexPath = path.join(stateDir, "runs-index.json");
  const runId = "r-existing-review";
  const previousEnv = {
    stateDir: process.env.REVIEW_TRACKER_STATE_DIR,
    noStdio: process.env.REVIEW_TRACKER_NO_STDIO,
  };

  process.env.REVIEW_TRACKER_STATE_DIR = stateDir;
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  t.after(() => {
    if (previousEnv.stateDir === undefined) delete process.env.REVIEW_TRACKER_STATE_DIR;
    else process.env.REVIEW_TRACKER_STATE_DIR = previousEnv.stateDir;
    if (previousEnv.noStdio === undefined) delete process.env.REVIEW_TRACKER_NO_STDIO;
    else process.env.REVIEW_TRACKER_NO_STDIO = previousEnv.noStdio;
  });

  const realRead = fs.readFileSync;
  const realExists = fs.existsSync;
  const realMkdir = fs.mkdirSync;
  const realWrite = fs.writeFileSync;
  const realRemove = fs.rmSync;
  const files = new Map([
    [indexPath, JSON.stringify({ [runId]: { state_path: trackerPath } })],
  ]);

  t.mock.method(fs, "readFileSync", (file, ...args) =>
    files.has(file) ? files.get(file) : realRead(file, ...args));
  t.mock.method(fs, "existsSync", (file) =>
    files.has(file) || realExists(file));
  t.mock.method(fs, "mkdirSync", (dir, ...args) => {
    if (dir !== stateDir && dir !== path.dirname(trackerPath)) {
      return realMkdir(dir, ...args);
    }
  });
  t.mock.method(fs, "writeFileSync", (file, bytes, ...args) => {
    if (file === `${indexPath}.lock`) files.set(file, bytes);
    else realWrite(file, bytes, ...args);
  });
  t.mock.method(fs, "rmSync", (file, ...args) => {
    if (file === `${indexPath}.lock`) files.delete(file);
    else realRemove(file, ...args);
  });

  const { tools } = await import("../server/review-tracker.mjs");
  const params = {
    name: "format check",
    base_dir: baseDir,
    lanes: ["codex"],
    routing: "off",
  };

  for (const format of [undefined, 2]) {
    const state = {
      run_id: runId,
      status: "open",
      server_version: "1.9.0",
      lanes: {},
    };
    if (format !== undefined) state.tracker_format = format;
    files.set(trackerPath, JSON.stringify(state));
    const before = files.get(trackerPath);
    const expected = /go back to the plugin version that created this run/;

    assert.throws(
      () => tools.get_run.run({ run_id: runId }),
      expected,
      "indexed reads enforce the format boundary",
    );
    assert.throws(
      () => tools.create_run.run(params),
      expected,
      "create_run must enforce the same format boundary",
    );
    assert.equal(files.get(trackerPath), before);
  }
});
