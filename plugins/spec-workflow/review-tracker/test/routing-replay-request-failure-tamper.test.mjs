import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decide, ROUTING_POLICY } from "../server/router.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

const BIN = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../bin/routing.mjs",
);

test("replay detects a changed request-failure reason", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-reason-tamper-"));

  try {
    resetRouting();
    setFake({ throw: true });

    const request = validRequest("executor");
    const decision = decide(request);
    assert.equal(decision.fallback, "error");
    assert.match(decision.error_detail, /fake routing failure/);

    const tampered = { ...decision, fallback: "timeout" };
    const tracker = path.join(root, "tracker.json");
    fs.writeFileSync(tracker, JSON.stringify({
      tracker_format: 1,
      kind: "implement",
      routing: {
        mode: "live",
        menu: request.menu,
        ceiling: request.ceiling,
        policy_version: ROUTING_POLICY.version,
        decisions: [tampered],
      },
    }));

    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, [BIN, "replay", tracker], {
      encoding: "utf8",
      env,
    });

    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      decisions: 1,
      agree: 0,
      differ: 1,
      differing_ids: [decision.id],
    });
  } finally {
    resetRouting();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
