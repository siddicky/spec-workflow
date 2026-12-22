// Property pins (tracker 1.25.0): a pin marked [property: model] is decided by a model checker within bounds the plan
// approved, and its files are bound to the plan by digest.
//   1. classifier and credit (bin/check-delta.mjs): per-pin outcome lines, binding, the exit code never credits a pin
//   2. binding through the real runners (bin/lane-iter.mjs, bin/wave-merge.mjs): an edited or deleted bound file is not run
//   3. placement: the delivering task's first iteration starts with the model files (lane-iter --place-file)
//   4. the plan parser (parsePlan): marker, Covers:, ## Property files, problems and warnings
//   5. the wave gate's AC list: credited and untouched, credited and touched, not checked
//   6. build preflight: the files and digests, the runtime claim
//   7. the executor prompt, the attester prompt and the review lenses
// The model checker is a shell script (the bound runner) that prints what a control file beside the run tells it to, so no
// Java is needed. TypeSafe is unconfigured for the whole process (HOME is an empty directory, no key): no model call is made.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-property-pins-"));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(rt, "companions");
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
const impl = await import("../server/impl.mjs");
const laneIter = await import("../bin/lane-iter.mjs");
const delta = await import("../bin/check-delta.mjs");

const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const putFile = (p, body, mode = 0o644) => { write(p, body); fs.chmodSync(p, mode); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const text = (p) => fs.readFileSync(p, "utf8");
const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
const q = (s) => `\`${s}\``;
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
let passed = 0, failed = 0;
const test = async (name, fn) => {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`PASS: ${name}`); } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${String(e.stack ?? e).split("\n").slice(0, 9).join("\n  ")}`); }
};
const call = async (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const stateOf = (run) => read(run.state_file);
const close = (run) => call("close_impl_run", { run_id: run.run_id, outcome: "aborted" }).catch(() => {});

// ================================================================================================================ fixtures

// One property pin's files. The runner is a shell script that records that it ran, prints the control file's text and exits
// with the control file's code, so one bound runner serves every case (a bound file cannot change between cases).
const RUN = "formal/p/tlc-check.sh";
const PIN_TEXT = { "P-1.1": "The provider records at most one successful charge across all attempts.", "P-1.2": "A declined card is never retried." };
const modelFiles = (ctl) => [
  { path: RUN, bound: true, mode: 0o755, body: `#!/bin/sh\necho RUNNER-RAN >> '${ctl}/ran.log'\necho "checking $*"\ncat '${ctl}/out.txt'\nexit $(cat '${ctl}/exit.txt')\n` },
  { path: "formal/p/Rules.tla", bound: true, body: "---- MODULE Rules ----\nRule == TRUE\n====\n" },
  { path: "formal/p/Normal.cfg", bound: true, body: "SPECIFICATION Spec\nINVARIANT Rule\n" },
  { path: "formal/p/Broken.cfg", bound: true, body: "SPECIFICATION BrokenSpec\nINVARIANT Rule\n" },
  { path: "formal/p/Model.tla", bound: false, body: "---- MODULE Model ----\nSpec == TRUE\n====\n" },
];
const BOUND = [RUN, "formal/p/Rules.tla", "formal/p/Normal.cfg", "formal/p/Broken.cfg"];
const ALL = [...BOUND, "formal/p/Model.tla"];

const STEP = (n, file) => `${n}. **Step ${n}.** Files: ${q(file)}.\n   Depends on: none`;
// shape "single": step 1 delivers the property AC alone (its check is step 1's own); "split": steps 1 and 2 deliver it (a
// merge check; step 1 is attest-only) and step 2 also delivers AC-2; "late": step 2 delivers it alone; "one": a one-step plan.
const planText = ({ shape = "single", pinIds = ["P-1.1"], covers = ["src/pay/**", "src/adapter.txt"], files, tag = " [static_assertion]" }) => {
  const cmd = `${RUN} ${pinIds.join(" ")}`;
  const ORD1 = "| AC-2 | 2 | [static_assertion] [existing] `test -s README.md` |";
  const SHAPES = {
    one: { steps: [STEP(1, "a.txt")], acs: [`| AC-1 | 1 | ${q(cmd)}${tag} |`] },
    single: { steps: [STEP(1, "a.txt"), STEP(2, "b.txt"), STEP(3, "c.txt")], acs: [`| AC-1 | 1 | ${q(cmd)}${tag} |`, ORD1, "| AC-3 | 3 | [static_assertion] [existing] `test -r README.md` |"] },
    split: { steps: [STEP(1, "a.txt"), STEP(2, "b.txt")], acs: [`| AC-1 | 1, 2 | ${q(cmd)}${tag} |`, ORD1] },
    // the property AC is step 2's own; step 1 delivers an ordinary AC
    late: { steps: [STEP(1, "a.txt"), STEP(2, "b.txt")], acs: [`| AC-1 | 2 | ${q(cmd)}${tag} |`, "| AC-2 | 1 | [static_assertion] [existing] `test -s README.md` |"] },
  };
  const { steps, acs } = SHAPES[shape];
  const pins = pinIds.map((id) => `- ${id} [property: model] ${PIN_TEXT[id]}\n  Covers: ${covers.map(q).join(", ")}`);
  const lines = pinIds.flatMap((id) => files.map((f) => `- ${id} ${q(f.path)} ${f.bound ? `sha256:${sha(f.body)}` : "unbound"}`));
  return `# property plan\n> Status: APPROVED by user on 2026-11-25\n\n## Steps\n\n${steps.join("\n")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${acs.join("\n")}\n\n${shape === "one" ? "" : `## Verification\n\n- ${q("test -f README.md")}\n\n`}## Pins\n\n${pins.join("\n")}\n\n## Property files\n\n${lines.join("\n")}\n`;
};
const initRepo = (repo, files = []) => {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  for (const f of files) putFile(path.join(repo, f.path), f.body, f.mode ?? 0o644);
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
const makeRepo = (dir, files = []) => initRepo(path.join(dir, "repo"), files);
const createRun = (repo, plan, extra = {}) => call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, ...extra });
// The plan, its model directory (.claude/specs/<name>.model beside it) and a repo. inRepo: true commits every model file at
// base, an array commits those paths; repoBodies gives the committed copy of a path other content than the model directory's.
const mkProp = async (name, { shape = "single", pinIds = ["P-1.1"], covers, out, exit = 0, inRepo = false, repoBodies = {}, edit = (t) => t, create = true, createExtra = {} } = {}) => {
  const dir = path.join(root, name);
  const ctl = path.join(dir, "ctl");
  const files = modelFiles(ctl);
  write(path.join(ctl, "out.txt"), out ?? `${pinIds.map((id) => `${id}: holds`).join("\n")}\n`);
  write(path.join(ctl, "exit.txt"), String(exit));
  const committed = files.filter((f) => inRepo === true || (Array.isArray(inRepo) && inRepo.includes(f.path))).map((f) => ({ ...f, body: repoBodies[f.path] ?? f.body }));
  const repo = makeRepo(dir, committed);
  const modelDir = path.join(dir, ".claude", "specs", `${name}.model`);
  for (const f of files) putFile(path.join(modelDir, f.path), f.body, f.mode ?? 0o644);
  if (inRepo === true) fs.rmSync(modelDir, { recursive: true, force: true });
  const plan = path.join(dir, ".claude", "specs", `${name}.plan.md`);
  write(plan, edit(planText({ shape, pinIds, covers, files })));
  const ran = path.join(ctl, "ran.log");
  return {
    dir, ctl, repo, plan, modelDir, files,
    ranCount: () => (fs.existsSync(ran) ? text(ran).trim().split("\n").length : 0),
    setOutcome: (outText, code = 0) => { write(path.join(ctl, "out.txt"), outText); write(path.join(ctl, "exit.txt"), String(code)); },
    run: create ? await createRun(repo, plan, createExtra) : null,
  };
};
const runLane = (lane, executor) => {
  const ran = spawnSync("/bin/sh", ["-c", lane.command], { encoding: "utf8", timeout: 120000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor } });
  assert.equal(ran.status, 0, `${ran.stderr}${ran.stdout}`);
};
// route (when asked), assign, run the fake executor under the real lane-iter, record
const iterate = async (run, executor, { task = "T-1", route = false } = {}) => {
  if (route) await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  runLane(lane, executor);
  const rec = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  return { lane, rec, result: read(path.join(lane.out_dir, "result.json")), effective: () => text(path.join(lane.out_dir, "prompt.effective.md")) };
};
const attestFixed = async (run, lane, task = "T-1") => {
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
  const prompt = text(at.prompt_file);
  write(at.output_file, `ATTEST ${task}: FIXED — checked the diff\n`);
  assert.equal((await call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id })).stance, "FIXED");
  return { at, prompt };
};
const merge = async (run) => {
  const a = await call("assign_wave_merge", { run_id: run.run_id });
  const ran = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 120000 });
  assert.equal(ran.status, 0, ran.stderr);
  return { a, manifest: read(a.manifest_file), rec: await call("record_wave_merge", { run_id: run.run_id }) };
};
// a whole wave: route, run each job's lane to attest FIXED, merge
const wave = async (run, jobs) => {
  await call("route_wave", { run_id: run.run_id, candidates: jobs.map((j) => ({ task_id: j.task })) });
  const done = [];
  for (const j of jobs) {
    const it = await iterate(run, j.exec, { task: j.task });
    assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
    done.push({ ...j, ...it, ...(await attestFixed(run, it.lane, j.task)) });
  }
  return { jobs: done, ...(await merge(run)) };
};
// the previous wave's gate is settled (as repro-handoff.mjs does it), so the next wave can be routed
const gateSettled = (run) => { const st = stateOf(run); const w = st.waves[st.waves.length - 1]; w.gate = { cycle: w.n, status: "OPEN", no_review: "test fixture" }; write(run.state_file, st); };
// the two lines the gate's AC list gives one property pin
const pinLines = (acList, id) => {
  const lines = acList.split("\n");
  const i = lines.findIndex((l) => l.startsWith(`    - ${id} [property: model]`));
  assert.ok(i >= 0, `no line for ${id} in:\n${acList}`);
  return { head: lines[i], detail: lines[i + 1] };
};
const EXEC_A = "echo a > a.txt";
// the model files a wave that brings them names, in the order git lists them
const TOUCHED_ALL = [...ALL].sort().map(q).join(", ");
const NOT_TOUCHED = "this wave did not touch its model or covered files";
// A bound file that no longer matches the plan pauses the run (the operator's call, never the next executor's).
const PAUSE_RE = (where, files) => new RegExp(`^bound property files differ from the approved plan \\(${where}\\): ${files}\\. Restore them or revise the plan, then unpause_impl_run$`);
const assertPaused = async (run, where, files) => {
  const st = await call("impl_status", { run_id: run.run_id });
  assert.equal(st.pause.by, "harness");
  assert.match(st.pause.reason, PAUSE_RE(where, files));
  assert.match(st.next[0], /^unpause_impl_run /);
  assert.equal(st.next_actions[0].tool, "unpause_impl_run");
  assert.ok(st.next_actions.every((a) => a.mechanical === false), "nothing is mechanical while paused");
  assert.ok(stateOf(run).events.some((e) => /^run paused: bound property files differ from the approved plan/.test(e.what)));
  for (const [tool, args] of [["assign_lane_iteration", { task_id: "T-1" }], ["assign_wave_merge", {}], ["open_wave_gate", {}], ["route_wave", { candidates: [{ task_id: "T-1" }] }]])
    await assert.rejects(call(tool, { run_id: run.run_id, ...args }), /is paused \(bound property files differ from the approved plan.*unpause_impl_run\) since .*: call unpause_impl_run first$/, tool);
  return st;
};
const unpause = async (run) => { const r = await call("unpause_impl_run", { run_id: run.run_id }); assert.equal(r.paused, false); return r; };

try {
  // ============================================================================================ 1. classifier and credit

  const logDir = path.join(root, "logs"); fs.mkdirSync(logDir);
  let logN = 0;
  const logOf = (body) => { const f = path.join(logDir, `${++logN}.log`); if (body !== null) fs.writeFileSync(f, body); return f; };
  const propCheck = (pins, extra = {}) => ({ ac: "AC-3", cmd: `${RUN} ${pins.join(" ")}`, check_kind: "static_assertion", behavior: "new", property: { pins, files: [{ path: "formal/p/Rules.tla", sha256: sha("rules") }] }, ...extra });
  const graded = (check, body, { exit = 0, binding } = {}) => delta.checkResult(check, { exit, timed_out: false, log: logOf(body), ...(binding ? { property_binding: binding } : {}) });
  const outcomesOf = (pins, body) => graded(propCheck(pins), body).property.outcomes;

  await test("one AC with two property pins, the log names only one holds: the other is NOT CHECKED and the row is not accepted even with exit 0", () => {
    const check = propCheck(["P-3.1", "P-3.2"]);
    const partial = graded(check, "checking both\nP-3.1: holds\n");
    assert.equal(partial.exit, 0);
    assert.deepEqual(partial.property.outcomes, { "P-3.1": "holds", "P-3.2": "NOT CHECKED" });
    assert.equal(partial.acceptance_valid, false);
    assert.match(partial.acceptance_reason, /^the property check exited 0 but not every pin printed its holds line \(P-3\.2: NOT CHECKED\)$/);
    assert.equal(delta.checkPassed(partial), false);
    // both lines: accepted, and the binding that was measured is carried
    const both = graded(check, "P-3.1: holds\nP-3.2: holds\n");
    assert.deepEqual(both.property, { outcomes: { "P-3.1": "holds", "P-3.2": "holds" }, binding: { ok: true, problems: [] } });
    assert.equal(both.acceptance_valid, true);
    assert.equal(delta.checkPassed(both), true);
    // a pin that printed NOT CHECKED with its reason is open, whatever the other said
    const reasoned = graded(check, "P-3.1: holds\nP-3.2: NOT CHECKED (witness never reached)\n");
    assert.deepEqual(reasoned.property.outcomes, { "P-3.1": "holds", "P-3.2": "NOT CHECKED" });
    assert.equal(delta.checkPassed(reasoned), false);
  });

  await test("an outcome line credits only its own pin: P-3.10 does not credit P-3.1, and the id is not a pattern", () => {
    assert.deepEqual(outcomesOf(["P-3.1"], "P-3.10: holds\n"), { "P-3.1": "NOT CHECKED" });
    assert.deepEqual(outcomesOf(["P-3.1", "P-3.10"], "P-3.10: holds\n"), { "P-3.1": "NOT CHECKED", "P-3.10": "holds" });
    assert.deepEqual(outcomesOf(["P-3.1"], "P-3x1: holds\nP-31: holds\n"), { "P-3.1": "NOT CHECKED" }, "the dot is a dot, not any character");
    assert.deepEqual(outcomesOf(["P-3.1"], "XP-3.1: holds\nP-13.1: holds\n"), { "P-3.1": "NOT CHECKED" });
    assert.deepEqual(outcomesOf(["P-3.1", "P-3.10"], "P-3.1: holds\nP-3.10: VIOLATED\n"), { "P-3.1": "holds", "P-3.10": "VIOLATED" });
  });

  await test("a VIOLATED line wins over a holds line, in either order, and a NOT CHECKED line over holds", () => {
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\nP-3.1: VIOLATED\n")["P-3.1"], "VIOLATED");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: VIOLATED\nP-3.1: holds\n")["P-3.1"], "VIOLATED");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\nP-3.1: NOT CHECKED (zero states)\nP-3.1: VIOLATED\n")["P-3.1"], "VIOLATED");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\nP-3.1: NOT CHECKED (zero states)\n")["P-3.1"], "NOT CHECKED");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\nP-3.1: holds\n")["P-3.1"], "holds", "the same line twice is still holds");
    // exit 0 with a violated pin is not accepted; a failing exit never passes, whatever the log says
    const violated = graded(propCheck(["P-3.1"]), "P-3.1: holds\nP-3.1: VIOLATED\n");
    assert.equal(violated.acceptance_valid, false);
    assert.match(violated.acceptance_reason, /P-3\.1: VIOLATED/);
    const failing = graded(propCheck(["P-3.1"]), "P-3.1: holds\n", { exit: 1 });
    assert.equal(failing.property.outcomes["P-3.1"], "holds");
    assert.equal(delta.checkPassed(failing), false, "exit 1 is a failed check even with a holds line in its log");
  });

  await test("exit 0 with an empty (or missing) log credits no pin and is not accepted", () => {
    for (const body of ["", null, "\n\n", "checking...\n"]) {
      const row = graded(propCheck(["P-3.1", "P-3.2"]), body);
      assert.equal(row.exit, 0);
      assert.deepEqual(row.property.outcomes, { "P-3.1": "NOT CHECKED", "P-3.2": "NOT CHECKED" }, JSON.stringify(body));
      assert.equal(row.acceptance_valid, false);
      assert.match(row.acceptance_reason, /P-3\.1: NOT CHECKED, P-3\.2: NOT CHECKED/);
      assert.equal(delta.checkPassed(row), false);
    }
    // what an exit-0 static assertion earns without property pins: accepted (the contrast the pins exist for)
    const plain = delta.checkResult({ ac: "AC-3", cmd: "formal/p/tlc-check.sh", check_kind: "static_assertion" }, { exit: 0, timed_out: false, log: logOf("") });
    assert.equal(plain.acceptance_valid, true);
  });

  await test("an outcome counts only as a whole line of the log: indented, trailing text, a prefix or another case do not; CRLF and colour do", () => {
    for (const bad of [" P-3.1: holds", "P-3.1: holds.", "P-3.1: holds and then some", "note: P-3.1: holds", "P-3.1:holds", "p-3.1: holds", "P-3.1: Holds", "P-3.1 holds", "> P-3.1: holds", "P-3.1: held"])
      assert.equal(outcomesOf(["P-3.1"], `${bad}\n`)["P-3.1"], "NOT CHECKED", JSON.stringify(bad));
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\r\nnext\r\n")["P-3.1"], "holds", "a CRLF log");
    assert.equal(outcomesOf(["P-3.1"], "\u001b[32mP-3.1: holds\u001b[0m\n")["P-3.1"], "holds", "colour codes are stripped as for every check log");
    assert.equal(outcomesOf(["P-3.1"], "trace line\nP-3.1: holds")["P-3.1"], "holds", "the last line needs no newline");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: NOT CHECKED (deadlock: see the trace; at step 3)\n")["P-3.1"], "NOT CHECKED");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: NOT CHECKED\n")["P-3.1"], "NOT CHECKED");
    assert.deepEqual(delta.propertyOutcomes("P-3.1: holds\n", []), {});
    assert.deepEqual(delta.propertyOutcomes(undefined, ["P-3.1"]), { "P-3.1": "NOT CHECKED" });
  });

  await test("lines end at LF or CRLF only: a stray CR (or a Unicode line separator) inside a line never makes it a holds line", () => {
    const two = ["P-3.1", "P-3.2"];
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\rtrailing\n")["P-3.1"], "NOT CHECKED", "a CR is not a line end");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\rP-3.1: holds\n")["P-3.1"], "NOT CHECKED");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\r\r\n")["P-3.1"], "NOT CHECKED", "only the one CR of a CRLF is dropped");
    assert.deepEqual(outcomesOf(two, "P-3.1: holds\rP-3.2: holds\n"), { "P-3.1": "NOT CHECKED", "P-3.2": "NOT CHECKED" }, "old-Mac line ends do not split a line");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: holds\u2028P-3.1: holds\u2029x\n")["P-3.1"], "NOT CHECKED", "JavaScript's other line terminators are not lines either");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: VIOLATED\rtrace\n")["P-3.1"], "NOT CHECKED");
    assert.equal(outcomesOf(["P-3.1"], "P-3.1: NOT CHECKED (a\rb)\n")["P-3.1"], "NOT CHECKED");
    // the row that results: exit 0 is not accepted
    assert.equal(graded(propCheck(["P-3.1"]), "P-3.1: holds\rtrailing\n").acceptance_valid, false);
    assert.equal(graded(propCheck(["P-3.1"]), "P-3.1: holds\r\ntrailing\r\n").acceptance_valid, true);
  });

  await test("a binding problem makes the row not accepted with the file named, and no holds line can credit a pin", () => {
    const binding = { ok: false, problems: ["bound property file formal/p/Rules.tla differs from the approved plan (sha256 aaaaaaaaaaaa, plan bbbbbbbbbbbb)", "bound property file formal/p/Normal.cfg is missing"] };
    const row = graded(propCheck(["P-3.1", "P-3.2"]), "P-3.1: holds\nP-3.2: holds\n", { binding });
    assert.deepEqual(row.property.outcomes, { "P-3.1": "NOT CHECKED", "P-3.2": "NOT CHECKED" }, "the log of a check that was not to be trusted credits nothing");
    assert.deepEqual(row.property.binding, binding);
    assert.equal(row.acceptance_valid, false);
    assert.match(row.acceptance_reason, /formal\/p\/Rules\.tla differs from the approved plan.*; bound property file formal\/p\/Normal\.cfg is missing/);
    assert.equal(delta.checkPassed(row), false);
    assert.equal("property_binding" in row, false, "the runner's measurement moves into row.property.binding");
    // a binding that is ok changes nothing
    const ok = graded(propCheck(["P-3.1"]), "P-3.1: holds\n", { binding: { ok: true, problems: [] } });
    assert.equal(ok.acceptance_valid, true);
    // a row the check never produced (exit 0, binding ok, but a timeout) stays the infrastructure failure it was
    const timedOut = delta.checkResult(propCheck(["P-3.1"]), { exit: 124, timed_out: true, log: logOf("P-3.1: holds\n") });
    assert.equal(timedOut.acceptance_valid, false);
    assert.equal(timedOut.acceptance_reason, "timed out");
  });

  await test("a check without property pins is unchanged: no property field, and a stray binding is dropped", () => {
    const plain = { ac: "AC-1", cmd: "test -f a.txt", check_kind: "static_assertion" };
    const row = delta.checkResult(plain, { exit: 0, timed_out: false, log: logOf("P-3.1: holds\n"), property_binding: { ok: false, problems: ["x"] } });
    assert.equal("property" in row, false);
    assert.equal("property_binding" in row, false);
    assert.equal(row.acceptance_valid, true);
    assert.equal(delta.checkPassed(row), true);
    const noPins = delta.checkResult({ ...plain, property: { pins: [], files: [] } }, { exit: 0, timed_out: false, log: logOf("") });
    assert.equal("property" in noPins, false, "no pins, no property part");
    assert.equal(noPins.acceptance_valid, true);
    // the keys of a plain row are the same with and without the property machinery
    const keys = Object.keys(delta.checkResult(plain, { exit: 0, timed_out: false, log: logOf("") })).sort();
    assert.deepEqual(Object.keys(row).sort(), keys);
  });

  await test("propertyBinding hashes the bound files in the working directory: ok, a missing file, a differing file; unbound entries are skipped", () => {
    const cwd = path.join(root, "binding"); fs.mkdirSync(cwd);
    write(path.join(cwd, "formal/p/Rules.tla"), "rules");
    write(path.join(cwd, "formal/p/Normal.cfg"), "normal");
    const property = { pins: ["P-1.1"], files: [{ path: "formal/p/Rules.tla", sha256: sha("rules") }, { path: "formal/p/Normal.cfg", sha256: sha("normal") }] };
    assert.deepEqual(delta.propertyBinding(cwd, property), { ok: true, problems: [] });
    write(path.join(cwd, "formal/p/Normal.cfg"), "normal, edited");
    fs.rmSync(path.join(cwd, "formal/p/Rules.tla"));
    const b = delta.propertyBinding(cwd, property);
    assert.equal(b.ok, false);
    assert.deepEqual(b.problems, [
      "bound property file formal/p/Rules.tla is missing",
      `bound property file formal/p/Normal.cfg differs from the approved plan (sha256 ${sha("normal, edited").slice(0, 12)}, plan ${sha("normal").slice(0, 12)})`,
    ]);
    // an unbound entry (no digest) and a directory standing where a file should be
    assert.deepEqual(delta.propertyBinding(cwd, { pins: ["P-1.1"], files: [{ path: "formal/p/Model.tla", sha256: null }] }), { ok: true, problems: [] });
    fs.mkdirSync(path.join(cwd, "formal/p/Rules.tla"));
    assert.match(delta.propertyBinding(cwd, property).problems[0], /^bound property file formal\/p\/Rules\.tla is missing$/);
    assert.deepEqual(delta.propertyBinding(cwd, undefined), { ok: true, problems: [] });
    // a symlink is not the approved file even when what it points at has the same bytes (or points at nothing)
    fs.rmSync(path.join(cwd, "formal/p/Rules.tla"), { recursive: true });
    write(path.join(root, "binding-target", "Rules.tla"), "rules");
    fs.symlinkSync(path.join(root, "binding-target", "Rules.tla"), path.join(cwd, "formal/p/Rules.tla"));
    write(path.join(cwd, "formal/p/Normal.cfg"), "normal");
    assert.deepEqual(delta.propertyBinding(cwd, property), { ok: false, problems: ["bound property file formal/p/Rules.tla is a symlink or under a symlinked directory, not the approved file"] });
    fs.rmSync(path.join(cwd, "formal/p/Normal.cfg"));
    fs.symlinkSync(path.join(root, "binding-target", "nowhere"), path.join(cwd, "formal/p/Normal.cfg"));
    assert.deepEqual(delta.propertyBinding(cwd, property).problems, ["bound property file formal/p/Rules.tla is a symlink or under a symlinked directory, not the approved file", "bound property file formal/p/Normal.cfg is a symlink or under a symlinked directory, not the approved file"]);
    // a symlinked parent directory: the file itself is a regular file, but it is reached through a link out of the worktree
    const linked = path.join(root, "binding-linked"); fs.mkdirSync(linked);
    const outside = path.join(root, "binding-outside"); fs.mkdirSync(outside);
    write(path.join(outside, "p/Rules.tla"), "rules"); write(path.join(outside, "p/Normal.cfg"), "normal");
    fs.symlinkSync(outside, path.join(linked, "formal"));
    const SYM = "is a symlink or under a symlinked directory, not the approved file";
    assert.deepEqual(delta.propertyBinding(linked, property).problems, [`bound property file formal/p/Rules.tla ${SYM}`, `bound property file formal/p/Normal.cfg ${SYM}`], "the bytes are the approved ones, the way to them is not");
    fs.rmSync(path.join(linked, "formal"));
    fs.mkdirSync(path.join(linked, "formal"));
    fs.symlinkSync(path.join(outside, "p"), path.join(linked, "formal/p"));
    assert.equal(delta.propertyBinding(linked, property).problems.length, 2, "a link in the middle of the path counts too");
    // the worktree itself may sit under a link (macOS /var -> /private/var): that is not a problem
    const real = path.join(root, "binding-real"); fs.mkdirSync(path.join(real, "formal/p"), { recursive: true });
    write(path.join(real, "formal/p/Rules.tla"), "rules"); write(path.join(real, "formal/p/Normal.cfg"), "normal");
    const viaLink = path.join(root, "binding-via-link"); fs.symlinkSync(real, viaLink);
    assert.deepEqual(delta.propertyBinding(viaLink, property), { ok: true, problems: [] });

  });

  await test("propertyBindingRow: not run, exit 1, the reason in the log names every file", () => {
    const log = path.join(root, "binding-row", "check-1.log");
    const binding = { ok: false, problems: ["bound property file formal/p/Rules.tla is missing", "bound property file formal/p/Normal.cfg differs from the approved plan (sha256 a, plan b)"] };
    const row = delta.propertyBindingRow(log, binding);
    assert.deepEqual(row, { exit: 1, timed_out: false, log, property_binding: binding });
    const body = text(log);
    assert.match(body, /^not run: the files that define this check's success do not match the approved plan\n- bound property file formal\/p\/Rules\.tla is missing\n- bound property file formal\/p\/Normal\.cfg differs/);
    const graded2 = delta.checkResult(propCheck(["P-1.1"]), row);
    assert.equal(graded2.acceptance_valid, false);
    assert.match(graded2.acceptance_reason, /Rules\.tla is missing; bound property file formal\/p\/Normal\.cfg differs/);
  });

  // ======================================================================================== 2. binding through the real runners

  // The model files are in the model directory only, so the baseline cannot run the runner (its files are not there yet): any
  // RUNNER-RAN line comes from the check after the executor.
  await test("lane-iter: a bound file the executor edited makes the property check not accepted and not run, and the next prompt names the file; restoring it passes", async () => {
    const f = await mkProp("lane-edit");
    const it1 = await iterate(f.run, `echo '-- weakened' >> formal/p/Rules.tla; ${EXEC_A}`, { route: true });
    const row = it1.result.checks[0];
    assert.equal(row.exit, 1);
    assert.equal(row.acceptance_valid, false);
    assert.equal(row.property.binding.ok, false);
    assert.equal(row.property.binding.problems.length, 1);
    assert.match(row.property.binding.problems[0], /^bound property file formal\/p\/Rules\.tla differs from the approved plan \(sha256 [0-9a-f]{12}, plan [0-9a-f]{12}\)$/);
    assert.match(row.acceptance_reason, /formal\/p\/Rules\.tla differs from the approved plan/);
    assert.deepEqual(row.property.outcomes, { "P-1.1": "NOT CHECKED" });
    assert.equal(f.ranCount(), 0, "the runner was not run");
    assert.match(text(row.log), /^not run: the files that define this check's success do not match the approved plan\n- bound property file formal\/p\/Rules\.tla differs/);
    assert.equal(it1.result.all_passed, false);
    assert.equal(it1.rec.lane_status, "checking", "the iteration does not pass");
    assert.match(it1.rec.failing[0].reason, /formal\/p\/Rules\.tla differs from the approved plan/);
    // what success means changed: the run pauses (the operator decides: restore the file or revise the plan), no executor is handed it
    await assertPaused(f.run, "lane L-1 iteration 1", "bound property file formal\\/p\\/Rules\\.tla differs from the approved plan \\(sha256 [0-9a-f]{12}, plan [0-9a-f]{12}\\)");
    await unpause(f.run);
    // the executor is told which file, from the log tail
    const next = await call("assign_lane_iteration", { run_id: f.run.run_id, task_id: "T-1" });
    assert.doesNotMatch(next.command, /--place-file/, "only a lane's first iteration places model files");
    assert.equal(fs.existsSync(path.join(next.out_dir, "place.json")), false);
    const prompt = text(next.prompt_file);
    assert.match(prompt, /## Previous attempt \(iteration 1\) failed these checks\n### AC-1 `formal\/p\/tlc-check\.sh P-1\.1` \(exit 1\)\nNot accepted: bound property file formal\/p\/Rules\.tla differs from the approved plan/);
    assert.match(prompt, /not run: the files that define this check's success do not match the approved plan\n- bound property file formal\/p\/Rules\.tla differs/);
    // iteration 2: the harness does not put the file back; the executor restores it from the plan's copy
    runLane(next, `cp '${f.modelDir}/formal/p/Rules.tla' formal/p/Rules.tla`);
    const it2 = read(path.join(next.out_dir, "result.json"));
    assert.equal(it2.placed, undefined, "only a lane's first iteration places model files");
    assert.equal(it2.checks[0].exit, 0);
    assert.equal(it2.checks[0].property.binding.ok, true);
    assert.deepEqual(it2.checks[0].property.outcomes, { "P-1.1": "holds" });
    assert.equal(it2.all_passed, true);
    assert.equal(f.ranCount(), 1);
    const rec2 = await call("record_lane_iteration", { run_id: f.run.run_id, lane_id: next.lane_id });
    assert.equal(rec2.lane_status, "attesting");
    assert.equal(stateOf(f.run).pause ?? null, null, "a passing iteration does not pause");
    await close(f.run);
  });

  await test("lane-iter: a bound file the executor deleted is not run and is named as missing; so is a deleted runner", async () => {
    const f = await mkProp("lane-delete");
    const it = await iterate(f.run, `rm formal/p/Broken.cfg; ${EXEC_A}`, { route: true });
    const row = it.result.checks[0];
    assert.equal(row.exit, 1);
    assert.equal(row.acceptance_valid, false);
    assert.deepEqual(row.property.binding.problems, ["bound property file formal/p/Broken.cfg is missing"]);
    assert.equal(f.ranCount(), 0);
    assert.equal(it.rec.lane_status, "checking");
    await assertPaused(f.run, "lane L-1 iteration 1", "bound property file formal\\/p\\/Broken\\.cfg is missing");
    await unpause(f.run);
    // a later iteration places nothing (only a lane's first one does): the deleted file stays missing, and the runner,
    // which is a bound file too, is named when the executor deletes it
    const it2 = await iterate(f.run, "rm formal/p/tlc-check.sh");
    assert.equal(it2.result.placed, undefined);
    assert.deepEqual(it2.result.checks[0].property.binding.problems, ["bound property file formal/p/tlc-check.sh is missing", "bound property file formal/p/Broken.cfg is missing"]);
    assert.equal(it2.result.checks[0].exit, 1);
    assert.equal(f.ranCount(), 0, "the check does not even try to start a runner that is not there");
    // paused again, now naming both files
    await assertPaused(f.run, "lane L-1 iteration 2", "bound property file formal\\/p\\/tlc-check\\.sh is missing; bound property file formal\\/p\\/Broken\\.cfg is missing");
    await close(f.run);
  });

  await test("lane-iter: the unbound model body may change: binding ok, the check runs and the pin holds", async () => {
    const f = await mkProp("lane-body");
    const it = await iterate(f.run, `echo '\\* the model follows the code' >> formal/p/Model.tla; ${EXEC_A}`, { route: true });
    const row = it.result.checks[0];
    assert.deepEqual(row.property.binding, { ok: true, problems: [] });
    assert.deepEqual(row.property.outcomes, { "P-1.1": "holds" });
    assert.equal(row.exit, 0);
    assert.equal(row.acceptance_valid, true);
    assert.equal(it.result.all_passed, true);
    assert.equal(it.rec.lane_status, "attesting");
    assert.equal(f.ranCount(), 1);
    assert.equal(stateOf(f.run).pause ?? null, null, "a body edit is not a binding problem: no pause");
    assert.match(text(path.join(it.lane.worktree, "formal/p/Model.tla")), /the model follows the code/);
    await close(f.run);
  });

  await test("lane-iter: a runner that exits 0 without the holds line is not accepted, and the lane keeps iterating", async () => {
    const f = await mkProp("lane-noline", { out: "checking\nP-1.1: NOT CHECKED (witness never reached)\n", exit: 0 });
    const it = await iterate(f.run, EXEC_A, { route: true });
    const row = it.result.checks[0];
    assert.equal(row.exit, 0);
    assert.equal(row.property.binding.ok, true);
    assert.deepEqual(row.property.outcomes, { "P-1.1": "NOT CHECKED" });
    assert.equal(row.acceptance_valid, false);
    assert.equal(it.result.all_passed, false);
    assert.equal(it.rec.lane_status, "checking");
    assert.match(it.rec.failing[0].reason, /exited 0 but not every pin printed its holds line \(P-1\.1: NOT CHECKED\)/);
    assert.equal(stateOf(f.run).pause ?? null, null, "a pin that is not checked is the executor's to fix, not a binding problem: no pause");
    f.setOutcome("P-1.1: holds\n");
    const it2 = await iterate(f.run, "echo again >> a.txt");
    assert.equal(it2.rec.lane_status, "attesting");
    await close(f.run);
  });

  await test("lane-iter: a bound file replaced by a symlink to identical bytes is not the approved file: not run, named, and the run pauses", async () => {
    const f = await mkProp("lane-symlink");
    const it = await iterate(f.run, `rm formal/p/Rules.tla; ln -s '${f.modelDir}/formal/p/Rules.tla' formal/p/Rules.tla; ${EXEC_A}`, { route: true });
    assert.equal(text(path.join(it.lane.worktree, "formal/p/Rules.tla")), f.files[1].body, "the link reads as the approved bytes");
    const row = it.result.checks[0];
    assert.deepEqual(row.property.binding.problems, ["bound property file formal/p/Rules.tla is a symlink or under a symlinked directory, not the approved file"]);
    assert.equal(row.exit, 1);
    assert.equal(row.acceptance_valid, false);
    assert.equal(f.ranCount(), 0);
    await assertPaused(f.run, "lane L-1 iteration 1", "bound property file formal\\/p\\/Rules\\.tla is a symlink or under a symlinked directory, not the approved file");
    await close(f.run);
  });

  await test("lane-iter: the bound files moved behind a symlinked directory are not the approved files either: not run, named, and the run pauses", async () => {
    const f = await mkProp("lane-symlink-dir");
    const it = await iterate(f.run, `mv formal real-formal; ln -s real-formal formal; ${EXEC_A}`, { route: true });
    assert.equal(text(path.join(it.lane.worktree, "formal/p/Rules.tla")), f.files[1].body, "the files read as the approved bytes");
    const row = it.result.checks[0];
    assert.deepEqual(row.property.binding.problems, BOUND.map((b) => `bound property file ${b} is a symlink or under a symlinked directory, not the approved file`));
    assert.equal(row.exit, 1);
    assert.equal(f.ranCount(), 0);
    assert.equal(it.rec.lane_status, "checking");
    const st = await call("impl_status", { run_id: f.run.run_id });
    assert.equal(st.pause.by, "harness");
    assert.match(st.pause.reason, /formal\/p\/Rules\.tla is a symlink or under a symlinked directory, not the approved file/);
    await close(f.run);
  });

  await test("an unattended run pauses on a binding problem too: the unpause is the only next action and it is not mechanical", async () => {
    const f = await mkProp("lane-unattended", { createExtra: { unattended: true } });
    assert.equal(stateOf(f.run).unattended, true);
    const it = await iterate(f.run, `rm formal/p/Normal.cfg; ${EXEC_A}`, { route: true });
    assert.equal(it.rec.lane_status, "checking");
    const st = await assertPaused(f.run, "lane L-1 iteration 1", "bound property file formal\\/p\\/Normal\\.cfg is missing");
    assert.equal(st.unattended, true);
    assert.deepEqual(st.next_actions.map((a) => a.tool), ["unpause_impl_run"], "a dispatcher is given nothing else to issue");
    await close(f.run);
  });

  await test("wave-merge: a bound file edited on the merged head makes the merge check not accepted and not run, and the gate lists the pin as not checked with the file", async () => {
    const f = await mkProp("merge-edit", { shape: "split" });
    const w = await wave(f.run, [
      { task: "T-1", exec: `echo '-- weakened' >> formal/p/Rules.tla; ${EXEC_A}` },
      { task: "T-2", exec: "echo b > b.txt" },
    ]);
    assert.equal(w.jobs[0].result.checks.length, 0, "AC-1's check is a merge check: T-1 holds none");
    const row = w.manifest.checks.merge.find((c) => c.ac === "AC-1");
    assert.deepEqual(row.property.pins, ["P-1.1"]);
    assert.deepEqual(row.property.files.map((x) => x.path), BOUND, "the manifest carries the bound files (not the body) with their digests from the plan");
    assert.equal(row.property.files[1].sha256, sha(f.files[1].body));
    assert.equal(f.ranCount(), 0, "the runner was not run on the merged head");
    assert.equal(w.rec.all_checks_passed, false);
    const failing = w.rec.failing.find((c) => c.ac === "AC-1");
    assert.match(failing.reason, /bound property file formal\/p\/Rules\.tla differs from the approved plan/);
    const stored = stateOf(f.run).waves[0].merge.merge_checks.find((c) => c.ac === "AC-1");
    assert.equal(stored.property.binding.ok, false);
    assert.deepEqual(stored.property.outcomes, { "P-1.1": "NOT CHECKED" });
    // the merge recorded it: the run is paused for the operator, and the gate waits for the unpause
    await assertPaused(f.run, "wave 1 merge", "bound property file formal\\/p\\/Rules\\.tla differs from the approved plan \\(sha256 [0-9a-f]{12}, plan [0-9a-f]{12}\\)");
    await unpause(f.run);
    const gate = await call("open_wave_gate", { run_id: f.run.run_id });
    const { head, detail } = pinLines(gate.ac_list, "P-1.1");
    assert.match(head, /^    - P-1\.1 \[property: model\]: The provider records at most one successful charge across all attempts\. \(covers `src\/pay\/\*\*`, `src\/adapter\.txt`\)$/);
    assert.match(detail, /^      NOT CHECKED on this head \(bound property file formal\/p\/Rules\.tla differs from the approved plan \(sha256 [0-9a-f]{12}, plan [0-9a-f]{12}\)\); TOUCHED by this wave \(.*\): not credited; it stays open\. Do not count an example test as covering it\.$/);
    await close(f.run);
  });

  await test("wave-merge: a Verification command identical to the property check's does not share its run: the check still compares the bound files first", async () => {
    // the model files are committed, so the Verification command resolves and runs (plain, no binding) on the merged head too
    const f = await mkProp("merge-same-cmd", { shape: "split", inRepo: true, edit: (t) => t.replace(`- ${q("test -f README.md")}\n`, `- ${q("test -f README.md")}\n- ${q(`${RUN} P-1.1`)}\n`) });
    assert.deepEqual(stateOf(f.run).verification.map((v) => v.cmd), ["test -f README.md", `${RUN} P-1.1`]);
    const w = await wave(f.run, [
      { task: "T-1", exec: `echo '-- weakened' >> formal/p/Rules.tla; ${EXEC_A}` },
      { task: "T-2", exec: "echo b > b.txt" },
    ]);
    assert.ok(w.manifest.checks.verification.some((v) => v.cmd === `${RUN} P-1.1`), "the same command is also a Verification command");
    const row = stateOf(f.run).waves[0].merge.merge_checks.find((c) => c.ac === "AC-1");
    assert.equal(row.property.binding.ok, false, "the Verification run did not stand in for the property check's");
    assert.match(row.property.binding.problems[0], /formal\/p\/Rules\.tla differs from the approved plan/);
    assert.equal(row.exit, 1);
    const verification = stateOf(f.run).waves[0].merge.verification.find((c) => c.cmd === `${RUN} P-1.1`);
    assert.equal(verification.exit, 0, "the plain Verification command ran and printed its line");
    assert.equal("property" in verification, false);
    await close(f.run);
  });

  // ============================================================================================================ 3. placement

  await test("placement: the delivering task's first iteration finds the bound files and the body in its worktree, copied from the model directory, the runner still executable", async () => {
    const f = await mkProp("place");
    const seen = path.join(f.ctl, "seen.txt");
    const it = await iterate(f.run, `{ ls formal/p; test -x formal/p/tlc-check.sh && echo executable; cat formal/p/Model.tla; } > '${seen}'; ${EXEC_A}`, { route: true });
    // what the executor saw, before it ran
    const saw = text(seen);
    for (const p of ALL) assert.ok(saw.includes(path.basename(p)), `the executor saw ${p}: ${saw}`);
    assert.match(saw, /^executable$/m);
    assert.match(saw, /MODULE Model/);
    // what the worktree holds: every listed file, the bytes of the model directory, the runner's mode
    assert.deepEqual(it.result.placed.map((p) => [p.dest, p.outcome]), ALL.map((p) => [p, "placed"]));
    for (const file of f.files) {
      const dest = path.join(it.lane.worktree, file.path);
      assert.equal(text(dest), file.body, file.path);
      assert.equal(fs.statSync(dest).mode & 0o777, file.mode ?? 0o644, `mode of ${file.path}`);
    }
    assert.ok(fs.statSync(path.join(it.lane.worktree, RUN)).mode & 0o100, "the runner is executable");
    // the plan to place: the model directory beside the plan, repo-relative destinations, only the delivering task's
    const place = read(path.join(it.lane.out_dir, "place.json"));
    assert.deepEqual(place.files.map((x) => x.dest), ALL);
    for (const x of place.files) assert.equal(fs.realpathSync(x.src), fs.realpathSync(path.join(f.modelDir, x.dest)));
    assert.match(it.lane.command, / '--place-file' '[^']*place\.json'/);
    // the executor's prompt gains a section naming the files; the baseline ran before the files were there
    const eff = it.effective();
    assert.match(eff, /\n## Property model files\n\nThe approved plan's model files for this step's property pin are in your worktree/);
    for (const p of ALL) assert.ok(eff.includes(`- ${p}\n`), `the effective prompt lists ${p}`);
    assert.match(eff, /do not change them\. A changed or deleted bound file fails the check without running it/);
    assert.equal(it.result.base_checks[0].exit, 1);
    assert.match(it.result.base_checks[0].property.binding.problems[0], /is missing$/);
    // and with the files placed, the check ran and the pin holds
    assert.deepEqual(it.result.checks[0].property.outcomes, { "P-1.1": "holds" });
    assert.equal(it.rec.lane_status, "attesting");
    // the placed files are committed with the lane's work: they reach the integration branch
    assert.ok(git(f.repo, "ls-tree", "-r", "--name-only", it.lane.branch).split("\n").includes("formal/p/Rules.tla"));
    await close(f.run);
  });

  await test("placement never overwrites: a body already in the repo keeps its content and is reported present, the rest is placed", async () => {
    const f = await mkProp("place-present", { inRepo: ["formal/p/Model.tla"], repoBodies: { "formal/p/Model.tla": "---- MODULE Model ----\n\\* the repo's own body\n====\n" } });
    const it = await iterate(f.run, EXEC_A, { route: true });
    assert.deepEqual(it.result.placed.map((p) => [p.dest, p.outcome]), ALL.map((p) => [p, p === "formal/p/Model.tla" ? "present" : "placed"]));
    assert.match(text(path.join(it.lane.worktree, "formal/p/Model.tla")), /the repo's own body/);
    assert.equal(it.result.checks[0].property.binding.ok, true);
    await close(f.run);
  });

  await test("placement is the delivering task's only: assign_lane_iteration passes --place-file to the first delivering step, not to a later one or an unrelated one", async () => {
    const f = await mkProp("place-only", { shape: "split" });
    await call("route_wave", { run_id: f.run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
    const l1 = await call("assign_lane_iteration", { run_id: f.run.run_id, task_id: "T-1" });
    const l2 = await call("assign_lane_iteration", { run_id: f.run.run_id, task_id: "T-2" });
    assert.match(l1.command, / '--place-file' '[^']*place\.json'/);
    assert.doesNotMatch(l2.command, /--place-file/, "step 2 also delivers AC-1, but step 1 delivers it first");
    assert.equal(fs.existsSync(path.join(l1.out_dir, "place.json")), true);
    assert.equal(fs.existsSync(path.join(l2.out_dir, "place.json")), false);
    assert.deepEqual(read(path.join(l1.out_dir, "place.json")).files.map((x) => x.dest), ALL);
    await close(f.run);
    // a plan without property pins passes none, whatever the task
    const plain = path.join(root, "place-plain"); fs.mkdirSync(plain);
    const repo = makeRepo(plain);
    const planFile = path.join(plain, "plain.plan.md");
    write(planFile, `# plain\n> Status: APPROVED by user\n\n## Steps\n\n${STEP(1, "a.txt")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] ${q("test -f README.md")} |\n\n## Verification\n\n- ${q("test -f README.md")}\n`);
    const run = await createRun(repo, planFile);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    assert.doesNotMatch((await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" })).command, /--place-file/);
    await close(run);
  });

  await test("placeModelFiles: placed with the source's mode, present is kept, a missing source, a path outside the worktree and an ignored path are reported", () => {
    const wt = path.join(root, "place-unit"); fs.mkdirSync(wt);
    git(wt, "init", "-q", "-b", "main");
    write(path.join(wt, ".gitignore"), "ignored/\n");
    write(path.join(wt, "existing.txt"), "the worktree's own");
    const src = path.join(root, "place-unit-src"); fs.mkdirSync(src);
    putFile(path.join(src, "run.sh"), "#!/bin/sh\n", 0o755);
    putFile(path.join(src, "plain.cfg"), "cfg", 0o644);
    putFile(path.join(src, "other.txt"), "the model directory's own", 0o644);
    const list = [
      { src: path.join(src, "run.sh"), dest: "deep/er/run.sh" },
      { src: path.join(src, "plain.cfg"), dest: "plain.cfg" },
      { src: path.join(src, "other.txt"), dest: "existing.txt" },
      { src: path.join(src, "gone.txt"), dest: "gone.txt" },
      { src: path.join(src, "plain.cfg"), dest: "../escape.cfg" },
      { src: path.join(src, "plain.cfg"), dest: "/abs/escape.cfg" },
      { src: path.join(src, "plain.cfg"), dest: "ignored/plain.cfg" },
    ];
    const out = laneIter.placeModelFiles(list, wt);
    assert.deepEqual(out.map((o) => [o.dest, o.outcome]), [
      ["deep/er/run.sh", "placed"], ["plain.cfg", "placed"], ["existing.txt", "present"], ["gone.txt", "missing"],
      ["../escape.cfg", "refused"], ["/abs/escape.cfg", "refused"], ["ignored/plain.cfg", "refused"],
    ]);
    assert.equal(fs.statSync(path.join(wt, "deep/er/run.sh")).mode & 0o777, 0o755);
    assert.equal(fs.statSync(path.join(wt, "plain.cfg")).mode & 0o777, 0o644);
    assert.equal(text(path.join(wt, "existing.txt")), "the worktree's own");
    assert.match(out[3].reason, /^source .*gone\.txt unreadable \(ENOENT\)$/);
    assert.match(out[6].reason, /is ignored by git/);
    assert.equal(fs.existsSync(path.join(root, "escape.cfg")), false);
    // a second run places nothing new
    assert.deepEqual(laneIter.placeModelFiles(list.slice(0, 3), wt).map((o) => o.outcome), ["present", "present", "present"]);
  });

  await test("placeModelFiles: a destination that is a dangling symlink is reported, not a crash, and the link is left alone", () => {
    const wt = path.join(root, "place-dangling"); fs.mkdirSync(wt);
    git(wt, "init", "-q", "-b", "main");
    fs.symlinkSync("nowhere/Rules.tla", path.join(wt, "Rules.tla"));
    const src = path.join(root, "place-dangling-src"); fs.mkdirSync(src);
    putFile(path.join(src, "Rules.tla"), "approved", 0o644);
    let out;
    assert.doesNotThrow(() => { out = laneIter.placeModelFiles([{ src: path.join(src, "Rules.tla"), dest: "Rules.tla" }], wt); });
    assert.equal(fs.lstatSync(path.join(wt, "Rules.tla")).isSymbolicLink(), true, "the link is not written through or replaced");
    assert.notEqual(out?.[0]?.outcome, "placed");
  });

  await test("readPlaceFile: absent means none, an object or an array is read, a malformed list is refused", () => {
    assert.deepEqual(laneIter.readPlaceFile(undefined), []);
    const good = path.join(root, "place-good.json");
    write(good, { files: [{ src: "/a", dest: "b" }] });
    assert.deepEqual(laneIter.readPlaceFile(good), [{ src: "/a", dest: "b" }]);
    write(good, [{ src: "/a", dest: "b" }]);
    assert.deepEqual(laneIter.readPlaceFile(good), [{ src: "/a", dest: "b" }]);
    for (const bad of [{ files: [{ src: "/a" }] }, { files: "no" }, { files: [{ src: "", dest: "b" }] }, { nope: 1 }]) {
      write(good, bad);
      assert.throws(() => laneIter.readPlaceFile(good), /want \{"files": \[\{"src","dest"\}\]\}/, JSON.stringify(bad));
    }
  });

  // ================================================================================================================ 4. parser

  const parseRepo = path.join(root, "parse-repo"); fs.mkdirSync(parseRepo); write(path.join(parseRepo, "README.md"), "base");
  const D = (n) => sha(`file ${n}`);
  const parseText = ({ acRows, pins, propertyFiles }) => `# parse plan\n> Status: APPROVED by user on 2026-11-25\n\n## Steps\n\n1. **One.** Files: \`a.txt\`.\n   Depends on: none\n2. **Two.** Files: \`b.txt\`.\n   Depends on: none\n3. **Three.** Files: \`c.txt\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${acRows.join("\n")}\n${pins === null ? "" : `\n## Pins\n\n${pins.join("\n")}\n`}${propertyFiles === null ? "" : `\n## Property files\n\n${propertyFiles.join("\n")}\n`}`;
  const parse = (o) => impl.parsePlan(parseText(o), process.env.PATH, parseRepo);
  const RUNROW = (ac, n, tag = " [static_assertion]") => `| AC-${ac} | ${n} | ${q(`${RUN} P-${ac}.1`)}${tag} |`;
  const FILES1 = [`- P-1.1 ${q("formal/p/Rules.tla")} sha256:${D(1)}`, `- P-1.1 ${q("formal/p/Normal.cfg")} sha256:${D(2)}`, `- P-1.1 ${q("formal/p/Broken.cfg")} sha256:${D(3)}`, `- P-1.1 ${q(RUN)} sha256:${D(4)}`, `- P-1.1 ${q("formal/p/Model.tla")} unbound`];
  const acPin = (parsed, ac) => parsed.acs.find((a) => a.ac === ac);
  const warned = (parsed, re) => parsed.warnings.some((w) => re.test(w));

  await test("parsePlan: the marker, Covers: and ## Property files make a property pin with its bound and unbound files", () => {
    const p = parse({
      acRows: [RUNROW(1, 1), "| AC-2 | 2 | [static_assertion] [existing] `test -s README.md` |"],
      pins: ["- P-1.1 [property: model] The provider records at most one charge.", "  Covers: `./src/pay/adapter.ts`, `src/pay/**`", "  covers: `src/retry.ts`", "- P-2.1 add returns the sum"],
      propertyFiles: FILES1,
    });
    assert.deepEqual(p.problems, []);
    const pin = acPin(p, "AC-1").pins[0];
    assert.equal(pin.id, "P-1.1");
    assert.equal(pin.text, "The provider records at most one charge.", "the marker is not part of the pin's text");
    assert.deepEqual(pin.property, {
      kind: "model",
      covers: ["src/pay/adapter.ts", "src/pay/**", "src/retry.ts"],
      files: [
        { path: "formal/p/Rules.tla", sha256: D(1) }, { path: "formal/p/Normal.cfg", sha256: D(2) }, { path: "formal/p/Broken.cfg", sha256: D(3) },
        { path: RUN, sha256: D(4) }, { path: "formal/p/Model.tla", sha256: null },
      ],
    });
    assert.deepEqual(p.pins.find((x) => x.id === "P-1.1").property, pin.property, "the flat pin list carries it too");
    assert.deepEqual(acPin(p, "AC-2").pins, [{ id: "P-2.1", text: "add returns the sum" }], "an ordinary pin has no property part");
    assert.equal(p.warnings.some((w) => /Covers|property/i.test(w)), false, JSON.stringify(p.warnings));
    // the same AC through the helper a runner and the gate use
    assert.deepEqual(impl.checkProperty({ acs: p.acs }, "AC-1"), { pins: ["P-1.1"], files: [{ path: "formal/p/Rules.tla", sha256: D(1) }, { path: "formal/p/Normal.cfg", sha256: D(2) }, { path: "formal/p/Broken.cfg", sha256: D(3) }, { path: RUN, sha256: D(4) }] });
    assert.equal(impl.checkProperty({ acs: p.acs }, "AC-2"), null);
    // marker spelling: case and spaces
    const q2 = parse({ acRows: [RUNROW(1, 1)], pins: ["- **P-1.1** [ Property : MODEL ] Rule one.", "  Covers: `src/a.ts`"], propertyFiles: FILES1 });
    assert.equal(acPin(q2, "AC-1").pins[0].property.kind, "model");
    assert.equal(acPin(q2, "AC-1").pins[0].text, "Rule one.");
  });

  await test("parsePlan: a property pin with no bound file is a plan problem, whether none are listed or all are unbound; a missing Covers: is a warning", () => {
    const row = ["| AC-1 | 1 | `test -s README.md` |"];
    const none = parse({ acRows: row, pins: ["- P-1.1 [property: model] The rule.", "  Covers: `src/a.ts`"], propertyFiles: null });
    assert.equal(none.problems.length, 1, JSON.stringify(none.problems));
    assert.match(none.problems[0], /^pins: P-1\.1 is a property pin with no bound file under "## Property files" /);
    const unbound = parse({ acRows: row, pins: ["- P-1.1 [property: model] The rule.", "  Covers: `src/a.ts`"], propertyFiles: [`- P-1.1 ${q("formal/p/Model.tla")} unbound`] });
    assert.equal(unbound.problems.length, 1, JSON.stringify(unbound.problems));
    assert.match(unbound.problems[0], /P-1\.1 is a property pin with no bound file/);
    // one bound file is enough for the parser; the other pin of the AC does not borrow it
    const second = parse({ acRows: row, pins: ["- P-1.1 [property: model] The rule.", "  Covers: `src/a.ts`", "- P-1.2 [property: model] Another rule.", "  Covers: `src/a.ts`"], propertyFiles: [`- P-1.1 ${q("formal/p/Rules.tla")} sha256:${D(1)}`] });
    assert.deepEqual(second.problems.map((x) => x.match(/P-1\.\d/)[0]), ["P-1.2"]);
    const nocover = parse({ acRows: row, pins: ["- P-1.1 [property: model] The rule."], propertyFiles: [`- P-1.1 ${q("formal/p/Rules.tla")} sha256:${D(1)}`] });
    assert.deepEqual(nocover.problems, []);
    assert.ok(warned(nocover, /^pins: P-1\.1: a property pin with no "Covers:" line: the gate cannot tell when a wave changed the code its model describes$/), JSON.stringify(nocover.warnings));
  });

  await test("create_impl_run refuses a property pin with no bound file", async () => {
    const f = await mkProp("create-unbound", { create: false, edit: (t) => t.replace(/sha256:[0-9a-f]{64}/g, "unbound") });
    await assert.rejects(createRun(f.repo, f.plan), (e) => /property pin with no bound file under "## Property files"/.test(e.message) && /no runnable check in "verified by"/.test(e.message));
    assert.equal(fs.existsSync(path.join(f.repo, ".spec-ralph", "tracker.json")), false, "no run was created");
  });

  await test("parsePlan: an unsupported kind is a warning and an ordinary pin: no property part, its Covers: and files are ignored", () => {
    const p = parse({
      acRows: ["| AC-1 | 1 | `test -s README.md` |"],
      pins: ["- P-1.1 [property: proof] The rule is proved.", "  Covers: `src/a.ts`"],
      propertyFiles: [`- P-1.1 ${q("formal/p/Rules.tla")} sha256:${D(1)}`],
    });
    assert.deepEqual(p.problems, [], "an ordinary pin needs no bound file");
    assert.ok(warned(p, /^pins: P-1\.1: property kind "proof" is not supported \(only model\); it is checked as an ordinary pin$/), JSON.stringify(p.warnings));
    assert.deepEqual(acPin(p, "AC-1").pins, [{ id: "P-1.1", text: "The rule is proved." }], "the marker is stripped, the pin is ordinary");
    assert.ok(warned(p, /^pins: P-1\.1: "Covers:" belongs to a property pin; ignored$/), JSON.stringify(p.warnings));
    assert.ok(warned(p, /^"## Property files": P-1\.1 is not a property pin \(no \[property: model\] marker\); its files are ignored$/), JSON.stringify(p.warnings));
    // so its check, which runs no test, is warned about as any pinned AC's would be
    assert.ok(warned(p, /^AC-1: it has pins, but its check `test -s README\.md` runs no test/), JSON.stringify(p.warnings));
    assert.equal(impl.checkProperty({ acs: p.acs }, "AC-1"), null);
  });

  await test("parsePlan: a malformed ## Property files line, an unsafe path, a path listed twice and one digest per file are plan problems", () => {
    const row = [RUNROW(1, 1)];
    const pins = ["- P-1.1 [property: model] The rule.", "  Covers: `src/a.ts`", "- P-1.2 [property: model] The other rule.", "  Covers: `src/a.ts`"];
    const lines = [
      `- P-1.1 ${q("formal/p/Rules.tla")} sha256:${D(1)}`,
      `- P-1.1 formal/p/Plain.tla sha256:${D(2)}`,
      `- P-1.1 ${q("formal/p/Short.cfg")} sha256:abc123`,
      `- P-1.1 ${q("formal/p/Maybe.cfg")}`,
      `- P-1.1 ${q("../outside.cfg")} sha256:${D(3)}`,
      `- P-1.1 ${q("/abs/Rules.cfg")} sha256:${D(3)}`,
      `- P-1.1 ${q("formal/p/Rules.tla")} sha256:${D(1)}`,
      `- P-1.2 ${q("formal/p/Rules.tla")} sha256:${D(9)}`,
      `- P-1.2 ${q("formal/p/Model.tla")} unbound`,
      `- P-9.9 ${q("formal/p/Ghost.tla")} sha256:${D(5)}`,
    ];
    const p = parse({ acRows: row, pins, propertyFiles: lines });
    const has = (re) => p.problems.some((x) => re.test(x));
    assert.ok(has(/"## Property files": "P-1\.1 formal\/p\/Plain\.tla sha256:[0-9a-f]+" is not `P-<ac>\.<n> `path` sha256:<64 hex>` or `\.\.\. unbound`/), JSON.stringify(p.problems));
    assert.ok(has(/"P-1\.1 `formal\/p\/Short\.cfg` sha256:abc123" is not/));
    assert.ok(has(/"P-1\.1 `formal\/p\/Maybe\.cfg`" is not/));
    assert.ok(has(/P-1\.1: `\.\.\/outside\.cfg` is not a plain path relative to the repo root/));
    assert.ok(has(/P-1\.1: `\/abs\/Rules\.cfg` is not a plain path relative to the repo root/));
    assert.ok(has(/P-1\.1: `formal\/p\/Rules\.tla` is listed twice/));
    assert.ok(has(/`formal\/p\/Rules\.tla` is listed with different digests \(/), "one file, two digests");
    assert.equal(p.problems.some((x) => /P-1\.2 is a property pin with no bound file/.test(x)), false, "P-1.2 has a bound file (with the other digest, reported above)");
    assert.ok(warned(p, /^"## Property files": P-9\.9 is not a pin under "## Pins"; its files are ignored$/));
    // parsePropertyFiles on its own: bold ids, ./ prefixes and upper-case hex
    const direct = impl.parsePropertyFiles([`- **P-4.2** ${q("./formal/p/Rules.tla")} sha256:${D(1).toUpperCase()}`, "", "plain prose"]);
    assert.deepEqual(direct.problems, []);
    assert.deepEqual(direct.byPin.get("P-4.2"), [{ path: "formal/p/Rules.tla", sha256: D(1) }]);
    assert.deepEqual(impl.parsePropertyFiles(null), { byPin: new Map(), problems: [] });
  });

  await test("parsePlan: the 'runs no test' warning is not raised for an AC whose pins are all property pins, and is for a mixed AC", () => {
    const rows = [RUNROW(1, 1), `| AC-2 | 2 | ${q(`${RUN} P-2.1`)} [static_assertion] |`, "| AC-3 | 3 | `test -s README.md` |"];
    const files = [...FILES1, `- P-2.1 ${q("formal/p/Rules.tla")} sha256:${D(1)}`, `- P-2.2 ${q("formal/p/Rules.tla")} sha256:${D(1)}`];
    const pins = [
      "- P-1.1 [property: model] The rule.", "  Covers: `src/a.ts`", "- P-1.2 [property: model] A second rule of the same AC.", "  Covers: `src/a.ts`",
      "- P-2.1 [property: model] A rule beside an example.", "  Covers: `src/a.ts`", "- P-2.2 an ordinary example pin on the same AC",
      "- P-3.1 an ordinary pin on a check that runs no test",
    ];
    const p = parse({ acRows: rows, pins, propertyFiles: files });
    assert.deepEqual(p.problems.filter((x) => !/P-1\.2|P-2\.2/.test(x)), [], JSON.stringify(p.problems));
    const noTest = p.warnings.filter((w) => /runs no test/.test(w));
    assert.equal(noTest.some((w) => w.startsWith("AC-1:")), false, `all pins are property pins: ${JSON.stringify(noTest)}`);
    assert.ok(noTest.some((w) => /^AC-2: it has pins, but its check `formal\/p\/tlc-check\.sh P-2\.1` runs no test/.test(w)), `a mixed AC still warns: ${JSON.stringify(noTest)}`);
    assert.ok(noTest.some((w) => w.startsWith("AC-3:")), "an ordinary pin on a check that runs no test warns as before");
  });

  await test("parsePlan: the bound runner resolves although it is not in the repo; unbound, or unlisted, it does not", () => {
    const pins = ["- P-1.1 [property: model] The rule.", "  Covers: `src/a.ts`"];
    const bound = parse({ acRows: [RUNROW(1, 1)], pins, propertyFiles: FILES1 });
    assert.equal(fs.existsSync(path.join(parseRepo, RUN)), false);
    assert.equal(acPin(bound, "AC-1").check.cmd, `${RUN} P-1.1`);
    assert.equal(bound.problems.length, 0);
    assert.equal(bound.tasks[0].local_checks[0].cmd, `${RUN} P-1.1`, "AC-1 is step 1's own check");
    const dotted = parse({ acRows: [`| AC-1 | 1 | ${q(`./${RUN} P-1.1`)} [static_assertion] |`], pins, propertyFiles: FILES1 });
    assert.equal(acPin(dotted, "AC-1").check.cmd, `./${RUN} P-1.1`, "a ./ prefix on the command still resolves to the bound file");
    // the control: the same plan with the runner unbound (another file stays bound so only the check is at issue)
    const unboundRunner = parse({ acRows: [RUNROW(1, 1)], pins, propertyFiles: FILES1.map((l) => (l.includes(RUN) ? `- P-1.1 ${q(RUN)} unbound` : l)) });
    assert.equal(acPin(unboundRunner, "AC-1").check, null);
    assert.ok(unboundRunner.problems.some((x) => /^AC-1: no runnable check in "verified by"/.test(x)), JSON.stringify(unboundRunner.problems));
    const unlisted = parse({ acRows: [RUNROW(1, 1)], pins, propertyFiles: FILES1.filter((l) => !l.includes(RUN)) });
    assert.ok(unlisted.problems.some((x) => /^AC-1: no runnable check in "verified by"/.test(x)));
    // a bound file that is not the program does not make an arbitrary program resolve
    const other = parse({ acRows: [`| AC-1 | 1 | ${q("formal/p/other.sh P-1.1")} [static_assertion] |`], pins, propertyFiles: FILES1 });
    assert.equal(acPin(other, "AC-1").check, null);
  });

  await test("parsePlan: only the files of a [property: model] pin make a check's program resolve; an unsupported kind's or an ordinary pin's do not", () => {
    const noRunnable = (p) => p.problems.some((x) => /^AC-1: no runnable check in "verified by"/.test(x));
    const model = parse({ acRows: [RUNROW(1, 1)], pins: ["- P-1.1 [property: model] The rule.", "  Covers: `src/a.ts`"], propertyFiles: FILES1 });
    assert.equal(noRunnable(model), false, "control: a model pin's bound runner resolves");
    const proof = parse({ acRows: [RUNROW(1, 1)], pins: ["- P-1.1 [property: proof] The rule is proved.", "  Covers: `src/a.ts`"], propertyFiles: FILES1 });
    assert.equal(acPin(proof, "AC-1").check, null);
    assert.equal(noRunnable(proof), true, JSON.stringify(proof.problems));
    assert.ok(warned(proof, /^"## Property files": P-1\.1 is not a property pin \(no \[property: model\] marker\); its files are ignored$/));
    const ordinary = parse({ acRows: [RUNROW(1, 1)], pins: ["- P-1.1 an ordinary example pin"], propertyFiles: FILES1 });
    assert.equal(noRunnable(ordinary), true);
    // one AC, two pins: the model pin's files resolve it, the proof pin's are ignored
    const mixed = parse({
      acRows: [RUNROW(1, 1)],
      pins: ["- P-1.1 [property: proof] The rule is proved.", "- P-1.2 [property: model] The model rule.", "  Covers: `src/a.ts`"],
      propertyFiles: [...FILES1, `- P-1.2 ${q("formal/p/Rules.tla")} sha256:${D(1)}`, `- P-1.2 ${q(RUN)} sha256:${D(4)}`],
    });
    assert.equal(noRunnable(mixed), false);
    assert.equal(acPin(mixed, "AC-1").pins.find((x) => x.id === "P-1.1").property, undefined);
    assert.ok(acPin(mixed, "AC-1").pins.find((x) => x.id === "P-1.2").property);
  });

  await test("parsePlan: a property AC's check_kind defaults to static_assertion; another tag is kept and warned about; an ordinary AC is untouched", () => {
    const pins = ["- P-1.1 [property: model] The rule.", "  Covers: `src/a.ts`", "- P-2.1 [property: model] The second rule.", "  Covers: `src/a.ts`", "- P-3.1 [property: model] The third rule.", "  Covers: `src/a.ts`"];
    const files = [1, 2, 3].map((n) => `- P-${n}.1 ${q(`formal/p/R${n}.tla`)} sha256:${D(n)}\n- P-${n}.1 ${q(RUN)} sha256:${D(4)}`).join("\n").split("\n");
    const p = parse({
      acRows: [RUNROW(1, 1, ""), RUNROW(2, 2), RUNROW(3, 3, " [behavioral_test]")],
      pins, propertyFiles: files,
    });
    assert.deepEqual(p.problems, [], JSON.stringify(p.problems));
    assert.equal(acPin(p, "AC-1").check.check_kind, "static_assertion", "untagged");
    assert.equal(p.tasks[0].local_checks[0].check_kind, "static_assertion", "the check the runner receives carries it too");
    assert.equal(acPin(p, "AC-2").check.check_kind, "static_assertion", "tagged");
    assert.equal(acPin(p, "AC-3").check.check_kind, "behavioral_test", "another tag is not overwritten");
    assert.ok(warned(p, /^AC-3: its check is tagged \[behavioral_test\], but a property pin's runner is a \[static_assertion\]$/), JSON.stringify(p.warnings));
    assert.equal(warned(p, /^AC-1: its check is tagged/), false);
    const plain = parse({ acRows: ["| AC-1 | 1 | `test -s README.md` |"], pins: ["- P-1.1 an ordinary pin"], propertyFiles: null });
    assert.equal(acPin(plain, "AC-1").check.check_kind, undefined, "the default is for property ACs only");
  });

  // ================================================================================================================ 5. gate list

  // The delivering wave: the model files arrive with it, so the pin is credited and touched.
  await test("gate list: a pin credited for the first time, in the wave that brought its model files, names them and asks for the mapping to be accepted; no example-test coverage is required", async () => {
    const f = await mkProp("gate-delivering");
    const w = await wave(f.run, [{ task: "T-1", exec: EXEC_A }]);
    assert.equal(w.rec.all_checks_passed, true, JSON.stringify(w.rec.failing));
    const rows = w.manifest.checks.local.filter((c) => c.ac === "AC-1");
    assert.equal(rows.length, 1, "T-1 is done: its check runs again on the merged head");
    assert.deepEqual(rows[0].property.pins, ["P-1.1"]);
    const stored = stateOf(f.run).waves[0].merge.local_checks.find((c) => c.ac === "AC-1");
    assert.deepEqual(stored.property.outcomes, { "P-1.1": "holds" });
    const gate = await call("open_wave_gate", { run_id: f.run.run_id });
    const lines = gate.ac_list.split("\n");
    const at = lines.findIndex((l) => l.startsWith("- AC-1: "));
    assert.match(lines[at], /^- AC-1: AC-1, delivered by plan step 1: Step 1 — check: `formal\/p\/tlc-check\.sh P-1\.1` \(plan step 1\)$/);
    assert.equal(lines[at + 1], "  - PROPERTY PINS (a model checker decides the rule within the bounds the plan approved; no example test is required for them):");
    assert.doesNotMatch(gate.ac_list.split("\n- AC-2")[0], /REQUIRED COVERAGE/, "a property pin is not required coverage");
    const { head, detail } = pinLines(gate.ac_list, "P-1.1");
    assert.equal(head, `    - P-1.1 [property: model]: ${PIN_TEXT["P-1.1"]} (covers \`src/pay/**\`, \`src/adapter.txt\`)`);
    // the first wave that credits a pin is where the model's mapping to the code is accepted
    assert.equal(detail, `      CREDITED on this head for the first time (\`P-1.1: holds\` in the check log); TOUCHED by this wave (${TOUCHED_ALL}): accept the model's mapping to the code now (see your stance), as if touched.`);
    // the verify lane is told how to read these lines
    const verify = gate.gate_lanes.find((l) => l.role === "verify").prompt_skeleton;
    assert.match(verify, /PROPERTY PINS in the AC list are decided by a model checker, not by an example test\. A pin marked CREDITED and not touched by this wave gets no review from you\./);
    assert.match(verify, /the model no longer describes the code[\s\S]*the promise changed on purpose[\s\S]*the promise may be broken/);
    await close(f.run);
  });

  await test("gate list: wave 1 credits a pin for the first time even when it touched nothing of the pin's; a later wave that does not touch it gets no review", async () => {
    // the model files are committed at base: wave 1 changes none of them, and the pin is still new at the gate
    const g = await mkProp("gate-first-untouched", { inRepo: true });
    await wave(g.run, [{ task: "T-1", exec: EXEC_A }]);
    const gate1 = await call("open_wave_gate", { run_id: g.run.run_id });
    assert.equal(pinLines(gate1.ac_list, "P-1.1").detail, `      CREDITED on this head for the first time (\`P-1.1: holds\` in the check log); ${NOT_TOUCHED}: accept the model's mapping to the code now (see your stance), as if touched.`);
    await close(g.run);
    // wave 1 credits (and its gate is recorded); wave 2 touches none of the pin's files
    const f = await mkProp("gate-untouched");
    await wave(f.run, [{ task: "T-1", exec: EXEC_A }]);
    gateSettled(f.run);
    const w2 = await wave(f.run, [{ task: "T-2", exec: "echo b > b.txt" }]);
    assert.equal(f.ranCount() >= 2, true, "AC-1's check ran again on wave 2's merged head");
    assert.ok(w2.manifest.checks.local.some((c) => c.ac === "AC-1" && c.property), "a done task's property check rides along with its binding");
    const gate = await call("open_wave_gate", { run_id: f.run.run_id });
    const noReview = `      CREDITED on this head (\`P-1.1: holds\` in the check log); ${NOT_TOUCHED}: no review.`;
    assert.equal(pinLines(gate.ac_list, "P-1.1").detail, noReview);
    // an earlier wave counts only with its merge AND its gate: take the gate away and this wave is the first one again
    const st = stateOf(f.run); st.waves[0].gate = null; write(f.run.state_file, st);
    const again = await call("open_wave_gate", { run_id: f.run.run_id });
    assert.equal(again.idempotent, true);
    const first = `      CREDITED on this head for the first time (\`P-1.1: holds\` in the check log); ${NOT_TOUCHED}: accept the model's mapping to the code now (see your stance), as if touched.`;
    assert.equal(pinLines(again.ac_list, "P-1.1").detail, first);
    // and with it back, the earlier credit counts again
    st.waves[0].gate = { cycle: 1, status: "OPEN", no_review: "test fixture" }; write(f.run.state_file, st);
    assert.equal(pinLines((await call("open_wave_gate", { run_id: f.run.run_id })).ac_list, "P-1.1").detail, noReview);
    // a gate that reviewed nothing (gate_scope none) accepted no mapping: a credit on that wave leaves the pin new
    st.waves[0].gate_scope = { scope: "none", why: "the wave landed nothing (integration head unchanged) and no finding awaits a FIXED attestation", sat_out: [] };
    write(f.run.state_file, st);
    assert.equal(pinLines((await call("open_wave_gate", { run_id: f.run.run_id })).ac_list, "P-1.1").detail, first, "credited only on a no-review wave: still for the first time");
    // a wave that was reviewed (full or light) counts
    for (const scope of ["full", "light"]) {
      st.waves[0].gate_scope = { scope, why: "fixture", sat_out: [] }; write(f.run.state_file, st);
      assert.equal(pinLines((await call("open_wave_gate", { run_id: f.run.run_id })).ac_list, "P-1.1").detail, noReview, scope);
    }
    await close(f.run);
  });

  await test("gate list: a credited pin is TOUCHED by a covered file (a glob match) or by the unbound model body, and the line names what changed", async () => {
    const f = await mkProp("gate-touched");
    await wave(f.run, [{ task: "T-1", exec: EXEC_A }]);
    gateSettled(f.run);
    await wave(f.run, [
      { task: "T-2", exec: "mkdir -p src/pay && echo retry > src/pay/retry.txt && echo b > b.txt" },
      { task: "T-3", exec: "echo '\\* an action changed' >> formal/p/Model.tla" },
    ]);
    const gate = await call("open_wave_gate", { run_id: f.run.run_id });
    const { detail } = pinLines(gate.ac_list, "P-1.1");
    assert.equal(detail, "      CREDITED on this head (`P-1.1: holds` in the check log); TOUCHED by this wave (`formal/p/Model.tla`, `src/pay/retry.txt`): review it (see your stance).");
    assert.equal(detail.includes("b.txt"), false, "a file the pin does not list or cover is not named");
    await close(f.run);
  });

  await test("gate list: a pin whose check failed is NOT CHECKED, not credited, and stays open", async () => {
    const f = await mkProp("gate-failed", { shape: "split", out: "checking\nP-1.1: VIOLATED\n", exit: 1 });
    const w = await wave(f.run, [{ task: "T-1", exec: EXEC_A }, { task: "T-2", exec: "echo b > b.txt" }]);
    assert.equal(w.rec.all_checks_passed, false);
    assert.equal(f.ranCount(), 1);
    const stored = stateOf(f.run).waves[0].merge.merge_checks.find((c) => c.ac === "AC-1");
    assert.deepEqual(stored.property.outcomes, { "P-1.1": "VIOLATED" });
    const gate = await call("open_wave_gate", { run_id: f.run.run_id });
    const { detail } = pinLines(gate.ac_list, "P-1.1");
    // not checked still says whether the wave touched the pin's files (here it brought them)
    assert.equal(detail, `      NOT CHECKED on this head (its check failed (exit 1)); TOUCHED by this wave (${TOUCHED_ALL}): not credited; it stays open. Do not count an example test as covering it.`);
    await close(f.run);
    // the model files already in the repo: the same failure on a wave that touched none of them
    const g = await mkProp("gate-failed-untouched", { shape: "split", inRepo: true, out: "checking\nP-1.1: VIOLATED\n", exit: 1 });
    await wave(g.run, [{ task: "T-1", exec: EXEC_A }, { task: "T-2", exec: "echo b > b.txt" }]);
    const gate2 = await call("open_wave_gate", { run_id: g.run.run_id });
    assert.equal(pinLines(gate2.ac_list, "P-1.1").detail, `      NOT CHECKED on this head (its check failed (exit 1)); ${NOT_TOUCHED}: not credited; it stays open. Do not count an example test as covering it.`);
    await close(g.run);
  });

  await test("gate list: a deferred check leaves the pin NOT CHECKED; the wave that lands the rest credits it for the first time, though it touched nothing of the pin's", async () => {
    const f = await mkProp("gate-deferred", { shape: "split" });
    const w1 = await wave(f.run, [{ task: "T-1", exec: EXEC_A }]);
    assert.deepEqual(w1.rec.deferred_merge_checks.map((d) => [d.ac, d.waiting_on]), [["AC-1", ["T-2"]]]);
    assert.equal(f.ranCount(), 0, "the check did not run: its delivering step has not landed");
    const gate1 = await call("open_wave_gate", { run_id: f.run.run_id });
    assert.equal(pinLines(gate1.ac_list, "P-1.1").detail, `      NOT CHECKED on this head (its check is deferred: the delivering task has not landed); TOUCHED by this wave (${TOUCHED_ALL}): not credited; it stays open. Do not count an example test as covering it.`);
    await close(f.run);
    // the same plan over two waves: wave 1 delivered the model (and was gated without a credit), wave 2 lands step 2
    const g = await mkProp("gate-split-credited", { shape: "split" });
    await wave(g.run, [{ task: "T-1", exec: EXEC_A }]);
    gateSettled(g.run);
    const w2 = await wave(g.run, [{ task: "T-2", exec: "echo b > b.txt" }]);
    assert.deepEqual(w2.rec.deferred_merge_checks, []);
    assert.equal(g.ranCount(), 1);
    const row = stateOf(g.run).waves[1].merge.merge_checks.find((c) => c.ac === "AC-1");
    assert.deepEqual(row.property, { outcomes: { "P-1.1": "holds" }, binding: { ok: true, problems: [] } });
    const gate2 = await call("open_wave_gate", { run_id: g.run.run_id });
    assert.equal(pinLines(gate2.ac_list, "P-1.1").detail, `      CREDITED on this head for the first time (\`P-1.1: holds\` in the check log); ${NOT_TOUCHED}: accept the model's mapping to the code now (see your stance), as if touched.`);
    await close(g.run);
  });

  await test("gate list: a pin is not credited while a task that delivers its AC is held back (its branch did not merge): the check passed without that task's code", async () => {
    // step 2 delivers the property AC and conflicts with step 1 at the merge; the model files are in the repo, so the check
    // passes on a head that has none of step 2's code
    const f = await mkProp("gate-heldback", { shape: "late", inRepo: true });
    const w = await wave(f.run, [{ task: "T-1", exec: "echo one > shared.txt" }, { task: "T-2", exec: "echo two > shared.txt" }]);
    assert.equal(w.rec.conflicts.length, 1);
    assert.equal(w.rec.conflicts[0].task_id, "T-2");
    const row = stateOf(f.run).waves[0].merge.local_checks.find((c) => c.ac === "AC-1");
    assert.deepEqual(row.property.outcomes, { "P-1.1": "holds" }, "the check itself passed on the merged head");
    assert.equal(row.exit, 0);
    const gate = await call("open_wave_gate", { run_id: f.run.run_id });
    assert.equal(pinLines(gate.ac_list, "P-1.1").detail, `      NOT CHECKED on this head (a task that delivers it has not landed (T-2)); ${NOT_TOUCHED}: not credited; it stays open. Do not count an example test as covering it.`);
    await close(f.run);
  });

  await test("record_wave_merge does not pause on a binding failure of a deferred check (its delivering branch did not land), so the repair lane runs", async () => {
    // step 2 delivers the property AC and carries its model files; it conflicts with step 1 at the merge, so the merged head
    // has none of the bound files and the check's binding fails only because that branch is not there
    const f = await mkProp("merge-deferred-binding", { shape: "late" });
    const w = await wave(f.run, [{ task: "T-1", exec: "echo one > shared.txt" }, { task: "T-2", exec: "echo two > shared.txt" }]);
    assert.equal(w.rec.conflicts.length, 1);
    assert.equal(w.rec.conflicts[0].task_id, "T-2");
    const row = stateOf(f.run).waves[0].merge.local_checks.find((c) => c.ac === "AC-1");
    assert.equal(row.property.binding.ok, false, "the check's binding failed on the merged head");
    assert.deepEqual(row.property.binding.problems, BOUND.map((b) => `bound property file ${b} is missing`));
    assert.equal(f.ranCount(), 1, "the runner ran once, in T-2's own lane: the merged head did not run it");
    assert.deepEqual(w.rec.deferred_merge_checks.map((d) => [d.ac, d.waiting_on]), [["AC-1", ["T-2"]]], "it waits for T-2, as any failed check of an unlanded task does");
    assert.equal(w.rec.failing.some((c) => c.ac === "AC-1"), false);
    assert.equal(stateOf(f.run).pause ?? null, null, "no pause: the branch that carries the files is the repair's to land");
    assert.equal(w.rec.new_tasks.length, 1, "the merge-conflict repair task");
    // and the repair lane can be handed out
    gateSettled(f.run);
    await call("route_wave", { run_id: f.run.run_id, candidates: [{ task_id: w.rec.new_tasks[0] }] });
    const repair = await call("assign_lane_iteration", { run_id: f.run.run_id, task_id: w.rec.new_tasks[0] });
    assert.ok(repair.lane_id);
    await close(f.run);
    // a binding failure of a check that is not deferred still pauses: the wave-merge edit test (the delivering branch landed, the file differs)
  });

  await test("gate list: exit 0 without a holds line is NOT CHECKED, and un-credits the sibling pin that did hold", async () => {
    const f = await mkProp("gate-noline", { shape: "split", pinIds: ["P-1.1", "P-1.2"], out: "checking both\nP-1.1: holds\n", exit: 0 });
    const w = await wave(f.run, [{ task: "T-1", exec: EXEC_A }, { task: "T-2", exec: "echo b > b.txt" }]);
    assert.equal(w.rec.all_checks_passed, false);
    const stored = stateOf(f.run).waves[0].merge.merge_checks.find((c) => c.ac === "AC-1");
    assert.deepEqual(stored.property.outcomes, { "P-1.1": "holds", "P-1.2": "NOT CHECKED" });
    const gate = await call("open_wave_gate", { run_id: f.run.run_id });
    for (const id of ["P-1.1", "P-1.2"]) {
      const { detail } = pinLines(gate.ac_list, id);
      assert.match(detail, /^      NOT CHECKED on this head \(.*P-1\.2: NOT CHECKED.*\); TOUCHED by this wave \(.*\): not credited; it stays open\. Do not count an example test as covering it\.$/, `${id}: ${detail}`);
    }
    assert.equal(gate.ac_list.includes("CREDITED on this head"), false);
    await close(f.run);
  });

  await test("gate list: an AC with no property pin lists as before, and an AC's ordinary pins keep their REQUIRED COVERAGE beside its property pins", async () => {
    const f = await mkProp("gate-mixed", {
      shape: "single",
      edit: (t) => t.replace("## Property files", "- P-1.9 an ordinary example pin on the same AC\n\n## Property files"),
    });
    const w = await wave(f.run, [{ task: "T-1", exec: EXEC_A }]);
    assert.equal(w.rec.all_checks_passed, true, JSON.stringify(w.rec.failing));
    const gate = await call("open_wave_gate", { run_id: f.run.run_id });
    const lines = gate.ac_list.split("\n");
    const at = lines.findIndex((l) => l.startsWith("- AC-1: "));
    assert.equal(lines[at + 1], "  - REQUIRED COVERAGE (no lane writes these tests first; each pin needs a test on the merged head, and a pin without one is a finding):");
    assert.equal(lines[at + 2], "    - P-1.9: an ordinary example pin on the same AC");
    assert.match(lines[at + 3], /^  - PROPERTY PINS /);
    assert.match(lines[at + 4], /^    - P-1\.1 \[property: model\]/);
    assert.equal(lines.filter((l) => l.includes("PROPERTY PINS")).length, 1);
    await close(f.run);
  });

  await test("workspace run: the model files go to the first delivering step in the repo the check runs in, from the model directory's own folder for that repo", async () => {
    const ws = path.join(root, "ws-place"); fs.mkdirSync(ws);
    write(path.join(ws, ".spec-workspace.json"), { id: "ws-place" });
    const ctl = path.join(ws, "ctl");
    write(path.join(ctl, "out.txt"), "P-1.1: holds\n"); write(path.join(ctl, "exit.txt"), "0");
    const files = modelFiles(ctl);
    const api = initRepo(path.join(ws, "api")); const web = initRepo(path.join(ws, "web"));
    // the model files of the web repo are drafted under <model>/web/, mirroring that repo's paths
    const modelDir = path.join(ws, ".claude", "specs", "ws-place.model");
    for (const f of files) putFile(path.join(modelDir, "web", f.path), f.body, f.mode ?? 0o644);
    const plan = path.join(ws, ".claude", "specs", "ws-place.plan.md");
    write(plan, [
      "# workspace plan", "> Status: APPROVED by user on 2026-11-25", "", "## Repos", "- `api`", "- `web`", "",
      "## Steps", "1. **Api first.**", "   - Repo: api", "   - Files: `a.txt`", "   - Depends on: none",
      "2. **Web second.**", "   - Repo: web", "   - Files: `b.txt`", "   - Depends on: none", "",
      "## AC trace table", "| AC | Delivering step | Verified by |", "|---|---|---|",
      `| AC-1 | 1, 2 | [web] ${q(`${RUN} P-1.1`)} [static_assertion] |`, "",
      "## Pins", `- P-1.1 [property: model] ${PIN_TEXT["P-1.1"]}`, `  Covers: ${q("src/pay/**")}`, "",
      "## Property files", ...files.map((f) => `- P-1.1 ${q(f.path)} ${f.bound ? `sha256:${sha(f.body)}` : "unbound"}`), "",
    ].join("\n"));
    const pre = await call("preflight_impl_run", { workspace: ws, plan_path: plan, path_env: process.env.PATH });
    assert.deepEqual(pre.problems, []);
    // a bound file missing from the model directory's web folder is found there
    fs.renameSync(path.join(modelDir, "web", "formal/p/Rules.tla"), path.join(root, "ws-place-rules.tla"));
    assert.match((await call("preflight_impl_run", { workspace: ws, plan_path: plan, path_env: process.env.PATH })).problems.join("\n"), /P-1\.1: property file formal\/p\/Rules\.tla is in neither the repo's HEAD nor /);
    fs.renameSync(path.join(root, "ws-place-rules.tla"), path.join(modelDir, "web", "formal/p/Rules.tla"));
    const run = await call("create_impl_run", { workspace: ws, plan_path: plan, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } });
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
    const l1 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    const l2 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
    assert.doesNotMatch(l1.command, /--place-file/, "step 1 is the AC's first step, but in the api repo, where its check does not run");
    assert.match(l2.command, / '--place-file' '[^']*place\.json'/, "step 2 is the first delivering step in the web repo");
    const place = read(path.join(l2.out_dir, "place.json"));
    assert.deepEqual(place.files.map((x) => x.dest), ALL);
    for (const x of place.files) assert.equal(fs.realpathSync(x.src), fs.realpathSync(path.join(modelDir, "web", x.dest)), `the source of ${x.dest} is the web folder of the model directory`);
    assert.equal(fs.existsSync(path.join(l1.out_dir, "place.json")), false);
    await close(run);
    void api; void web;
  });

  // ================================================================================================================ 6. preflight

  const preflightFixture = async (name, { edit, runtime, inRepo } = {}) => {
    // one step, one AC, one pin: the claims a runtime build requires are AC-1 and P-1.1
    const f = await mkProp(name, { shape: "one", create: false, edit, ...(inRepo !== undefined ? { inRepo } : {}) });
    const args = { repo: f.repo, plan_path: f.plan, path_env: process.env.PATH, ...(runtime ? { runtime } : {}) };
    return { ...f, args, preflight: () => call("preflight_impl_run", args) };
  };
  const claim = (expected) => ({ service: "jre", argv: ["formal/p/tlc-check.sh", "P-1.1"], expected, observation: "Runs the model checker on the model" });
  const AC1 = { service: "jre", argv: ["sh", "-c", "echo ok"], expected: "ok", observation: "The AC's own runtime check" };

  await test("preflight: a property pin's runtime claim is required; with an entry expecting its holds line the plan is ready", async () => {
    const f = await preflightFixture("pf-claim", { runtime: { checks: { "AC-1": AC1 } } });
    f.args.require_runtime_coverage = true;
    const missing = await f.preflight();
    assert.equal(missing.ready, false);
    assert.deepEqual(missing.problems, ["runtime check missing for P-1.1"]);
    f.args.runtime = { checks: { "AC-1": AC1, "P-1.1": claim("P-1.1: holds") } };
    const ready = await f.preflight();
    assert.deepEqual(ready.problems, []);
    assert.equal(ready.ready, true);
    // a manual receipt procedure stands in for an automatic check
    f.args.runtime = { checks: { "AC-1": AC1 }, manual_checks: { "P-1.1": "Run the model checker in a container with a JRE and record the receipt." } };
    assert.equal((await f.preflight()).ready, true);
    // no runtime configuration: no runtime claim is asked for
    delete f.args.runtime;
    delete f.args.require_runtime_coverage;
    assert.equal((await f.preflight()).ready, true);
  });

  await test("preflight: a property pin's runtime check that expects another line is refused", async () => {
    const f = await preflightFixture("pf-expected", { runtime: { checks: { "AC-1": AC1, "P-1.1": claim("all good") } } });
    const bad = await f.preflight();
    assert.equal(bad.ready, false);
    assert.deepEqual(bad.problems, [`runtime.checks[P-1.1]: a property pin's runtime check must expect exactly "P-1.1: holds" (got "all good")`]);
    for (const expected of ["P-1.1: holds ", "P-1.1: holds.", "holds", "P-1.2: holds"]) {
      f.args.runtime = { checks: { "AC-1": AC1, "P-1.1": claim(expected) } };
      const r = await f.preflight();
      assert.equal(r.ready, false, expected);
      assert.match(r.problems.join("\n"), /must expect exactly "P-1\.1: holds"/, expected);
    }
    // an ordinary pin's runtime check is not held to a holds line
    const ordinary = await preflightFixture("pf-ordinary", { edit: (t) => t.replace(" [property: model]", "").replace(/\n  Covers:.*/, ""), runtime: { checks: { "AC-1": AC1, "P-1.1": claim("whatever it prints") } } });
    assert.equal((await ordinary.preflight()).problems.some((x) => /property pin/.test(x)), false);
  });

  await test("preflight: a bound file in neither the repo nor the model directory, or with a wrong digest, is refused; the repo's copy wins over the model directory's", async () => {
    // all there: ready (no runtime)
    const ok = await preflightFixture("pf-files");
    assert.deepEqual((await ok.preflight()).problems, []);
    // one bound file removed from the model directory
    fs.rmSync(path.join(ok.modelDir, "formal/p/Normal.cfg"));
    let r = await ok.preflight();
    assert.equal(r.ready, false);
    assert.deepEqual(r.problems.map((x) => x.replace(ok.modelDir, "<model>")), ["P-1.1: property file formal/p/Normal.cfg is in neither the repo's HEAD nor <model> (as a regular file)"]);
    // the unbound body is placed too: it must be somewhere
    putFile(path.join(ok.modelDir, "formal/p/Normal.cfg"), ok.files[2].body);
    fs.rmSync(path.join(ok.modelDir, "formal/p/Model.tla"));
    r = await ok.preflight();
    assert.match(r.problems.join("\n"), /^P-1\.1: property file formal\/p\/Model\.tla is in neither the repo's HEAD nor /);
    putFile(path.join(ok.modelDir, "formal/p/Model.tla"), ok.files[4].body);
    // a wrong digest: the edited bound file is named with both digests and the way out
    putFile(path.join(ok.modelDir, "formal/p/Rules.tla"), `${ok.files[1].body}-- edited after the digest was recorded\n`);
    r = await ok.preflight();
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], new RegExp(`^P-1\\.1: property file ${ok.modelDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/formal/p/Rules\\.tla does not match its digest in the plan \\(sha256 [0-9a-f]{12}, plan ${sha(ok.files[1].body).slice(0, 12)}\\): rerun the runner and record the digest, or restore the approved file$`));
    // create_impl_run refuses the same plan with the same line
    await assert.rejects(createRun(ok.repo, ok.plan), /build preflight failed:\n- P-1\.1: property file .*Rules\.tla does not match its digest/);
    // the repo's own copy takes the place of the model directory's: a good copy in the repo makes the edited draft irrelevant, a bad one is refused
    putFile(path.join(ok.repo, "formal/p/Rules.tla"), ok.files[1].body);
    git(ok.repo, "add", "."); git(ok.repo, "commit", "-qm", "the approved rules are in the repo");
    assert.deepEqual((await ok.preflight()).problems, []);
    putFile(path.join(ok.repo, "formal/p/Rules.tla"), "---- MODULE Rules ----\nRule == FALSE\n====\n");
    git(ok.repo, "add", "."); git(ok.repo, "commit", "-qm", "the rules were weakened in the repo");
    r = await ok.preflight();
    assert.match(r.problems.join("\n"), new RegExp(`property file ${fs.realpathSync(ok.repo).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} HEAD:formal/p/Rules\\.tla does not match its digest`));
    // with the file in neither place the message names both
    const gone = await preflightFixture("pf-gone");
    fs.rmSync(gone.modelDir, { recursive: true });
    r = await gone.preflight();
    assert.equal(r.problems.length, ALL.length);
    assert.ok(r.problems.every((x) => /^P-1\.1: property file formal\/p\/\S+ is in neither the repo's HEAD nor .* \(as a regular file\)$/.test(x)), JSON.stringify(r.problems));
  });

  await test("preflight: only a copy committed at the repo's HEAD counts; a file only in the checkout, or a symlink in the model directory, is not a source", async () => {
    const f = await preflightFixture("pf-sources");
    assert.deepEqual((await f.preflight()).problems, []);
    const gone = (r) => r.problems.filter((x) => /is in neither the repo's HEAD nor/.test(x)).map((x) => x.replace(/^P-1\.1: property file (\S+) .*/, "$1"));
    // the bound file is in the checkout, never committed: a lane starts from a commit, so it would not have it
    fs.rmSync(path.join(f.modelDir, "formal/p/Normal.cfg"));
    putFile(path.join(f.repo, "formal/p/Normal.cfg"), f.files[2].body);
    let r = await f.preflight();
    assert.equal(r.ready, false);
    assert.deepEqual(gone(r), ["formal/p/Normal.cfg"], JSON.stringify(r.problems));
    assert.match(r.problems.find((x) => /Normal\.cfg/.test(x)), new RegExp(`nor ${f.modelDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(as a regular file\\)$`));
    await assert.rejects(createRun(f.repo, f.plan), /build preflight failed:[\s\S]*P-1\.1: property file formal\/p\/Normal\.cfg is in neither the repo's HEAD nor/);
    // staged is not committed either
    git(f.repo, "add", "formal/p/Normal.cfg");
    assert.deepEqual(gone(await f.preflight()), ["formal/p/Normal.cfg"]);
    // committed: it counts
    git(f.repo, "commit", "-qm", "the approved normal configuration");
    assert.deepEqual(gone(await f.preflight()), []);
    assert.deepEqual((await f.preflight()).problems, []);
    // a symlink in the model directory is not a source, even to the approved bytes
    const target = path.join(root, "pf-link-target", "Broken.cfg");
    putFile(target, f.files[3].body);
    fs.rmSync(path.join(f.modelDir, "formal/p/Broken.cfg"));
    fs.symlinkSync(target, path.join(f.modelDir, "formal/p/Broken.cfg"));
    r = await f.preflight();
    assert.equal(r.ready, false);
    assert.deepEqual(gone(r), ["formal/p/Broken.cfg"], JSON.stringify(r.problems));
    // a dangling link, and a link in the place of the unbound body, the same
    fs.rmSync(path.join(f.modelDir, "formal/p/Model.tla"));
    fs.symlinkSync(path.join(root, "pf-link-target", "nowhere"), path.join(f.modelDir, "formal/p/Model.tla"));
    assert.deepEqual(gone(await f.preflight()).sort(), ["formal/p/Broken.cfg", "formal/p/Model.tla"]);
    // the digest of what is committed decides, not what the checkout holds now
    putFile(path.join(f.repo, "formal/p/Normal.cfg"), "SPECIFICATION Spec\n-- edited in the checkout, not committed\n");
    assert.equal(gone(await f.preflight()).includes("formal/p/Normal.cfg"), false);
    assert.equal((await f.preflight()).problems.some((x) => /Normal\.cfg does not match its digest/.test(x)), false, "the committed copy is the approved one");
  });

  await test("preflight: a bound file committed at HEAD as a symlink entry is refused even when the link text matches the digest; a 100755 runner is accepted", async () => {
    // the runner and the other files are regular blobs at HEAD (the runner 100755): ready
    const ok = await preflightFixture("pf-modes", { inRepo: true });
    assert.deepEqual((await ok.preflight()).problems, []);
    const modes = git(ok.repo, "ls-tree", "HEAD", "formal/p/").split("\n").map((l) => l.split(/\s/)[0]);
    assert.ok(modes.includes("100755") && modes.includes("100644"), modes.join());
    assert.equal(git(ok.repo, "ls-tree", "HEAD", RUN).split(/\s/)[0], "100755");
    // a bound file that is a symlink at HEAD: git stores the link text as the blob, so a plan digest of that text would match
    const linkText = "../elsewhere/Broken.cfg";
    const g = await preflightFixture("pf-symlink-head", {
      inRepo: ["formal/p/Rules.tla", "formal/p/Normal.cfg", "formal/p/Model.tla", RUN],
      edit: (t) => t.replace(new RegExp(`(\`formal/p/Broken\\.cfg\` sha256:)[0-9a-f]{64}`), `$1${sha(linkText)}`),
    });
    fs.rmSync(path.join(g.modelDir, "formal/p/Broken.cfg"));
    fs.symlinkSync(linkText, path.join(g.repo, "formal/p/Broken.cfg"));
    git(g.repo, "add", "."); git(g.repo, "commit", "-qm", "Broken.cfg is a symlink");
    assert.equal(git(g.repo, "ls-tree", "HEAD", "formal/p/Broken.cfg").split(/\s/)[0], "120000");
    assert.equal(git(g.repo, "show", "HEAD:formal/p/Broken.cfg"), linkText, "the blob is the link text, which is what the plan's digest covers");
    const r = await g.preflight();
    assert.equal(r.ready, false);
    assert.deepEqual(r.problems.map((x) => x.replace(g.modelDir, "<model>")), ["P-1.1: property file formal/p/Broken.cfg is committed at HEAD as mode 120000 (a symlink or not a regular file): placement never replaces what the lane already has, so commit the approved file or remove the entry"]);
    await assert.rejects(createRun(g.repo, g.plan), /build preflight failed:\n- P-1\.1: property file formal\/p\/Broken\.cfg is committed at HEAD as mode 120000/);
  });

  await test("preflight: a bound file that is a symlink entry at HEAD is refused though the model directory holds the approved file: a lane starts from HEAD, where the link is and placement never overwrites", async () => {
    const g = await preflightFixture("pf-symlink-shadow", { inRepo: ["formal/p/Rules.tla", "formal/p/Normal.cfg", "formal/p/Model.tla", RUN] });
    // the plan digests the approved bytes; the model directory has them (a regular file); HEAD has a link in their place
    fs.symlinkSync("../elsewhere/Broken.cfg", path.join(g.repo, "formal/p/Broken.cfg"));
    git(g.repo, "add", "."); git(g.repo, "commit", "-qm", "Broken.cfg is a symlink");
    assert.equal(text(path.join(g.modelDir, "formal/p/Broken.cfg")), g.files[3].body);
    const r = await g.preflight();
    assert.equal(r.ready, false, "ready: the lane's worktree would start with the link, not the approved file");
    assert.ok(r.problems.some((x) => /formal\/p\/Broken\.cfg/.test(x)), JSON.stringify(r.problems));
  });

  // ================================================================================================================ 7. prompts

  await test("executor prompt: the delivering task's gets the property section, a task that has nothing to do with the AC's gets none", async () => {
    const f = await mkProp("prompt-exec", { shape: "split" });
    await call("route_wave", { run_id: f.run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
    const p1 = text((await call("assign_lane_iteration", { run_id: f.run.run_id, task_id: "T-1" })).prompt_file);
    const p2 = text((await call("assign_lane_iteration", { run_id: f.run.run_id, task_id: "T-2" })).prompt_file);
    const at = p1.indexOf("\n## Property pins (a model checker decides these rules within the bounds the plan approved)\n");
    assert.ok(at > 0, p1);
    const section = p1.slice(at, p1.indexOf("\n## Tests", at));
    assert.match(section, new RegExp(`^\\n## Property pins .*\\n- P-1\\.1: ${PIN_TEXT["P-1.1"].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n`));
    assert.match(section, /\n  - Bound files \(they define success; compared with their digests in the plan before the check runs, and a changed or missing one fails it without running\): `formal\/p\/tlc-check\.sh`, `formal\/p\/Rules\.tla`, `formal\/p\/Normal\.cfg`, `formal\/p\/Broken\.cfg`\n/);
    assert.match(section, /\n  - Model body \(keep it true to the code you write: its actions must do what the code does\): `formal\/p\/Model\.tla`\n/);
    assert.match(section, /\n  - Covers: `src\/pay\/\*\*`, `src\/adapter\.txt`\n/);
    assert.match(section, /\nThe bound files are not yours to change\. If this step cannot be done with them as approved \(the rule would have to be weakened, the bounds or the broken configuration changed\), say so in your final message and stop: do not edit them\.\n$/);
    assert.equal(p2.includes("Property pins"), false, "step 2 holds none of AC-1's obligations here");
    // a plan with no property pin has no such section
    const plain = path.join(root, "prompt-plain"); fs.mkdirSync(plain);
    const repo = makeRepo(plain);
    const planFile = path.join(plain, "plain.plan.md");
    write(planFile, `# plain\n> Status: APPROVED by user\n\n## Steps\n\n${STEP(1, "a.txt")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] ${q("test -f README.md")} |\n\n## Verification\n\n- ${q("test -f README.md")}\n`);
    const run = await createRun(repo, planFile);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }] });
    assert.equal(text((await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" })).prompt_file).includes("Property pin"), false);
    await close(run);
    await close(f.run);
  });

  await test("attester prompt: it shows the pin's outcome line on this head and asks whether the model's steps match the lane's code", async () => {
    const f = await mkProp("prompt-attest");
    const it = await iterate(f.run, EXEC_A, { route: true });
    assert.equal(it.rec.lane_status, "attesting");
    const at = await call("assign_lane_attest", { run_id: f.run.run_id, lane_id: it.lane.lane_id });
    const prompt = text(at.prompt_file);
    const section = prompt.slice(prompt.indexOf("## Property pins of AC-1"));
    assert.match(section, /^## Property pins of AC-1 \(a model checker decides the rule; judge whether the model matches this code\)\n/);
    assert.match(section, new RegExp(`\\n- P-1\\.1: ${PIN_TEXT["P-1.1"].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n  - outcome on this head: \`P-1\\.1: holds\`\\n`));
    assert.match(section, /\n  - model files: `formal\/p\/tlc-check\.sh`, `formal\/p\/Rules\.tla`, `formal\/p\/Normal\.cfg`, `formal\/p\/Broken\.cfg`, `formal\/p\/Model\.tla` \(body, unbound\); covers `src\/pay\/\*\*`, `src\/adapter\.txt`\n/);
    assert.match(section, /Read the model body's actions next to the code in the diff\. Does each step of the model do what the lane's code does \(the same calls, keys, retries and orderings\), and does the code do what the model's guard assumes\? A model that no longer describes the code, or a pin this lane ran that does not hold, means the task is not FIXED; a check this lane does not run is judged at the merge, not here\./);
    // the check line above it keeps its usual form
    assert.match(prompt, /\n- AC-1: `formal\/p\/tlc-check\.sh P-1\.1` -> exit 0\n/);
    // the outcomes the harness recorded for another head: not holding, bound files differing, and no property part at all
    const resultFile = path.join(it.lane.out_dir, "result.json");
    const result = read(resultFile);
    const variants = [
      [{ outcomes: { "P-1.1": "VIOLATED" }, binding: { ok: true, problems: [] } }, /outcome on this head: `P-1\.1: VIOLATED`\n/],
      [{ outcomes: { "P-1.1": "NOT CHECKED" }, binding: { ok: false, problems: ["bound property file formal/p/Rules.tla is missing"] } }, /outcome on this head: `P-1\.1: NOT CHECKED` \(bound files differ: bound property file formal\/p\/Rules\.tla is missing\)\n/],
      [undefined, /outcome on this head: not run by this lane \(a merge check: it runs once every step that delivers it has landed\)\n/],
    ];
    for (const [property, re] of variants) {
      write(resultFile, { ...result, checks: result.checks.map(({ property: _drop, ...c }) => (property ? { ...c, property } : c)) });
      const again = await call("assign_lane_attest", { run_id: f.run.run_id, lane_id: it.lane.lane_id });
      assert.match(text(again.prompt_file), re);
    }
    await close(f.run);
  });

  await test("attester prompt: the delivering step of a merge check has no outcome of its own; the prompt says the check is judged at the merge", async () => {
    const f = await mkProp("prompt-attest-merge", { shape: "split" });
    const it = await iterate(f.run, EXEC_A, { route: true });
    assert.equal(it.rec.lane_status, "attesting");
    assert.equal(it.result.checks.length, 0, "AC-1's check is a merge check: this lane runs none");
    assert.equal(it.result.placed.length, ALL.length, "it still starts with the model files");
    const prompt = text((await call("assign_lane_attest", { run_id: f.run.run_id, lane_id: it.lane.lane_id })).prompt_file);
    const section = prompt.slice(prompt.indexOf("## Property pins of AC-1"));
    assert.match(section, /\n  - outcome on this head: not run by this lane \(a merge check: it runs once every step that delivers it has landed\)\n/);
    assert.doesNotMatch(section, /outcome on this head: `P-1\.1/);
    assert.match(section, /a check this lane does not run is judged at the merge, not here\.\n/);
    assert.match(prompt, /\n## Acceptance\nNo automated check exists; judge the diff against the plan step\.\n/, "the attester is told the lane holds no check");
    await close(f.run);
  });

  await test("review lenses: the plan reviewer checks grounding and gets no property-pin checklist (step 4); the blind discover lane gets neither", async () => {
    const lane = { lane: "codex", role: "verify", effort: "low", model: "gpt-6.2-sol" };
    const discover = { lane: "claude-blind", role: "discover", effort: "high", model: "claude-opus-5-6" };
    const repo = makeRepo(path.join(root, "lens"));
    const run = tools.create_run.run({ name: "lens", base_dir: repo, lanes: [lane, discover], require_skeleton: true });
    const verify = run.lanes.codex.prompt_skeleton;
    assert.match(verify, /4\. Grounding: read the spec's `## Project state`\./);
    assert.match(verify, /5\. Service status: read the plan's `## Service status`\./);
    assert.match(verify, /a service with no row, a row with no operator answer/, "a missing row or answer is a finding");
    assert.match(verify, /The operator's recorded answer settles the status/, "the reviewer does not overrule the operator");
    assert.equal(run.lanes["claude-blind"].prompt_skeleton.includes("5. Service status:"), false, "the blind discover lane is not given the service status item");
    for (const s of ["Property pins (a pin marked", "the bounds (Normal.cfg)", "the broken configuration (Broken.cfg)", "A property pin needs no example test of its own"])
      assert.equal(verify.includes(s), false, s);
    assert.equal(run.lanes["claude-blind"].prompt_skeleton.includes("Property pins (a pin marked"), false, "the blind discover lane is not given the property checklist");
    assert.equal(run.lanes["claude-blind"].prompt_skeleton.includes("4. Grounding:"), false, "the blind discover lane is not given the grounding item");
    tools.close_run.run({ run_id: run.run_id, reason: "fixture complete", force: true });
  });
} finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
