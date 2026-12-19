import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerImplTools } from "../server/impl.mjs";

const outputFile = "/virtual/attest.out.md";
const stake = "An exported multi-track file whose master box is wrong.";
const edge = { rating: "EDGE", trigger: "a multi-track export", signal: "wrong box" };

function block(id, {
  file = `tests/r${id}.test.mjs`,
  cmd = `node --test ${file}`,
  quote = stake,
  body = 'import test from "node:test";\ntest("fixture", () => { throw Error("wrong box"); });',
} = {}) {
  return [
    `REPRO R-${id}: wrong box`, `FILE: ${file}`, `CMD: ${cmd}`,
    `CITES: STAKES — "${quote}"`,
    `REALISM: EDGE — trigger: ${edge.trigger}; signal: ${edge.signal}`,
    "```js", body, "```", "",
  ].join("\n");
}

async function record(t, blocks, {
  earlier = false, stance = "PARTIAL", citeOn = true, hasAc = true, exists = null, stakes = stake,
} = {}) {
  const text = blocks.join("") + (earlier ? "PRIOR L-1#1: FIXED — verified\n" : "") +
    `PLAN: FOLLOWS\nATTEST T-1: ${stance} — reviewed\n`;
  const iter = earlier ? 2 : 1;
  const task = {
    id: "T-1", status: "assigned", local_checks: [], ac_refs: hasAc ? ["AC-1"] : [], history: [],
  };
  const lane = {
    id: "L-1", task_id: task.id, wave: 1, executor: "claude", status: "attesting",
    iterations: iter, worktree: "/virtual/worktree", last_head_sha: "b",
    history: [
      ...(earlier ? [{ attest: "PARTIAL", reviewed_iter: 1, ts: "2026-01-01T00:00:00Z" }] : []),
      { iter, head_sha: "b" },
    ],
    attest: { lane: "codex", snapshot: "b", iteration: iter, flags: [], output_file: outputFile },
  };
  const state = {
    handover: 1, rules: 2, repo: "/virtual/repo", runtime: {},
    proof_reasons: { "T-1": "fixture claim exempt" }, stakes: [stakes],
    monotonic_gate: true, plan_adherence: true, repro_cite: citeOn, repro_container: { on: true },
    protected_paths: ["tests/protected.test.mjs"], acs: [{ ac: "AC-1" }],
    tasks: [task], lanes: [lane], wave: 1, waves: [{ n: 1 }], lane_iter_cap: 5,
  };
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error,
    git: (_repo, args) => args[0] === "cat-file" && args.at(-1) === `b:${exists}` ? "" : null,
    loadRun: () => state,
    requireOpen() {},
    laneBase: (vendor) => vendor,
    nowIso: () => "2026-01-02T00:00:00Z",
    pushEvent() {},
    saveRun() {},
    runtimeStore: {
      blockedRepro: (_runId, details) => ({
        receipt: { repro: { class: "unresolved" }, reason: details.reason },
      }),
      evidenceBytes: () => null,
    },
  });
  const read = fs.readFileSync.bind(fs);
  t.mock.method(fs, "readFileSync", (file, ...opts) => file === outputFile ? text : read(file, ...opts));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", () => {});
  const result = await tools.record_lane_attest.run({ run_id: "fixture", lane_id: lane.id });
  return { result, task };
}

test("a second PARTIAL stays open when an EDGE+STAKES block was never filed", async (t) => {
  const existingFile = "tests/already.test.mjs";
  const cases = [
    ["existing file", [block(1, { file: existingFile })], existingFile],
    ["invalid runner command", [block(1, { cmd: "node --test other.mjs" })]],
    ["invalid test path", [block(1, { file: "src/code.mjs" })]],
    ["protected file", [block(1, { file: "tests/protected.test.mjs" })]],
    ["oversized test", [block(1, { body: "// " + "x".repeat(102400) })]],
    ["overflow after five notes", Array.from({ length: 6 }, (_, i) => block(i + 1))],
  ];
  for (const [name, blocks, exists] of cases) {
    await t.test(name, async (t) => {
      const { result } = await record(t, blocks, { earlier: true, exists });
      assert.notEqual(result.task_status, "done", JSON.stringify(result));
    });
  }
});

test("filing an EDGE+STAKES note preserves its metadata", async (t) => {
  await t.test("a rejected citation retains trigger and signal", async (t) => {
    const { task } = await record(t, [block(1, { quote: "words missing from the plan" })]);
    assert.deepEqual(task.repro_notes[0].realism, edge);
  });

  await t.test("a long valid quotation is retained", async (t) => {
    const quote = "An exported multi-track file whose master box is wrong, even with " +
      "an extra track and ancillary metadata, ".repeat(8) + "after normalisation.";
    const { task } = await record(t, [block(1, { quote })], { stakes: quote });
    assert.equal(task.repro_notes[0].stakes_quote, quote);
  });
});

test("flagged runs file valid EDGE+STAKES notes across attestation settings", async (t) => {
  await t.test("a FIXED attestation for a task with no AC", async (t) => {
    const { task } = await record(t, [block(1)], { hasAc: false, stance: "FIXED" });
    assert.deepEqual(task.repro_notes?.map((note) => note.cites_stakes), [true]);
  });

  await t.test("a two-block PARTIAL with citation enforcement disabled", async (t) => {
    const { task } = await record(t, [block(1), block(2)], { citeOn: false });
    assert.deepEqual(task.repros ?? [], []);
    assert.deepEqual(task.repro_notes?.map((note) => note.cites_stakes), [true, true]);
  });
});
