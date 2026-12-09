import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { analyzeStudyV2 } from "../bin/study-analyze.mjs";

test("flags a changed manifest even when its replacement cannot be parsed", (t) => {
  const expected = createHash("sha256").update('{"episode_id":"e"}').digest("hex");
  const study = {
    assigned_at: "2026-01-02T00:00:00Z",
    protocol: { study_id: "pilot", evaluation_window_days: 1, arms: [{ arm_id: "a" }] },
    episodes: [{ episode_id: "e", arm_id: "a", manifest_sha256: expected }],
  };

  t.mock.method(fs, "existsSync", () => false);
  t.mock.method(fs, "readFileSync", (file, encoding) => {
    assert.equal(file, "/fixture/.episodes-v2/e/manifest.json");
    return encoding ? "{" : Buffer.from("{");
  });

  const [row] = analyzeStudyV2(study, "/fixture").episodes;
  assert.equal(row.outcome, "archive_missing");
  assert.deepEqual(row.departures, ["manifest differs from roster"]);
});
