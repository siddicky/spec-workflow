import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { checkCandidate } from "../bin/study-candidate.mjs";

test("reports every declared held-out path even when declarations share an ID and digest", (t) => {
  const fixture = fs.mkdtempSync(path.join(process.cwd(), ".candidate-path-repro-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));

  const repo = path.join(fixture, "candidate");
  fs.mkdirSync(repo);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args) => execFileSync(
    "git",
    ["-C", repo, "-c", "commit.gpgsign=false", "-c", "user.name=Fixture",
      "-c", "user.email=fixture@example.invalid", ...args],
    { env, encoding: "utf8" },
  ).trim();

  git("init", "-q");
  fs.writeFileSync(path.join(repo, "first.txt"), "Different bytes at the declared path\n");
  git("add", "--", "first.txt");
  git("commit", "-qm", "fixture");

  const declaration = {
    id: "held-1",
    role: "held_out",
    sha256: createHash("sha256").update("Frozen held-out bytes\n").digest("hex"),
  };
  const heldOut = [
    { ...declaration, path: "first.txt" },
    { ...declaration, path: "absent.txt" },
  ];
  const study = {
    schema_version: 2,
    protocol: { study_id: "fixture-study", held_out: heldOut },
    held_out: heldOut,
    episodes: [{
      episode_id: "episode-1",
      task_file: null,
      task_revision: { base_sha: git("rev-parse", "HEAD"), task_sha256: null },
    }],
  };

  assert.deepEqual(
    checkCandidate(study, path.join(fixture, "study"), "episode-1", repo,
      path.join(fixture, "archives")),
    {
      ok: false,
      problems: [{ kind: "held_out_path", id: "held-1", path: "first.txt", source: "tree" }],
    },
  );
});
