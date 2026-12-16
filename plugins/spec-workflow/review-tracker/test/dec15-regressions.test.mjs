import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpRoot } from "./helpers/realign.mjs";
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
  const result = prerequisiteProbes([
    ["P-6.5", check],
    ["P-8.4", check],
    ["P-6.5", check],
    ["P-8.3", { service: "studio", argv: ["sh"] }],
  ]);
  assert.deepEqual(result.probes.map(({ kind, claims }) => [kind, claims]), [
    ["file", ["P-6.5", "P-8.4"]], ["version", ["P-6.5", "P-8.4"]], ["executable", ["P-6.5", "P-8.4"]],
  ]);
  assert.equal(result.unknown[0].claim, "P-8.3");
  assert.equal(prerequisiteProblem(prerequisites), null);
  assert.ok(prerequisiteProblem({ files: ["../secret"] }));
  assert.ok(prerequisiteProblem({ executables: [{ name: "ffmpeg", version: "[.*" }] }));
});

test("preflight only infers executables for bare commands", () => {
  const checks = ["scripts/verify-ingest.sh", "./bin/run", "node_modules/.bin/x", "/app/bin/run", "node"].map((cmd, index) => [
    `AC-${index + 1}`, { service: "web", argv: [cmd], prerequisites: { files: [".env.example"] } },
  ]);
  assert.deepEqual(prerequisiteProbes(checks).probes.map(({ kind, name }) => [kind, name]), [
    ["file", ".env.example"], ["executable", "node"],
  ]);
});

test("a verification command and a local check can share a repair using the complete TAP logs", () => {
  const root = tmpRoot("rt-grouped-tap-");
  const failure = (message, ms) => [
    "TAP version 13",
    "not ok 1 - P-6.1 clean fixture exits 0",
    "  ---",
    `  duration_ms: ${ms}`,
    "  location: 'test/readonly.test.mjs:38:1'",
    "  failureType: 'testCodeFailure'",
    `  error: '${message}'`,
    "  ...",
    "1..1",
    "# tests 1",
    "# fail 1",
    `# duration_ms ${ms + 1}`,
    "",
  ].join("\n");
  const row = (cmd, ms, message = "invalid fixture") => {
    const log = path.join(root, `${cmd}.log`);
    fs.writeFileSync(log, failure(message, ms));
    return { cmd, log, exit: 1 };
  };
  const checks = [row("full", 930), row("local", 928), row("unrelated", 928, "unexpected output")];
  checks[0].failure_evidence = { complete: true, sigs: ["ERR_ASSERTION"] };
  const grouped = groupVerificationFailures(checks, new Map(), root);
  assert.deepEqual(grouped.map((group) => group.map(([cmd]) => cmd)), [["full", "local"], ["unrelated"]]);
});
