import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("create_run refuses an incompatible review before writing a snapshot", async (t) => {
  const base = path.join(process.cwd(), `format-snapshot-${process.pid}`);
  const review = path.join(base, "review-run");
  const tracker = path.join(review, "tracker.json");
  const index = path.join(base, "state", "runs-index.json");
  const artifact = path.join(base, "plan.md");
  const content = Buffer.from("# Revised review plan\n");
  const snapshot = createHash("sha256").update(content).digest("hex");
  const copy = path.join(review, "snapshots", `${snapshot}.md`);
  const files = new Map([
    [index, JSON.stringify({ "r-old": { state_path: tracker, status: "open" } })],
    [tracker, JSON.stringify({ run_id: "r-old", status: "open", tracker_format: 2, server_version: "2.0.0" })],
    [artifact, content],
  ]);
  process.env.REVIEW_TRACKER_NO_STDIO = "1";
  process.env.REVIEW_TRACKER_STATE_DIR = path.dirname(index);
  process.env.REVIEW_TRACKER_NO_FSYNC = "1";

  const readFile = fs.readFileSync;
  const exists = fs.existsSync;
  const open = fs.openSync;
  const close = fs.closeSync;
  const handles = new Map();
  t.mock.method(fs, "readFileSync", (file, ...args) => files.has(file) ? files.get(file) : readFile(file, ...args));
  t.mock.method(fs, "existsSync", (file) => files.has(file) || exists(file));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "openSync", (file, ...args) => {
    if (!String(file).startsWith(base + path.sep)) return open(file, ...args);
    const fd = handles.size + 1000;
    handles.set(fd, file);
    return fd;
  });
  t.mock.method(fs, "writeFileSync", (file, bytes) => files.set(handles.get(file) ?? file, bytes));
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });
  t.mock.method(fs, "closeSync", (fd) => {
    if (!handles.delete(fd)) close(fd);
  });
  t.mock.method(fs, "unlinkSync", (file) => files.delete(file));
  t.mock.method(fs, "rmSync", (file) => files.delete(file));

  const { tools } = await import("../server/review-tracker.mjs");
  assert.throws(
    () => tools.create_run.run({ name: "replacement", base_dir: base, lanes: ["codex"], snapshot, artifact_path: artifact }),
    /go back to the plugin version that created this run/,
  );
  assert.equal(files.has(copy), false, "a format refusal must not leave a new snapshot in review-run");
});
