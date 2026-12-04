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

test("replay agrees with an untouched null-answer decision", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-null-answer-"));

  try {
    resetRouting();
    setFake({ raw_answers: null });

    const request = validRequest("executor");
    const decision = decide(request);
    assert.equal(decision.fallback, "invalid answer");
    assert.equal(decision.answers, null);
    assert.equal(decision.answers_received, null);

    const tracker = path.join(root, "tracker.json");
    fs.writeFileSync(tracker, JSON.stringify({
      tracker_format: 1,
      kind: "implement",
      routing: {
        mode: "live",
        menu: request.menu,
        ceiling: request.ceiling,
        policy_version: ROUTING_POLICY.version,
        decisions: [decision],
      },
    }));

    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, [BIN, "replay", tracker], {
      encoding: "utf8",
      env,
    });

    assert.equal(result.status, 0, result.stdout || result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      decisions: 1,
      agree: 1,
      differ: 0,
      differing_ids: [],
    });
  } finally {
    resetRouting();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
