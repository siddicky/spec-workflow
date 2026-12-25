import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";

const env = setupTestEnv("rt-orch-");
after(env.cleanup);

const {
  REPLAN_AFTER_DEFAULT,
  capSummary,
  replanFor,
  replanAll,
  reviewBoard,
  parsePrior,
  parseDiscoveries,
  resumeNote,
  nextActions,
  executorSection,
  attesterSection,
} = await import("../server/orchestration.mjs");
const {
  classifyEvent,
  recordEvent,
  sweep,
  analyzeReady,
  readyIntervals,
  readySummary,
  readyBrief,
} = await import("../server/ready-time.mjs");
const { expandTemplate } = await import("../bin/decider.mjs");
const { readRexSidecar, rexField, writeLaneMeta } = await import("../server/rex.mjs");

describe("orchestration helpers", () => {
  test("capSummary, parsePrior, and parseDiscoveries", () => {
    const long = "a".repeat(2000);
    assert.ok(capSummary(long).length < long.length);
    assert.equal(capSummary("   "), null);

    const priors = parsePrior("PRIOR L-1#1: FIXED — src/a.mjs already handles retries\nOTHER line\n");
    assert.ok(Array.isArray(priors) && priors.length >= 1);

    const disc = parseDiscoveries("DISCOVERY: timeout | drops request | src/a.mjs:10\n");
    assert.equal(disc.length, 1);
  });

  test("replanFor, replanAll, reviewBoard, and prompt sections", () => {
    const state = {
      replan_after: REPLAN_AFTER_DEFAULT,
      tasks: [{ id: "T-1", title: "Fix bug", status: "active" }],
      lanes: [
        {
          id: "L-1",
          task_id: "T-1",
          status: "returned",
          iterations: [{ n: 1, verdict: "PARTIAL", summary: "still fails" }],
        },
      ],
      waves: [],
    };
    const r = replanFor(state, state.tasks[0], env.root);
    assert.ok(r === null || typeof r === "object");
    const all = replanAll(state, env.root);
    assert.ok(all instanceof Set || (all && typeof all === "object"));
    const board = reviewBoard(state, state.tasks[0], env.root);
    assert.ok(board === null || typeof board === "object");
    assert.ok(Array.isArray(executorSection(state, state.tasks[0], env.root)));
    const att = attesterSection(state, state.tasks[0], env.root);
    assert.ok(Array.isArray(att.lines) && Array.isArray(att.ids));
  });

  test("nextActions reflects paused and replan holds and resumeNote formats summary", () => {
    const actions = nextActions("i-1234", [
      "route_wave",
      "answer_plan_hold L-1",
    ]);
    assert.ok(Array.isArray(actions) && actions.length >= 1);

    const paused = nextActions("i-1234", ["route_wave"], { paused: true });
    assert.ok(paused.every((a) => !a.mechanical), "paused run must not expose mechanical assign/route actions");

    const note = resumeNote(
      { run_id: "i-1234", wave: 1, revision: 2, status: "open", waves: [], tasks: [], lanes: [] },
      { lanes: [], next_actions: [{ tool: "route_wave" }] },
      { heads: { repo: "abc" }, previous: null, dispatcherLock: null },
    );
    assert.equal(note.run_id, "i-1234");
    assert.deepEqual(note.next_tools, ["route_wave"]);
  });
});

describe("ready-time accounting", () => {
  test("classifyEvent, recordEvent, sweep, intervals, and summary", () => {
    const cls = classifyEvent("created run");
    assert.ok(cls && typeof cls.type === "string");

    const state = {
      status: "open",
      tasks: [{ id: "T-1", status: "open", depends_on: [] }],
      lanes: [],
      waves: [],
    };
    const t0 = new Date("2026-12-01T10:00:00Z").toISOString();
    const t1 = new Date("2026-12-01T10:05:00Z").toISOString();
    recordEvent(state, "created run", t0);
    recordEvent(state, "wave 1 routed", t1);
    assert.ok(state.ready_log === undefined || Array.isArray(state.ready_log));

    const sw = sweep([], [], Date.parse(t0), Date.parse(t1));
    assert.ok(sw && typeof sw === "object");

    const analysis = analyzeReady(state, { now: t1 });
    assert.ok(analysis && typeof analysis === "object");
    assert.ok(Array.isArray(readyIntervals(state, { now: t1 })));
    assert.ok(readySummary(state, { now: t1 }) === null || typeof readySummary(state, { now: t1 }) === "object");
    const brief = readyBrief(state, { now: t1 });
    assert.equal(typeof brief.total_wall_minutes, "number");
  });
});

describe("decider template expansion and rex sidecar", () => {
  test("expandTemplate substitutes known placeholders", () => {
    const out = expandTemplate("cmd {prompt_file} --run {run_id}", { prompt_file: "/tmp/p.md", run_id: "i-1" });
    assert.equal(out, "cmd /tmp/p.md --run i-1");
  });

  test("readRexSidecar reads valid sidecar and returns null when absent; writeLaneMeta no-ops outside Rex", () => {
    const outFile = path.join(env.root, "lane-out.md");
    assert.equal(readRexSidecar(outFile), null);
    assert.deepEqual(rexField(outFile), {});

    fs.writeFileSync(`${outFile}.rex.json`, JSON.stringify({ block_id: "blk-1", tab: "main" }));
    const sc = readRexSidecar(outFile);
    assert.equal(sc.block_id, "blk-1");
    assert.deepEqual(rexField(outFile), { rex: sc });

    const prevRex = process.env.REVIEW_TRACKER_REX;
    process.env.REVIEW_TRACKER_REX = "0";
    try {
      const meta = writeLaneMeta({
        metaFile: `${outFile}.lane.json`,
        outputFile: outFile,
        tabsRoot: path.join(env.root, "tabs"),
        tab: "t",
        label: "l",
        key: "k",
        run_id: "r1",
        lane: "codex",
        kind: "review",
      });
      assert.equal(meta, null);
    } finally {
      if (prevRex === undefined) delete process.env.REVIEW_TRACKER_REX;
      else process.env.REVIEW_TRACKER_REX = prevRex;
    }
  });
});
