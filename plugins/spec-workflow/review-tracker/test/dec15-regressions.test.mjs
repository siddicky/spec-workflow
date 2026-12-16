import { test } from "node:test";
import assert from "node:assert/strict";
import { groupVerificationFailures, selectWave } from "../server/impl.mjs";
import { prerequisiteProbes } from "../server/env-preflight.mjs";
import { prerequisiteProblem } from "../server/orbstack.mjs";

test("first wave defers shared files in plan order, within a repository, and respects dependencies and capacity", () => {
  const tasks = [
    { id: "T-1", repo: "api", files: ["messaging/legacy-ingest.ts"] },
    { id: "T-2", repo: "api", files: ["messaging/legacy-ingest.ts"] },
    { id: "T-3", repo: "web", files: ["messaging/legacy-ingest.ts"] },
    { id: "T-4", repo: "api", files: ["other.ts"], depends_on: ["T-1"] },
    { id: "T-5", repo: "api", files: ["unrelated.ts"] },
  ];
  const wave = selectWave(tasks, { maxLanes: 2 });
  assert.deepEqual(wave.picked.map(({ task }) => task.id), ["T-1", "T-3"]);
  assert.match(wave.reasons["T-2"], /deferred_conflict.*T-1/);
  assert.match(wave.reasons["T-4"], /not_ready.*T-1/);
  assert.match(wave.reasons["T-5"], /deferred_cap/);
});

test("repair grouping requires equivalent complete evidence, keeps both commands and separates repositories", () => {
  const row = (cmd, fields = {}) => ({
    cmd, exit: 1, failure_evidence: { complete: true, sigs: ["not ok P-6.1 invalid fixture"] },
    ...fields,
  });
  const checks = [
    row("SR_REPO=tools node pins.mjs P-6.1"),
    row("SR_REPO=tools node pins.mjs all"),
    row("SR_REPO=other node pins.mjs all"),
    row("SR_REPO=tools node incomplete.mjs", { failure_evidence: { truncated: true, sigs: ["not ok P-6.1 invalid fixture"] } }),
  ];
  const groups = groupVerificationFailures(checks);
  assert.deepEqual(groups.map((group) => group.map(([cmd]) => cmd)), [
    checks.slice(0, 2).map(({ cmd }) => cmd), [checks[2].cmd], [checks[3].cmd],
  ]);
  assert.equal(groupVerificationFailures(checks, new Map([[checks[0].cmd, { refused: "baseline changed" }]])).length, 4);
});

test("preflight deduplicates prerequisites by service and keeps version and unknown dependencies visible", () => {
  const prerequisites = {
    files: [".claude/rules/media-library.md"],
    executables: [{ name: "/usr/local/bin/ffmpeg", version: "4.4.1" }],
  };
  const check = { service: "studio", argv: ["sh", "-c", "exit 1"], prerequisites };
  const result = prerequisiteProbes({ "P-6.5": check, "P-8.4": check, "P-8.3": { service: "studio", argv: ["sh"] } });
  assert.deepEqual(result.probes.map(({ kind, claims }) => [kind, claims]), [
    ["file", ["P-6.5", "P-8.4"]], ["version", ["P-6.5", "P-8.4"]], ["executable", ["P-6.5", "P-8.4"]],
  ]);
  assert.equal(result.unknown[0].claim, "P-8.3");
  assert.equal(prerequisiteProblem(prerequisites), null);
  assert.ok(prerequisiteProblem({ files: ["../secret"] }));
  assert.ok(prerequisiteProblem({ executables: [{ name: "ffmpeg", version: "[.*" }] }));
});
