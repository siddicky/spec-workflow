import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { decide, ROUTING_POLICY } from "../server/router.mjs";
import { BIN, setup } from "./routing-ac1011-flow.mjs";
import { validRequest } from "./routing-fixtures.mjs";

test("piped export writes all stored decisions before exiting", { timeout: 10000 }, async () => {
  const { root, TRACKER_FORMAT } = await setup("export-pipe");
  const request = validRequest("attester", {
    facts: { fixed_reason: "earlier attestation ran fixed settings" },
    state: {
      step_text: "A".repeat(4000),
      stakes: "B".repeat(1500),
      diffstat: Array.from({ length: 40 }, (_, i) => ({
        path: `src/${"file".repeat(41)}${i}.mjs`,
        added: 1,
        removed: 0,
      })),
    },
  });
  const decisions = Array.from({ length: 40 }, (_, i) => decide({
    ...request,
    id: `d-${i}`,
  }));
  const tracker = path.join(root, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({
    tracker_format: TRACKER_FORMAT,
    kind: "implement",
    routing: {
      mode: "live",
      menu: request.menu,
      ceiling: null,
      policy_version: ROUTING_POLICY.version,
      decisions,
    },
  }));

  const child = spawn(process.execPath, [BIN, "export", tracker], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  await Promise.race([once(child.stdout, "readable"), exited]);
  await Promise.race([exited, delay(500)]);

  let output = "";
  child.stdout.setEncoding("utf8");
  for await (const chunk of child.stdout) output += chunk;

  assert.deepEqual(await exited, [0, null]);
  const lines = output.trimEnd().split("\n");
  assert.equal(lines.length, decisions.length);
  assert.deepEqual(lines.map((line) => JSON.parse(line)), decisions);
});
