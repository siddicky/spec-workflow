import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { rosterDigest } from "../bin/study-canonical.mjs";
import { blindEpisodeV2 } from "../bin/study-packet.mjs";

test("a patch that is not valid UTF-8 is left out and listed as unavailable", (t) => {
  const archive = path.resolve("packet-test");
  const runs = path.join(archive, "runs");
  const bytes = Buffer.concat([
    Buffer.from("diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+"),
    Buffer.from([0xe9, 0x0a]),
  ]);
  const sha256 = (value) => createHash("sha256").update(value).digest("hex");
  const digest = sha256(bytes);
  const blob = `blobs/${digest}`;
  const episode = { episode_id: "episode", evaluator_id: "opaque-evaluator" };
  const manifest = {
    ...episode,
    study_id: "sample-study",
    roster_sha256: rosterDigest([episode]),
    task_id: "task",
    evaluation_protocol: "eval",
  };
  const study = {
    protocol: { study_id: manifest.study_id, arms: [] },
    roster_sha256: manifest.roster_sha256,
    episodes: [{ ...episode, manifest_sha256: sha256(JSON.stringify(manifest)) }],
  };
  const snapshot = {
    artifacts: [],
    state: {
      run_id: "i-build", kind: "implement", status: "closed",
      outcome: "complete", revision: 1,
    },
    code: [{
      repo: "repo", base_sha: "base", head_sha: "head",
      status: "captured", sha256: digest, blob,
    }],
  };
  const files = new Map([
    [path.join(archive, "manifest.json"), JSON.stringify(manifest)],
    [path.join(runs, "i-build", "1.json"), JSON.stringify(snapshot)],
    [path.join(archive, blob), bytes],
  ]);
  t.mock.method(fs, "existsSync", (name) => name === runs);
  t.mock.method(fs, "readdirSync", (name) => name === runs ? ["i-build"] : ["1.json"]);
  t.mock.method(fs, "statSync", () => ({ size: bytes.length }));
  t.mock.method(fs, "readFileSync", (name) => {
    assert.ok(files.has(name), `unexpected fixture path ${name}`);
    return files.get(name);
  });

  const packet = blindEpisodeV2(archive, study);
  assert.deepEqual(packet.patches, []);
  assert.ok(packet.missing.includes("patch unavailable: repo"));
  for (const p of packet.patches) assert.equal(sha256(p.patch), p.sha256, "packet text changed the archived patch bytes");
});
