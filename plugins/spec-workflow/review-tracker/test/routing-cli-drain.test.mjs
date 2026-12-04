// Every output path of bin/routing.mjs writes all of its output before it exits 0, to a reader that reads late, and exits
// non-zero when its reader is gone (model-routing plan step 9, AC-10 and AC-11).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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

// spawns the CLI with stdout on a pipe that is read only after `readAfterMs` (a slow reader), or never (the reader is gone)
const piped = async (args, { readAfterMs, close }) => {
  const child = spawn(process.execPath, [BIN, ...args], { env: env(), stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (c) => (stderr += c));
  const exited = once(child, "exit");
  if (close) child.stdout.destroy();
  else {
    await Promise.race([once(child.stdout, "readable"), exited]);
    await Promise.race([exited, delay(readAfterMs)]);
  }
  let output = "";
  if (!close) {
    child.stdout.setEncoding("utf8");
    for await (const chunk of child.stdout) output += chunk;
  }
  const [code] = await exited;
  return { code, output, stderr };
};

// more output than the pipe buffer and the reader's own buffer hold together, so the CLI cannot finish before the reader reads
const big = (d, n = 240) =>
  Array.from({ length: n }, (_, i) => ({ ...d, id: `d-${String(i).padStart(3, "0")}-${"x".repeat(600)}` }));

test("export writes every line before it exits, to a reader that reads late", { timeout: 30000 }, async () => {
  resetRouting();
  setFake({ complexity: 1, capability: 1 });
  const decisions = big(decide(validRequest("executor")));
  resetRouting();
  const { file } = trackerOf(decisions);
  const r = await piped(["export", file], { readAfterMs: 800 });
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
  const decisions = big(routed).map((d) => ({ ...d, routed: { ...d.routed, tier: "high" } }));
  const { file } = trackerOf(decisions);
  const r = await piped(["replay", file], { readAfterMs: 800 });
  assert.equal(r.code, 1, r.stderr);
  const out = JSON.parse(r.output);
  assert.equal(out.differ, decisions.length);
  assert.deepEqual(out.differing_ids, decisions.map((d) => d.id));
});

test("a reader that is gone gives a non-zero exit on every output path", { timeout: 30000 }, async () => {
  resetRouting();
  setFake({ complexity: 1, capability: 1 });
  const routed = decide(validRequest("executor"));
  resetRouting();
  const { root, file } = trackerOf(big(routed));
  const policy = path.join(root, "policy.json");
  fs.writeFileSync(policy, JSON.stringify({ cut_standard: 0.2 }));
  const report = trackerOf(big(routed).map((d) => ({ ...d, routed: { ...d.routed, tier: "high" } }))).file;
  for (const [name, args] of [
    ["export", ["export", file]],
    ["counterfactual replay", ["replay", file, "--policy", policy]],
    ["replay report", ["replay", report]],
  ]) {
    const r = await piped(args, { close: true });
    assert.equal(r.code, 2, `${name}: the exit code`);
    assert.match(r.stderr, /failed/i, `${name}: the failure is reported`);
  }
});
