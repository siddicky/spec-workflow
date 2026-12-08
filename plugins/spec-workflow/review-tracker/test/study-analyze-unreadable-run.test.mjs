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

test("retains measured intervention time when a run directory is unreadable", (t) => {
  const dirs = { [root + "/runs"]: ["broken"], [root + "/observations"]: ["time.json"] };
  t.mock.method(fs, "existsSync", (file) => Object.hasOwn(dirs, file));
  t.mock.method(fs, "readdirSync", (file) => {
    if (file === root + "/runs/broken") throw new Error("EACCES: run directory unreadable");
    return dirs[file];
  });
  t.mock.method(fs, "readFileSync", (file, encoding) => {
    const content = JSON.stringify(file === root + "/manifest.json" ? { episode_id: "e" } : {
      id: "time", kind: "intervention", source: "operator", recorded_at: "2026-01-02T00:01:00Z",
      data: { duration_sec: 120 },
    });
    return encoding ? content : Buffer.from(content);
  });
  const [row] = analyzeStudyV2(study, "/fixture").episodes;
  assert.equal(row.measured_human_sec, 120);
});
