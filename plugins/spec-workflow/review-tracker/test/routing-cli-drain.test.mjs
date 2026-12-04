// Every output path of bin/routing.mjs writes all of its output before it exits 0, and exits non-zero when its reader is
// gone (model-routing plan step 9, AC-10 and AC-11). The output of each test is larger than a pipe buffer: whatever the CLI
// still had queued when it exited is missing from what its reader got.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decide, ROUTING_POLICY } from "../server/router.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "routing.mjs");

const MENU = validRequest("executor").menu;
const trackerOf = (decisions) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-drain-"));
  const file = path.join(root, "tracker.json");
  fs.writeFileSync(file, JSON.stringify({ tracker_format: 1, kind: "implement", routing: { mode: "live", menu: MENU, ceiling: null, policy_version: ROUTING_POLICY.version, decisions } }));
  return { root, file };
};
const env = () => {
  const e = { ...process.env };
  delete e.NODE_TEST_CONTEXT;
  return e;
};
const start = (args, stdout) =>
  spawn(process.execPath, [BIN, ...args], { env: env(), stdio: ["ignore", stdout, "pipe"] });
const stderrOf = (child) => {
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (c) => (stderr += c));
  return () => stderr;
};

// The CLI's output, collected from its first byte. A reader that attaches only later can lose what it had buffered once the
// child has exited (Node flushes a child's stdio at its exit), and that loss would be the reader's, not the CLI's.
const collected = async (args) => {
  const child = start(args, "pipe");
  const stderr = stderrOf(child);
  const chunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk));
  const [code, signal] = await once(child, "exit");
  return { code, signal, output: Buffer.concat(chunks).toString("utf8"), stderr: stderr() };
};

// The CLI's exit with a reader that is gone: its stdout pipe is closed as it starts.
const withoutReader = async (args) => {
  const child = start(args, "pipe");
  const stderr = stderrOf(child);
  child.stdout.destroy();
  const [code] = await once(child, "exit");
  return { code, stderr: stderr() };
};

const ids = (n) => Array.from({ length: n }, (_, i) => `d-${String(i).padStart(3, "0")}-${"x".repeat(600)}`);
const withIds = (d, n) => ids(n).map((id) => ({ ...d, id }));

test("export writes every line before it exits, with more output than a pipe buffer holds", { timeout: 30000 }, async () => {
  resetRouting();
  setFake({ complexity: 1, capability: 1 });
  const decisions = withIds(decide(validRequest("executor")), 240);
  resetRouting();
  const { file } = trackerOf(decisions);
  const r = await collected(["export", file]);
  assert.equal(r.code, 0, r.stderr);
  const lines = r.output.split("\n").filter(Boolean);
  assert.equal(lines.length, decisions.length, "every decision is one whole line");
  assert.deepEqual(lines.map((line) => JSON.parse(line).id), decisions.map((d) => d.id));
});

test("a replay report with many long differing ids is written whole before it exits", { timeout: 30000 }, async () => {
  resetRouting();
  setFake({ complexity: 1, capability: 1 });
  const routed = decide(validRequest("executor"));
  resetRouting();
  const decisions = withIds(routed, 240).map((d) => ({ ...d, routed: { ...d.routed, tier: "high" } }));
  const { file } = trackerOf(decisions);
  const r = await collected(["replay", file]);
  assert.equal(r.code, 1, r.stderr);
  const out = JSON.parse(r.output);
  assert.equal(out.differ, decisions.length);
  assert.deepEqual(out.differing_ids, decisions.map((d) => d.id));
});

test("counterfactual replay writes its whole JSON before it exits", { timeout: 30000 }, async () => {
  resetRouting();
  setFake({ complexity: 1, capability: 1 });
  const routed = decide(validRequest("executor"));
  resetRouting();
  const decisions = withIds(routed, 240);
  const { root, file } = trackerOf(decisions);
  const policy = path.join(root, "policy.json");
  fs.writeFileSync(policy, JSON.stringify({ cut_standard: 0.2 }));
  const r = await collected(["replay", file, "--policy", policy]);
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.output);
  assert.equal(out.decisions, decisions.length);
  assert.equal(out.counterfactual.length, decisions.length);
});

test("a reader that is gone gives a non-zero exit on every output path", { timeout: 30000 }, async () => {
  resetRouting();
  setFake({ complexity: 1, capability: 1 });
  const routed = decide(validRequest("executor"));
  resetRouting();
  const { root, file } = trackerOf(withIds(routed, 240));
  const policy = path.join(root, "policy.json");
  fs.writeFileSync(policy, JSON.stringify({ cut_standard: 0.2 }));
  const report = trackerOf(withIds(routed, 240).map((d) => ({ ...d, routed: { ...d.routed, tier: "high" } }))).file;
  for (const [name, args] of [
    ["export", ["export", file]],
    ["counterfactual replay", ["replay", file, "--policy", policy]],
    ["replay report", ["replay", report]],
  ]) {
    const r = await withoutReader(args);
    assert.equal(r.code, 2, `${name}: the exit code`);
    assert.match(r.stderr, /failed/i, `${name}: the failure is reported`);
  }
});
