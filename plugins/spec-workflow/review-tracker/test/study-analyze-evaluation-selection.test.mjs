import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { blindEpisodeV2 } from "../bin/study-packet.mjs";
import { analyzeStudyV2 } from "../bin/study-analyze.mjs";

test("keeps the last valid evaluation after a newer observation fails validation", (t) => {
  const archive = "/fixture";
  const root = "/fixture/.episodes-v2/episode";
  const study = {
    assigned_at: "2026-01-02T00:00:00Z",
    roster_sha256: "roster",
    protocol: {
      study_id: "pilot", evaluation_protocol: "protocol",
      evaluation_window_days: 2, arms: [{ arm_id: "arm-a" }],
    },
    episodes: [{ episode_id: "episode", arm_id: "arm-a", evaluator_id: "judge-1" }],
  };
  const records = {
    [root + "/manifest.json"]: {
      study_id: "pilot", episode_id: "episode",
      roster_sha256: "roster", evaluation_protocol: "protocol",
    },
    [root + "/runs/build/1.json"]: {
      artifacts: [],
      state: { run_id: "build", kind: "implement", status: "closed", outcome: "complete" },
    },
  };
  const dirs = { [root + "/runs"]: ["build"], [root + "/runs/build"]: ["1.json"] };
  t.mock.method(fs, "existsSync", (name) => Object.hasOwn(dirs, name));
  t.mock.method(fs, "readdirSync", (name) => dirs[name]);
  t.mock.method(fs, "readFileSync", (name, encoding) => {
    assert.ok(Object.hasOwn(records, name), name);
    const json = JSON.stringify(records[name]);
    return encoding ? json : Buffer.from(json);
  });
  const packet = blindEpisodeV2(root, study);
  const data = {
    schema_version: 2, evaluator_id: packet.evaluator_id, protocol: packet.evaluation_protocol,
    protocol_sha256: packet.protocol_sha256, packet_sha256: packet.packet_sha256,
    patch_sha256: [], final_revisions: packet.final_revisions, verified_delivery: true,
    findings: [], evidence: "checks passed",
  };
  dirs[root + "/observations"] = ["early.json", "later.json"];
  records[root + "/observations/early.json"] = {
    id: "early", kind: "evaluation", source: "external",
    recorded_at: "2026-01-02T00:01:00Z", data,
  };
  records[root + "/observations/later.json"] = {
    id: "later", kind: "evaluation", source: "external",
    recorded_at: "2026-01-02T00:02:00Z", data: { ...data, packet_sha256: "0".repeat(64) },
  };
  const [row] = analyzeStudyV2(study, archive).episodes;
  assert.match(row.diagnostics[0], /evaluation later: evaluation bound to a different artifact/);
  assert.equal(row.evaluation_id, "early");
});
