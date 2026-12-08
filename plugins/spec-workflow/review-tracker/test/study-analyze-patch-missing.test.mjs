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

test("reports patch availability even when the manifest cannot be parsed", (t) => {
  const dirs = { [root + "/runs"]: ["build"], [root + "/runs/build"]: ["1.json"] };
  const snapshot = {
    state: { run_id: "build", kind: "implement", status: "closed", outcome: "complete" },
    artifacts: [],
    code: [{ repo: "repo", status: "unavailable" }],
  };
  t.mock.method(fs, "existsSync", (file) => Object.hasOwn(dirs, file));
  t.mock.method(fs, "readdirSync", (file) => dirs[file]);
  t.mock.method(fs, "readFileSync", (file, encoding) => {
    const content = file === root + "/manifest.json" ? "{" : JSON.stringify(snapshot);
    return encoding ? content : Buffer.from(content);
  });
  const [row] = analyzeStudyV2(study, "/fixture").episodes;
  assert.ok(row.missing.includes("patch unavailable: repo"), JSON.stringify(row.missing));
});
