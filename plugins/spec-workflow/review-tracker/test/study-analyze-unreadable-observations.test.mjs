import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { analyzeStudyV2 } from "../bin/study-analyze.mjs";

const root = "/fixture/.episodes-v2/e";
const study = {
  assigned_at: "2026-01-02T00:00:00Z",
  protocol: { study_id: "pilot", evaluation_window_days: 1, arms: [{ arm_id: "arm-a" }] },
  episodes: [{ episode_id: "e", arm_id: "arm-a" }],
};

test("an unreadable observations directory blanks human time but keeps patch availability from the run state", (t) => {
  const dirs = { [root + "/runs"]: ["build"], [root + "/runs/build"]: ["1.json"], [root + "/observations"]: [] };
  const snapshot = { state: { run_id: "build", kind: "implement", status: "closed", outcome: "complete" }, artifacts: [], code: [{ repo: "repo", status: "unavailable" }] };
  t.mock.method(fs, "existsSync", (file) => Object.hasOwn(dirs, file));
  t.mock.method(fs, "readdirSync", (file) => {
    if (file === root + "/observations") throw new Error("EACCES: observations unreadable");
    return dirs[file];
  });
  t.mock.method(fs, "readFileSync", (file, encoding) => {
    const content = file === root + "/manifest.json" ? "{" : JSON.stringify(snapshot);
    return encoding ? content : Buffer.from(content);
  });
  const [row] = analyzeStudyV2(study, "/fixture").episodes;
  assert.equal(row.measured_human_sec, null);
  assert.deepEqual(row.decisions, []);
  assert.ok(row.missing.includes("patch unavailable: repo"));
  assert.ok(row.diagnostics.length > 0 || row.capture_diagnostics.some((d) => d.status === "unreadable"));
});
