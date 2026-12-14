import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { compileFunction } from "node:vm";
import { pinRan } from "./routing-pins.mjs";
import { decide } from "../server/router.mjs";
import { resetRouting, setFake, validRequest } from "./routing-fixtures.mjs";

const RT = fileURLToPath(new URL("..", import.meta.url));
const pinFile = fileURLToPath(new URL("./routing-ac14.test.mjs", import.meta.url));
const source = fs.readFileSync(pinFile, "utf8");
const pinTests = source.slice(source.indexOf('\ntest("P-14.1 '));
const registerPins = compileFunction(pinTests, [
  "test", "both", "assert", "pinRan", "RT", "path", "spawnSync",
]);

// Feed the real replay CLI an in-memory tracker through stdin.
const replayWithTracker = `
  import fs from "node:fs";
  import { pathToFileURL } from "node:url";
  const target = process.argv[3];
  const read = fs.readFileSync;
  const tracker = read(0, "utf8");
  fs.readFileSync = (file, ...args) => file === target ? tracker : read(file, ...args);
  await import(pathToFileURL(process.argv[1]));
`;

test("P-14.3 refuses two executor decisions for the same first assignment", async (t) => {
  resetRouting();
  const baseMenu = validRequest("executor").menu;
  const menu = { claude: baseMenu.claude, codex: baseMenu.codex };
  const decision = (point, taskId, score) => {
    setFake({ complexity: score, capability: score });
    const fixed = point === "executor"
      ? { vendor: "claude", model: null, effort: "high" }
      : { vendor: "codex", model: null, effort: "medium" };
    return decide(validRequest(point, { menu, fixed, task_id: taskId, state: { task_id: taskId } }));
  };
  const first = decision("executor", "T-1", 0);
  const second = decision("executor", "T-2", 4);
  const attesters = [decision("attester", "T-1", 0), decision("attester", "T-2", 4)];

  async function checkPin(secondRecord) {
    const liveState = {
      tracker_format: 1,
      executor: "claude",
      routing: { menu, decisions: [first, secondRecord, ...attesters] },
    };
    const b = {
      liveState,
      liveLog: { count: () => 6 },
      attestCommands: attesters.map((d) => `node codex-companion.mjs task --read-only --effort ${d.ran.effort}`),
      liveReport: "## Routing\n",
      live: { state_file: pinFile },
    };
    let runPin, credited = false;
    registerPins((name, body) => {
      if (name.startsWith("P-14.3 ")) runPin = body;
    }, async () => b, assert, () => { credited = true; }, RT, path,
    (node, args, options) => spawnSync(process.execPath, ["--input-type=module", "-e", replayWithTracker, ...args], {
      ...options, input: JSON.stringify(liveState),
    }));
    assert.equal(typeof runPin, "function");
    try {
      await runPin({});
    } catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error;
      if (secondRecord === second) throw error;
    }
    return credited;
  }

  assert.equal(await checkPin(second), true, "the valid pair must get credit");
  assert.equal(await checkPin({ ...first, id: second.id }), false,
    "P-14.3 credited T-1 twice with no executor decision for T-2");
  pinRan(t, "R:routing-repro-ac14-duplicate-executor");
});
