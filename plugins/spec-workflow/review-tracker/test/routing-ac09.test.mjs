// AC-9 (model-routing plan, step 2): the state sent to TypeSafe holds only the IC-5 allow-list of the decision point (spec D13).
// Run it through `node test/routing-pins.mjs AC-9`. Expected objects are written out here, not read from the production schema.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, startLog, validRequest } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { buildLaneState, decide } = await import(path.join(HERE, "..", "server", "router.mjs"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac09-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

const EXECUTOR_KEYS = ["point", "task_id", "title", "step_text", "files", "stakes", "role", "iteration", "reviews", "streak", "integrity_flags"];
const ATTESTER_KEYS = [...EXECUTOR_KEYS, "diffstat", "tests_docs_only"];
const SENTINELS = ["SENTINEL_HUNK", "SENTINEL_OUT", "SENTINEL_SECRET", "/SENTINEL/PATH", "SENTINEL_PROMPT", "SENTINEL_ROW"];
const input = {
  task_id: "T-1",
  title: "Add a thing",
  step_text: "Add the thing.",
  files: ["src/a.mjs"],
  stakes: "never break X",
  role: "attester",
  iteration: 2,
  reviews: 1,
  streak: 1,
  integrity_flags: 0,
  diffstat: [{ path: "src/a.mjs", added: 3, removed: 1, hunk: "SENTINEL_ROW" }, { path: "bin/blob", added: null, removed: null, hunk: "SENTINEL_ROW" }],
  tests_docs_only: false,
  diff_hunks: "SENTINEL_HUNK",
  executor_output: "SENTINEL_OUT",
  env: { TOKEN: "SENTINEL_SECRET" },
  repo_path: "/SENTINEL/PATH",
  prompt: "SENTINEL_PROMPT",
};

test("P-9.1 buildLaneState carries exactly the allow-list of its point and none of the sentinels", (t) => {
  const attester = buildLaneState(input, "attester");
  assert.deepEqual(attester, {
    point: "attester",
    task_id: "T-1",
    title: "Add a thing",
    step_text: "Add the thing.",
    files: ["src/a.mjs"],
    stakes: "never break X",
    role: "attester",
    iteration: 2,
    reviews: 1,
    streak: 1,
    integrity_flags: 0,
    diffstat: [{ path: "src/a.mjs", added: 3, removed: 1 }, { path: "bin/blob", added: null, removed: null }],
    tests_docs_only: false,
  });
  assert.deepEqual(Object.keys(attester).sort(), [...ATTESTER_KEYS].sort());
  const executor = buildLaneState({ ...input, role: "executor" }, "executor");
  assert.deepEqual(Object.keys(executor).sort(), [...EXECUTOR_KEYS].sort());
  assert.equal(executor.diffstat, undefined);
  assert.equal(executor.tests_docs_only, undefined);
  for (const text of [JSON.stringify(attester), JSON.stringify(executor)]) for (const s of SENTINELS) assert.ok(!text.includes(s), `${s} leaked`);
  pinRan(t, "P-9.1");
});

test("P-9.2 a 9,000-character step text is clipped to 4,000 and 3,000 characters of Stakes to 1,500", (t) => {
  const step = "s".repeat(4000) + "t".repeat(5000);
  const stakes = "k".repeat(1500) + "m".repeat(1500);
  const state = buildLaneState({ ...input, step_text: step, stakes }, "executor");
  assert.equal(state.step_text, "s".repeat(4000));
  assert.equal(state.stakes, "k".repeat(1500));
  // a state that was not built by the builder is clipped the same way before it is sent
  resetRouting();
  const log = startLog(tmp);
  decide(validRequest("executor", { state: { step_text: step, stakes } }));
  const sent = log.lines()[0].state;
  assert.equal(sent.step_text.length, 4000);
  assert.equal(sent.stakes.length, 1500);
  resetRouting();
  pinRan(t, "P-9.2");
});

test("P-9.3 the logged request of an executor decision has exactly the executor keys, an attester's the attester keys", (t) => {
  resetRouting();
  const log = startLog(tmp);
  const e = decide(validRequest("executor"));
  const a = decide(validRequest("attester"));
  assert.equal(e.fallback, undefined);
  assert.equal(a.fallback, undefined);
  const [first, second] = log.lines();
  assert.deepEqual(Object.keys(first.state).sort(), [...EXECUTOR_KEYS].sort());
  assert.deepEqual(Object.keys(second.state).sort(), [...ATTESTER_KEYS].sort());
  assert.deepEqual(Object.keys(e.state).sort(), [...EXECUTOR_KEYS].sort());
  resetRouting();

  // the sentinel-bearing fixture goes through decide with the log on and a SENTINEL value in process.env: the complete logged
  // request holds none of the sentinels, whether the state came from the builder or carries the excluded fields itself
  const sentinelLog = startLog(tmp);
  process.env.SENTINEL_ENV_TOKEN = "SENTINEL_SECRET";
  try {
    for (const point of ["executor", "attester"]) {
      const built = buildLaneState({ ...input, role: point }, point);
      const raw = { ...built, diff_hunks: input.diff_hunks, executor_output: input.executor_output, env: input.env, repo_path: input.repo_path, prompt: input.prompt };
      for (const [label, state] of [["built", built], ["raw", raw]]) {
        const before = sentinelLog.count();
        const d = decide(validRequest(point, { state }));
        assert.equal(d.fallback, undefined, `${point} ${label}: ${d.fallback} ${d.invalid_field}`);
        const sent = sentinelLog.lines().slice(before);
        assert.equal(sent.length, 1, `${point} ${label}: one request`);
        const text = JSON.stringify(sent[0]);
        for (const s of SENTINELS) assert.ok(!text.includes(s), `${point} ${label}: ${s} reached the request`);
        assert.ok(!text.includes(process.env.SENTINEL_ENV_TOKEN), `${point} ${label}: the env value reached the request`);
        assert.deepEqual(Object.keys(sent[0].state).sort(), [...(point === "executor" ? EXECUTOR_KEYS : ATTESTER_KEYS)].sort(), `${point} ${label}`);
        // the built allow-listed values did arrive
        assert.equal(sent[0].state.stakes, "never break X");
        assert.equal(sent[0].state.step_text, "Add the thing.");
      }
    }
  } finally {
    delete process.env.SENTINEL_ENV_TOKEN;
    resetRouting();
  }

  // spec AC-9: sentinels in the step text past the clip (character 4,000) and in the Stakes past its clip (character 1,500)
  // appear nowhere in the serialized request, not only not in the step_text / stakes fields
  const STEP_TAIL = "SENTINEL_STEP_TAIL";
  const STAKES_TAIL = "SENTINEL_STAKES_TAIL";
  const HEAD = "HEADMARK";
  const longStep = "s".repeat(100) + HEAD + "s".repeat(3892) + STEP_TAIL + "t".repeat(9000 - 4000 - STEP_TAIL.length);
  const longStakes = "k".repeat(50) + HEAD + "k".repeat(1442) + STAKES_TAIL + "m".repeat(1500);
  assert.equal(longStep.length, 9000);
  assert.equal(longStep.indexOf(STEP_TAIL), 4000);
  assert.equal(longStakes.indexOf(STAKES_TAIL), 1500);
  const clipLog = startLog(tmp);
  try {
    for (const point of ["executor", "attester"]) {
      const built = buildLaneState({ ...input, role: point, step_text: longStep, stakes: longStakes }, point);
      for (const [label, state] of [["built", built], ["raw", { ...built, step_text: longStep, stakes: longStakes }]]) {
        const before = clipLog.count();
        const d = decide(validRequest(point, { state }));
        assert.equal(d.fallback, undefined, `${point} ${label}: ${d.fallback} ${d.invalid_field}`);
        const sent = clipLog.lines().slice(before);
        assert.equal(sent.length, 1, `${point} ${label}: one request`);
        const text = JSON.stringify(sent[0]);
        for (const s of [STEP_TAIL, STAKES_TAIL]) {
          assert.ok(!text.includes(s), `${point} ${label}: ${s} reached the request`);
          assert.ok(!JSON.stringify(d).includes(s), `${point} ${label}: ${s} reached the decision`);
        }
        assert.ok(!text.includes("t".repeat(50)) && !text.includes("m".repeat(50)), `${point} ${label}: clipped text reached the request`);
        // the first 4,000 characters of the step and the first 1,500 of the Stakes are still sent
        assert.equal(sent[0].state.step_text, longStep.slice(0, 4000), `${point} ${label}`);
        assert.equal(sent[0].state.stakes, longStakes.slice(0, 1500), `${point} ${label}`);
        assert.ok(sent[0].state.step_text.includes(HEAD));
      }
    }
  } finally {
    resetRouting();
  }
  pinRan(t, "P-9.3");
});
