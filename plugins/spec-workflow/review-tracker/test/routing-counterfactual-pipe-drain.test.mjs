import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { decide, ROUTING_POLICY } from "../server/router.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

const BIN = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../bin/routing.mjs",
);

test("counterfactual replay drains its JSON output before exiting", { timeout: 10000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-replay-pipe-"));

  try {
    resetRouting();
    setFake({ complexity: 1, capability: 1 });

    const request = validRequest("executor");
    const original = decide(request);
    assert.equal(original.fallback, undefined);
    assert.equal(original.routed.tier, "quick");

    const decisions = Array.from({ length: 120 }, (_, i) => ({
      ...original,
      id: `d-${String(i).padStart(3, "0")}-${"x".repeat(160)}`,
    }));

    const tracker = path.join(root, "tracker.json");
    const policy = path.join(root, "policy.json");
    fs.writeFileSync(tracker, JSON.stringify({
      tracker_format: 1,
      kind: "implement",
      routing: {
        mode: "live",
        menu: request.menu,
        ceiling: request.ceiling,
        policy_version: ROUTING_POLICY.version,
        decisions,
      },
    }));
    fs.writeFileSync(policy, JSON.stringify({ cut_standard: 0.2 }));

    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, [
      BIN,
      "replay",
      tracker,
      "--policy",
      policy,
    ], {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });

    const exited = once(child, "exit");
    await Promise.race([once(child.stdout, "readable"), exited]);
    await Promise.race([exited, delay(500)]);

    let output = "";
    child.stdout.setEncoding("utf8");
    for await (const chunk of child.stdout) output += chunk;

    assert.deepEqual(await exited, [0, null]);
    let parsed;
    assert.doesNotThrow(() => {
      parsed = JSON.parse(output);
    }, "exit 0 must provide complete JSON");
    assert.equal(parsed.decisions, decisions.length);
    assert.equal(parsed.counterfactual.length, decisions.length);
  } finally {
    resetRouting();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
