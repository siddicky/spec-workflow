import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { keepRecord } from "../server/run-records.mjs";

test("a report copy failure preserves the last successful tracker snapshot", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-record-preserve-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const stateDir = path.join(root, "state");
  const run = { run_id: "i-example", tracker_file: path.join(root, "tracker.json") };
  const report = path.join(root, "report.md");
  const folder = path.join(stateDir, "records", run.run_id);
  const copy = path.join(folder, "tracker.json");

  fs.writeFileSync(run.tracker_file, JSON.stringify({ run_id: run.run_id, status: "open" }));
  assert.equal(keepRecord({ stateDir, run, report }), null);
  const previous = fs.readFileSync(copy, "utf8");

  const closed = JSON.stringify({ run_id: run.run_id, status: "closed" });
  const reportText = `- run: ${run.run_id}\n- outcome: **aborted**\n`;
  fs.writeFileSync(run.tracker_file, closed);
  fs.writeFileSync(report, reportText);
  fs.mkdirSync(path.join(folder, "report.md"));

  assert.match(keepRecord({ stateDir, run, report }), /report\.md/);
  assert.equal(fs.readFileSync(run.tracker_file, "utf8"), closed);
  assert.equal(fs.readFileSync(report, "utf8"), reportText);
  assert.equal(fs.readFileSync(copy, "utf8"), previous);
});
