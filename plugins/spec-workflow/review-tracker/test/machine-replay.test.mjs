import { describe, test, after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, TRACKER_ROOT, REPO_ROOT } from "./helpers/env.mjs";
import { makeRepo, claimsOf, execRules, createNewRulesBuild, installFakeDocker, drivers, write, read } from "./helpers/realign.mjs";
import { recorder, claudeSession, codexSession, playReview } from "./helpers/replay-corpus.mjs";

const env = setupTestEnv("rt-replay-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const { parseTranscript, groupCalls, reconstructCalls, walkEvents, tableIndex, edgeKind, redactor, messagePieces } = await import("../machine/replay.mjs");
const { gitVerb } = await import("../bin/replay-runs.mjs");
const table = tableIndex(await import("../machine/table.mjs"), await import("../machine/review-table.mjs"));

const CLI = path.join(TRACKER_ROOT, "bin", "replay-runs.mjs");
const VERSIONS = [["1.8.0", "e310b113", []], ["1.21.0", "0ad3868e", ["contract"]]];
let seq = 0;
const replay = (args, { status } = {}) => {
  const out = path.join(env.root, "reports", `${++seq}.json`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const r = spawnSync(process.execPath, [CLI, "--out", out, ...args], { encoding: "utf8", env: cleanChildEnv(), timeout: 120000 });
  if (status !== undefined) assert.equal(r.status, status, `${r.stdout}\n${r.stderr}`);
  return { ...r, out, report: fs.existsSync(out) ? read(out) : null, run: (id) => read(out).runs.find((x) => x.run_id === id) };
};
const codes = (run, verdict) => run.items.filter((x) => x.verdict === verdict).map((x) => x.code);
const treeOf = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const p = path.join(e.parentPath, e.name); return `${p} ${fs.statSync(p).mtimeMs} ${fs.statSync(p).size}`; }).sort();

let build, review, buildRows, reviewRows, sessions;
before(async () => {
  sessions = path.join(env.root, "sessions");
  const r = recorder(tools);
  review = await playReview(r, path.join(env.root, "SECRET_REPO"));
  assert.equal(review.gate, "OPEN", JSON.stringify(review.reasons));
  reviewRows = r.rows;
  write(path.join(sessions, "claude", "s1.jsonl"), claudeSession(reviewRows));
  // a whole build, through lane-iter, the merge runner and the gate's review run
  const b = recorder(tools);
  installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(claimsOf({ steps: 1 })) });
  const D = drivers(b.tools);
  const repo = makeRepo(env.root, "recorded-build", { stateDir: env.stateDir });
  build = await createNewRulesBuild(b.tools, env.root, { name: "recorded-build", repo, plan_opts: { steps: 1 } });
  await D.call("route_wave", { run_id: build.run_id, candidates: ["T-1"] });
  const exec = path.join(env.root, "exec.sh");
  write(exec, "#!/bin/sh\nmkdir -p src\necho x > src/f1.txt\ngit add src/f1.txt\ngit -c commit.gpgsign=false commit -qm f1\n");
  fs.chmodSync(exec, 0o755);
  const { lane } = await D.iterate(build, "T-1", exec);
  await D.attest(build, lane.lane_id, "T-1", "FIXED");
  await D.merge(build);
  await D.gateReview(build);
  await D.call("close_impl_run", { run_id: build.run_id, outcome: "complete" });
  buildRows = b.rows;
  write(path.join(sessions, "codex", "rollout-1.jsonl"), codexSession(buildRows));
});

describe("reading what was recorded", () => {
  test("Claude Code and Codex session files give the same calls, once each", () => {
    const seen = groupCalls([...parseTranscript(claudeSession(reviewRows)).calls, ...parseTranscript(claudeSession(reviewRows)).calls]);
    const calls = seen.runs.get(review.run_id);
    assert.equal(calls.length, reviewRows.filter((r) => r.tool).length);
    assert.equal(calls[0].tool, "create_run");
    assert.equal(calls.filter((c) => !c.result.ok).length, 1);
    const codex = groupCalls(parseTranscript(codexSession(reviewRows)).calls).runs.get(review.run_id);
    assert.deepEqual(codex.map((c) => [c.tool, c.result.ok, c.result.text]), calls.map((c) => [c.tool, c.result.ok, c.result.text]));
    assert.ok(parseTranscript(claudeSession(reviewRows)).writes.some((w) => w.path.endsWith("SECRET_PLAN.md")));
  });
  test("a Codex output without an error mark: prose is a refusal", () => {
    const rows = codexSession(reviewRows).split("\n").filter((l) => l && !l.includes("mcp_tool_call_end")).join("\n");
    assert.equal(parseTranscript(rows).calls.filter((c) => !c.result.ok).length, 1);
  });
  test("the calls of a review run can be rebuilt from its saved state", () => {
    const state = read(path.join(review.base, "review-run", "tracker.json"));
    const { calls, gaps } = reconstructCalls(state);
    assert.deepEqual(gaps, []);
    const count = (rows) => rows.reduce((m, c) => ({ ...m, [c.tool]: (m[c.tool] ?? 0) + 1 }), {});
    const made = count(reviewRows.filter((r) => r.tool && !r.error));
    for (const t of ["create_run", "assign_task", "record_result", "ledger_add", "adjudicate", "next_cycle", "attest", "close_run"]) assert.equal(count(calls)[t], made[t], t);
  });
  test("edges: listed, through a step without a log line, past a logged step, none", () => {
    const rows = table.by.lane;
    assert.equal(edgeKind(rows, "attesting", "done"), "edge");
    assert.equal(edgeKind(rows, null, "running"), "silent");
    assert.equal(edgeKind(rows, "running", "done"), "path");
    assert.equal(edgeKind(table.by.run, "closed", "nowhere"), null);
  });
});

describe("the command", () => {
  test("clean runs: replayed for real, the build on paper, originals untouched, nothing leaks into the shared report", () => {
    const before_ = [env.stateDir, review.base, build.repo ?? path.dirname(build.state_file)].flatMap(treeOf);
    const r = replay(["--state-dir", env.stateDir, "--transcripts", sessions, "--redact"], { status: 0 });
    assert.deepEqual([env.stateDir, review.base, build.repo ?? path.dirname(build.state_file)].flatMap(treeOf), before_);
    const rv = r.run(review.run_id);
    assert.deepEqual([...codes(rv, "mismatch"), ...codes(rv, "refused")], []);
    const cov = rv.coverage.replay_from_transcript;
    assert.equal(cov.run, reviewRows.filter((x) => x.tool).length);
    assert.equal(cov.accepted, cov.run - 1);
    assert.equal(cov.refused_as_recorded, 1);
    assert.equal(cov.stand_in_inputs, 0);
    assert.ok(codes(rv, "pass").includes("complete_under_new_rules"));
    assert.ok(codes(rv, "pass").includes("opens_as_saved") && codes(rv, "pass").includes("log_follows_table"));
    assert.equal(rv.coverage.replay_from_transcript.changes_checked_with_table, cov.accepted);
    assert.equal(rv.verdict, "pass");
    const im = r.run(build.run_id);
    assert.deepEqual([...codes(im, "mismatch"), ...codes(im, "refused")], []);
    assert.ok(codes(im, "pass").includes("log_follows_table"));
    assert.ok(codes(im, "pass").includes("task_done_attested"));
    assert.ok(codes(im, "undecidable").includes("checked_on_paper_only"), "a build call that was not run is never a pass");
    assert.notEqual(im.verdict, "pass");
    assert.match(r.stdout, /Recorded files: \d+ hashed before and after, none changed/);
    assert.match(r.stdout, /Completed runs that become stuck: 0 of 3/);
    const shared = fs.readFileSync(r.out.replace(/\.json$/, ".redacted.json"), "utf8") + r.stdout.split("\nFull report")[0];
    for (const word of ["SECRET", "recorded-build", env.root, review.run_id, build.run_id, "f1.txt"]) assert.ok(!shared.includes(word), `${word} leaks`);
  });

  test("planted faults are each reported", () => {
    const dir = path.join(env.root, "planted");
    const index = {};
    const plant = (from, mutate, extra = {}) => {
      const state = read(from);
      const id = `${state.run_id.slice(0, 2)}${String(Object.keys(index).length + 1).padStart(8, "0")}${state.run_id.slice(10)}`;
      const s = JSON.parse(JSON.stringify(state).replaceAll(state.run_id, id));
      mutate(s);
      const f = path.join(dir, id, "tracker.json");
      write(f, s);
      index[id] = { name: s.name, mode: s.mode, base_dir: s.base_dir, state_path: f, created_at: s.created_at, status: s.status, ...extra };
      return id;
    };
    const B = build.state_file, R = path.join(review.base, "review-run", "tracker.json");
    const G = read(path.join(env.stateDir, "runs-index.json"))[read(B).gate_run_id].state_path;
    const wave = (s) => s.waves.at(-1);
    const expected = [
      [plant(B, (s) => { wave(s).merge = null; }), "gate_open_without_merge"],
      [plant(B, (s) => { for (const l of s.lanes) { delete l.attest; l.history = []; } }), "task_done_without_evidence"],
      [plant(B, (s) => { s.lanes[0].attest.snapshot = "f".repeat(40); }), "attest_not_on_head"],
      [plant(B, (s) => { s.lanes[0].status = "returned"; }), "saved_state_not_in_log"],
      [plant(B, (s) => { s.events = s.events.filter((e) => !/iteration \d+ recorded/.test(e.what)); }), "edge_not_in_table"],
      [plant(B, (s) => { s.events.push({ ...s.events.at(-1), what: s.events.find((e) => /merge assigned/.test(e.what)).what }); }), "change_after_close"],
      [plant(B, (s) => { s.tasks[0].status = "returned"; }), "complete_with_open_tasks"],
      [plant(R, (s) => { for (const l of Object.values(s.lanes)) l.results = []; }), "gate_open_without_review"],
      [plant(R, (s) => { s.findings[0].disposition = null; }), "gate_open_with_unadjudicated"],
      [plant(R, (s) => { s.findings[0].disposition = "STALE"; }), "saved_state_not_in_log"],
      [plant(R, (s) => { s.events = s.events.filter((e) => !/^lane claude assigned/.test(e.what)); }), "edge_not_in_table"],
      [plant(R, (s) => { s.gate_at_close = { cycle: 2, gate: "HELD", reasons: ["held"] }; }), "held_gate_now_opens"],
      [plant(R, (s) => { s.cycle_cap = 2; for (const l of Object.values(s.lanes)) l.results.at(-1).target = l.results[0].target; }), "completed_run_is_stuck"],
      [plant(R, (s) => { s.lanes = 7; s.lanes = { claude: null }; }), "tool_crashes"],
    ];
    const gate = plant(G, (s) => { for (const l of Object.values(s.lanes)) l.results = []; });
    expected.push([plant(B, (s) => { s.gate_run_id = gate; }), "gate_open_without_review"]);
    write(path.join(dir, "state", "runs-index.json"), index);
    const r = replay(["--state-dir", path.join(dir, "state"), "--no-transcripts"], { status: 1 });
    for (const [id, code] of expected) assert.ok(codes(r.run(id), "mismatch").includes(code), `${code} is not reported: ${JSON.stringify(r.run(id).items.filter((x) => x.verdict !== "pass"))}`);
  });

  test("spilled events and experiment snapshots are read too", () => {
    const state = read(build.state_file);
    const spill = state.events.slice(0, 5).map((e) => ({ run_id: state.run_id, ...e }));
    const cut = { ...state, events: state.events.slice(4) }; // one event is in both
    const whole = walkEvents(state, { table });
    assert.deepEqual(walkEvents(cut, { table, spill: [...spill, { run_id: "i-other", ts: "x", what: "nonsense" }] }).items, whole.items);
    assert.deepEqual(whole.items.map((x) => x.code), ["log_follows_table"]);
    assert.ok(walkEvents(cut, { table }).items.some((x) => x.code === "log_starts_late"));
    // a further review cycle after a recorded gate: older servers kept its status until the next record, newer ones drop it
    const opened = state.events.find((e) => /^wave 1 gate cycle/.test(e.what));
    const again = { ...structuredClone(state), status: "open", outcome: null, events: [...state.events.filter((e) => !/^run closed/.test(e.what)), opened] };
    assert.deepEqual(walkEvents(again, { table }).items.map((x) => x.code), ["log_follows_table"]);
    delete again.waves[0].gate;
    assert.deepEqual(walkEvents(again, { table }).items.map((x) => x.code), ["log_follows_table"]);
    assert.ok(walkEvents({ ...again, events: again.events.slice(0, -1) }, { table }).items.some((x) => x.code === "saved_state_not_in_log"));
    // a run whose tracker file is gone and whose enrolment kept every save
    const dir = path.join(env.root, "enrolled"), id = state.run_id;
    write(path.join(dir, "runs-index.json"), { [id]: { state_path: path.join(dir, "gone.json"), status: "closed" } });
    const save = (rev, change) => write(path.join(dir, "experiments", "study", "episode", "runs", id, `${rev}-abc.json`), { schema_version: 1, state: { ...structuredClone(state), revision: rev, ...change } });
    save(2, { status: "open", outcome: null, tasks: state.tasks.map((t) => ({ ...t, status: "skipped" })) });
    save(10, {});
    const r = replay(["--state-dir", dir, "--no-transcripts"], { status: 1 });
    const bad = r.run(id).items.filter((x) => x.check === "snapshots");
    assert.deepEqual(bad.map((x) => [x.verdict, x.code, x.from, x.to]), [["mismatch", "edge_not_in_table", "skipped", "done"]]);
    assert.ok(codes(r.run(id), "pass").includes("complete_has_evidence"));
  });

  test("a transcript that disagrees with the tracker: refused, mismatch, lost and incomplete records", () => {
    const at = (rows, name, n = 0) => rows.filter((r) => r.tool === name)[n];
    const sessionOf = (name, change) => { const rows = structuredClone(reviewRows); const kept = change(rows) ?? rows; const d = path.join(env.root, name); write(path.join(d, "s.jsonl"), claudeSession(kept)); return d; };
    const run = (d) => replay(["--state-dir", env.stateDir, "--transcripts", d, "--run", review.run_id]).run(review.run_id).items.filter((x) => x.check === "replay_from_transcript");
    // an adjudication recorded as accepted without the evidence the tracker asks for
    const refused = run(sessionOf("t1", (rows) => { delete at(rows, "adjudicate", 1).args.evidence; }));
    assert.deepEqual(refused.filter((x) => x.verdict === "refused").map((x) => [x.code, x.tool, x.repaired]), [["refused_now_accepted_then", "adjudicate", true]]);
    assert.match(refused.find((x) => x.verdict === "refused").detail, /pass evidence/);
    // a gate recorded as held that opens
    const held = run(sessionOf("t2", (rows) => { const g = at(rows, "gate_status", 1); g.text = JSON.stringify({ ...JSON.parse(g.text), gate: "HELD", reasons: ["held then"] }); }));
    assert.ok(held.some((x) => x.verdict === "mismatch" && x.code === "gate_opens_where_it_held"));
    // no creation, and a call missing from the middle: said, never passed
    const none = run(sessionOf("t3", (rows) => rows.filter((r) => r.tool !== "create_run")));
    assert.deepEqual(none.map((x) => [x.verdict, x.code]), [["undecidable", "creation_not_recorded"]]);
    const part = run(sessionOf("t4", (rows) => rows.filter((r) => r !== at(rows, "attest"))));
    assert.ok(part.some((x) => x.verdict === "undecidable" && x.code === "calls_missing"));
    assert.ok(!part.some((x) => x.verdict === "mismatch"), JSON.stringify(part));
  });

  test("runs of older servers: refused as saved, checked on a stamped copy", async (t) => {
    for (const [version, commit, extra] of VERSIONS) {
      const root = path.join(env.root, `v${version}`);
      const src = path.join(root, "src");
      fs.mkdirSync(src, { recursive: true });
      const has = spawnSync("git", ["-C", REPO_ROOT, "cat-file", "-e", `${commit}:plugins/spec-workflow/review-tracker/server`]);
      if (has.status !== 0) { t.diagnostic(`${commit} is not in this clone (shallow?): ${version} not tested`); continue; }
      const tar = execFileSync("git", ["-C", REPO_ROOT, "archive", commit, "plugins/spec-workflow/review-tracker"], { maxBuffer: 1 << 28 });
      execFileSync("tar", ["x", "-C", src], { input: tar });
      const tracker = path.join(src, "plugins", "spec-workflow", "review-tracker");
      const state = path.join(root, "state"), sess = path.join(root, "sessions");
      const childEnv = cleanChildEnv({ REVIEW_TRACKER_STATE_DIR: state, REVIEW_TRACKER_COMPANION_ROOT: path.join(tracker, "companions"), REVIEW_TRACKER_JEV_FAKE: "1", SESSIONS: sess });
      delete childEnv.REVIEW_TRACKER_NO_STDIO;
      const p = spawnSync(process.execPath, [path.join(TRACKER_ROOT, "test", "helpers", "replay-corpus.mjs"), tracker, root, version, ...extra], { encoding: "utf8", env: childEnv, timeout: 120000 });
      const made = JSON.parse(/RESULT (.*)/.exec(p.stdout)?.[1] ?? assert.fail(p.stderr));
      assert.ok(made.review.run_id && made.build.run_id, JSON.stringify(made));
      const r = replay(["--state-dir", state, "--transcripts", sess]);
      assert.equal(r.report.totals.mismatch, 0, r.stdout);
      for (const id of [made.review.run_id, made.build.run_id]) assert.ok(codes(r.run(id), "refused").includes("state_format"), version);
      const rv = r.run(made.review.run_id);
      assert.equal(rv.coverage.replay_from_transcript.run, rv.coverage.replay_from_transcript.calls);
      const im = r.run(made.build.run_id);
      assert.ok(codes(im, "pass").includes("log_follows_table") && codes(im, "pass").includes("complete_has_evidence"), version);
      if (version === "1.21.0") { // the same runs on the server that made them: nothing is new
        const own = replay(["--state-dir", state, "--transcripts", sess, "--tracker", tracker, "--run", made.review.run_id]);
        assert.deepEqual([...codes(own.run(made.review.run_id), "refused"), ...codes(own.run(made.review.run_id), "mismatch")], [], own.stdout);
        assert.ok(codes(own.run(made.review.run_id), "pass").includes("opens_as_saved"));
      }
      if (version === "1.8.0") assert.ok(codes(rv, "refused").includes("refused_now_accepted_then"), "1.8.0 took an adoption without evidence");
      if (version === "1.8.0") assert.ok(codes(rv, "undecidable").includes("record_predates_rule"), "1.8.0 kept no target of a review");
    }
  });

  test("the checker can write only to its temp dir, and starts nothing but read-only git", () => {
    assert.equal(gitVerb(["-C", "/x", "rev-parse", "HEAD"]).verb, "rev-parse");
    for (const args of [["-C", "/x", "worktree", "remove", "y"], ["-C", "/x", "update-ref", "a", "b"], ["-C", "/x", "fetch"], ["-C", "/x", "ls-remote", "u"], ["-c", "core.pager=x", "log"], ["diff", "--output=/x", "a"], ["show", "--ext-diff", "a"]]) assert.equal(gitVerb(args), null, args.join(" "));
    if (!process.allowedNodeEnvironmentFlags.has("--permission")) return;
    const box = path.join(env.root, "box");
    fs.mkdirSync(box);
    const r = spawnSync(process.execPath, ["--permission", "--allow-fs-read=*", `--allow-fs-write=${box}${path.sep}*`, "-e", `const fs=require("node:fs");fs.writeFileSync(${JSON.stringify(path.join(box, "a"))},"");try{fs.writeFileSync(${JSON.stringify(path.join(env.root, "outside"))},"");console.log("written")}catch(e){console.log(e.code)}`], { encoding: "utf8" });
    assert.equal(r.stdout.trim(), "ERR_ACCESS_DENIED", r.stderr);
  });

  test("usage: refuses to write where recorded files are, or over a file that is no report", () => {
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: cleanChildEnv() });
    assert.match(run("--state-dir", env.stateDir, "--out", path.join(env.stateDir, "x.json")).stderr, /inside a dir of recorded files/);
    const mine = path.join(env.root, "mine.json");
    fs.writeFileSync(mine, "{}");
    assert.match(run("--state-dir", env.stateDir, "--out", mine).stderr, /is not a report of this command/);
    assert.equal(fs.readFileSync(mine, "utf8"), "{}");
    assert.equal(run("--wat").status, 2);
  });

  test("redaction keeps only the tracker's own words and its numbers", () => {
    const R = redactor(messagePieces(["throw new ToolError(`lane ${x} has no task in flight: assign_task first`)"]));
    assert.equal(R.message("lane codex-SECRET has no task in flight: assign_task first"), "has no task in flight: assign_task first");
    assert.deepEqual(R.items([{ check: "events", verdict: "mismatch", code: "x", id: "codex-secret", call: 3, tool: "Secret Tool", stack: "/home/me" }]), [{ check: "events", verdict: "mismatch", code: "x", id: "(removed)", call: 3, tool: "(removed)" }]);
  });
});
