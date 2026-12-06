// The finding-to-test handoff. An attester that returns PARTIAL or NOT-FIXED attaches a failing test per defect it can
// demonstrate (REPRO blocks in its output); record_lane_attest stores them on the TASK; the next iteration (lane-iter) verifies each
// on the reviewed commit before the executor runs and keeps it as a check that must pass; a repro that passed on a lane that
// merges is a merge check of that wave and a regression check of the later ones. Parsing and validation are pure and tested
// directly; the rest drives the real tools with the real lane-iter and wave-merge runners (a fake executor command, hand-written
// attester output). TypeSafe is unconfigured for the whole process: no model call is made.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const rt = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-repro-"));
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
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const only = process.argv[2] ? new RegExp(process.argv[2]) : null;
let passed = 0, failed = 0;
const test = async (name, fn) => {
  if (only && !only.test(name)) return;
  try { await fn(); passed++; console.log(`PASS: ${name}`); } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${String(e.stack ?? e).split("\n").slice(0, 7).join("\n  ")}`); }
};
const call = async (name, args) => tools[name].run(args);
const refused = async (name, args) => { try { await tools[name].run(args); } catch (e) { return String(e.message); } throw new Error(`${name} was not refused`); };
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// ---------------------------------------------------------------------------------------------------------------- fixtures

const BUGGY = "export const add = (a, b) => Math.abs(a) + Math.abs(b);\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const EXISTING_TEST = 'import test from "node:test";\ntest("existing", () => {});\n';
const REPRO_FILE = "tests/add-negative.test.mjs";
const REPRO_CMD = `node --test ${REPRO_FILE}`;
const reproTest = (name = "add keeps the sign of a negative operand", expr = "add(-1, 1), 0") =>
  `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\ntest("${name}", () => {\n  assert.equal(${expr});\n});\n`;
const BEHAVIOUR = "add drops the sign of a negative operand";
const block = (id, { behaviour = BEHAVIOUR, file = REPRO_FILE, cmd, code = reproTest(), lang = "js" } = {}) =>
  `REPRO ${id}: ${behaviour}\nFILE: ${file}\nCMD: ${cmd ?? `node --test ${file}`}\n\`\`\`${lang}\n${code}\`\`\`\n`;
const verdict = (stance, text = "checked the diff and ran it") => `ATTEST T-1: ${stance} — ${text}\n`;
// executors: a change that satisfies the plan's own check, the fix of the defect, and an iteration that does nothing useful
const EXEC_CHANGE = "echo '// refactored' >> src/add.mjs";
const EXEC_FIX = `printf '${FIXED}' > src/add.mjs`;
const EXEC_NOOP = "echo noted >> notes.txt";

const makeRepo = (name, files = {}, prep = null) => {
  const repo = path.join(root, name); fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main"); git(repo, "config", "user.email", "fixture@localhost"); git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, "src/add.mjs"), BUGGY);
  write(path.join(repo, "tests/existing.test.mjs"), EXISTING_TEST);
  for (const [f, text] of Object.entries(files)) write(path.join(repo, f), text);
  prep?.(repo);
  git(repo, "add", "."); git(repo, "commit", "-qm", "base");
  return repo;
};
const STEP = (n, title, file, extra = "") => `${n}. **${title}.** Files: \`${file}\`.\n   Depends on: none${extra}`;
const planText = ({ steps = [STEP(1, "Refactor add", "src/add.mjs")], acs = ["| AC-1 | 1 | [static_assertion] [existing] `test -f src/add.mjs` |"], extra = "" } = {}) =>
  `# repro plan\n> Status: APPROVED by user on 2026-11-20\n\n## Steps\n\n${steps.join("\n")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${acs.join("\n")}\n\n## Verification\n\n- \`test -f README.md\`\n${extra}`;
const TWO_STEPS = {
  // (different declared files, so route_wave puts both in one wave; the fake executors still edit the same line)
  steps: [STEP(1, "Refactor add", "src/add.mjs"), STEP(2, "Refactor add again", "src/other.mjs")],
  acs: ["| AC-1 | 1 | [static_assertion] [existing] `test -f src/add.mjs` |", "| AC-2 | 2 | [static_assertion] [existing] `test -f README.md` |"],
};
// a run over a one-step (or the given) plan; returns {run, repo}
const mk = async (name, { plan = {}, files = {}, create = {}, prep = null } = {}) => {
  const repo = makeRepo(name, files, prep);
  const planFile = path.join(root, `${name}.plan.md`); write(planFile, planText(plan));
  const run = await call("create_impl_run", { plan_path: planFile, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, repro_citations: false, ...create });
  return { run, repo };
};
const stateOf = (run) => read(run.state_file);
const repo1 = (run, task = "T-1") => stateOf(run).tasks.find((t) => t.id === task).repros ?? [];
const runLane = (lane, executor, { checkTimeout } = {}) => {
  const cmd = checkTimeout ? lane.command.replace(" > '", ` --check-timeout-sec ${checkTimeout} > '`) : lane.command;
  const ran = spawnSync("/bin/sh", ["-c", cmd], { encoding: "utf8", timeout: 120000, env: { ...process.env, SPEC_RALPH_EXECUTOR_CMD: executor } });
  assert.equal(ran.status, 0, ran.stderr);
};
// route (if asked), assign, run the fake executor under the real lane-iter, record
const iterate = async (run, executor, { task = "T-1", route = false, checkTimeout } = {}) => {
  if (route) await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  runLane(lane, executor, { checkTimeout });
  const rec = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  return { lane, rec, result: read(path.join(lane.out_dir, "result.json")), effective: () => fs.readFileSync(path.join(lane.out_dir, "prompt.effective.md"), "utf8") };
};
const attest = async (run, laneId, text) => {
  const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
  write(at.output_file, text);
  return { at, prompt: fs.readFileSync(at.prompt_file, "utf8"), rec: await call("record_lane_attest", { run_id: run.run_id, lane_id: laneId }) };
};
const gateOpen = (run) => { const st = stateOf(run); const w = st.waves[st.waves.length - 1]; w.gate = { cycle: w.n, status: "OPEN", no_review: "test fixture" }; write(run.state_file, st); };
const merge = async (run) => {
  const a = await call("assign_wave_merge", { run_id: run.run_id });
  const ran = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 120000 });
  assert.equal(ran.status, 0, ran.stderr);
  return { a, manifest: read(a.manifest_file), rec: await call("record_wave_merge", { run_id: run.run_id }) };
};
// the usual start: iteration 1 passes the plan check, the attester says PARTIAL and attaches `blocks`
const partial = async (name, blocks, opts = {}) => {
  const { run, repo } = await mk(name, opts);
  const it1 = await iterate(run, EXEC_CHANGE, { route: true });
  assert.equal(it1.rec.lane_status, "attesting");
  const at = await attest(run, it1.lane.lane_id, `${blocks}${verdict(opts.stance ?? "PARTIAL")}`);
  return { run, repo, it1, at, laneId: it1.lane.lane_id };
};

// The same start with every iteration written by hand: a test that only reads what the attester's answer did to the task needs the lane to
// reach `attesting` at a commit that exists, and a real lane-iter run (worktree, executor, checks, commit) costs seconds. Nothing is
// verified on the lane, so these are not for tests of verification, merging or the executor's prompt.
const handIterate = async (run, repo, { task = "T-1", route = false } = {}) => {
  if (route) await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: task }] });
  const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
  const head = git(repo, "rev-parse", "HEAD");
  write(path.join(lane.out_dir, "result.json"), { iter: lane.iteration, executor_exit: 0, committed: true, setup: [], checks: [], all_passed: true, base_sha: head, head_sha: head, changed_files: [], check_inputs_modified: [], test_files_changed: { modified: [], deleted: [], added: [] } });
  const rec = await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
  assert.equal(rec.lane_status, "attesting");
  return { lane, rec };
};
const partialQuick = async (name, blocks, opts = {}) => {
  const { run, repo } = await mk(name, opts);
  const it1 = await handIterate(run, repo, { route: true });
  const at = await attest(run, it1.lane.lane_id, `${blocks}${verdict(opts.stance ?? "PARTIAL")}`);
  return { run, repo, it1, at, laneId: it1.lane.lane_id };
};

try {
  // ------------------------------------------------------------------------------------------------ parsing (pure)

  await test("parseRepros: the canonical block, a language tag, a longer fence, a tilde fence, two blocks in a row", () => {
    const one = impl.parseRepros(`${block("R-1")}\nATTEST T-1: PARTIAL — x\n`);
    assert.equal(one.blocks.length, 1);
    assert.deepEqual({ ...one.blocks[0] }, { attester_id: "R-1", behaviour: BEHAVIOUR, file: REPRO_FILE, cmd: REPRO_CMD, cites: null, content: reproTest(), problem: null });
    const inner = "const md = `\n```\nnested\n```\n`;\n";
    const long = impl.parseRepros(`REPRO R-4: long fence\nFILE: tests/l.test.mjs\nCMD: node --test tests/l.test.mjs\n\`\`\`\`ts\n${inner}\`\`\`\`\nATTEST T-1: PARTIAL — x`);
    assert.equal(long.blocks[0].content, inner, "a ```` fence closes only on ````, so a ``` inside the file stays in it");
    const tilde = impl.parseRepros("REPRO R-5: t\nFILE: tests/t.test.mjs\nCMD: node --test tests/t.test.mjs\n~~~\nbody\n~~~\n");
    assert.equal(tilde.blocks[0].content, "body\n");
    const two = impl.parseRepros(`${block("R-1")}${block("R-2", { file: "tests/b.test.mjs", behaviour: "second" })}ATTEST T-1: NOT-FIXED — x\n`);
    assert.deepEqual(two.blocks.map((b) => [b.attester_id, b.file, b.problem]), [["R-1", REPRO_FILE, null], ["R-2", "tests/b.test.mjs", null]]);
  });

  await test("parseRepros: list markers, backticks, bold keys, indentation, CRLF", () => {
    const body = reproTest();
    const listy = `- REPRO R-2: \`add drops sign\`\n- \`FILE: tests/a.test.mjs\`\n- CMD: \`node --test tests/a.test.mjs\`\n\n  \`\`\`js\n${body.split("\n").map((l) => (l ? `  ${l}` : l)).join("\n")}  \`\`\`\n`;
    const a = impl.parseRepros(listy).blocks[0];
    assert.deepEqual([a.attester_id, a.behaviour, a.file, a.cmd, a.problem], ["R-2", "add drops sign", "tests/a.test.mjs", "node --test tests/a.test.mjs", null]);
    assert.equal(a.content, body, "an indented fence is dedented");
    const bold = impl.parseRepros(`**REPRO R-3:** bold one\n**FILE:** tests/b.test.mjs\n**CMD:** node --test tests/b.test.mjs\n\`\`\`\n${body}\`\`\`\n`).blocks[0];
    assert.deepEqual([bold.attester_id, bold.behaviour, bold.file, bold.cmd, bold.problem], ["R-3", "bold one", "tests/b.test.mjs", "node --test tests/b.test.mjs", null]);
    const crlf = impl.parseRepros(block("R-1").replace(/\n/g, "\r\n")).blocks[0];
    assert.deepEqual([crlf.file, crlf.cmd, crlf.content, crlf.problem], [REPRO_FILE, REPRO_CMD, body, null]);
    const lower = impl.parseRepros(`repro r-7: lower\nfile: tests/c.test.mjs\ncmd: node --test tests/c.test.mjs\n\`\`\`\nx\n\`\`\`\n`).blocks[0];
    assert.equal(lower.attester_id, "R-7");
    assert.equal(lower.problem, null);
  });

  await test("parseRepros: `REPRO: none` is a note; malformed blocks carry a problem; no block, nothing", () => {
    assert.deepEqual(impl.parseRepros("REPRO: none — I could not run a browser here\nATTEST T-1: PARTIAL — x").notes, ["the attester wrote no reproduction: I could not run a browser here"]);
    assert.deepEqual(impl.parseRepros("`REPRO: none - needs a database`").notes, ["the attester wrote no reproduction: needs a database"]);
    const prob = (text) => impl.parseRepros(text).blocks[0].problem;
    assert.equal(prob("REPRO R-1: x\nCMD: node --test a.test.mjs\n```\nx\n```\n"), "no FILE line");
    assert.equal(prob("REPRO R-1: x\nFILE: tests/a.test.mjs\n```\nx\n```\n"), "no CMD line");
    assert.equal(prob("REPRO R-1: x\nFILE: tests/a.test.mjs\nCMD: node --test tests/a.test.mjs\nthe test is above\n"), "no code block");
    assert.equal(prob("REPRO R-1: x\nFILE: tests/a.test.mjs\nCMD: node --test tests/a.test.mjs\n```js\nnever closed\n"), "the code block is not closed");
    // a block that stops at the verdict does not swallow it
    const stop = impl.parseRepros("REPRO R-1: x\nFILE: tests/a.test.mjs\nCMD: node --test tests/a.test.mjs\nATTEST T-1: PARTIAL — x\n```\nlater fence\n```\n");
    assert.equal(stop.blocks[0].problem, "no code block");
    const none = impl.parseRepros("ATTEST T-1: PARTIAL — a read-only check showed it\n");
    assert.deepEqual(none, { blocks: [], notes: [] });
  });

  await test("normaliseReproPath and reproCmdProblem refuse what must not be written or run", () => {
    const bad = (p) => impl.normaliseReproPath(p).problem;
    assert.match(bad("/etc/x.test.js"), /relative to the repo root/);
    assert.match(bad("~/x.test.js"), /relative to the repo root/);
    assert.match(bad("C:/x.test.js"), /relative to the repo root/);
    assert.match(bad("tests/../../x.test.js"), /no `\.\.`/);
    assert.match(bad("../x.test.js"), /no `\.\.`/);
    assert.match(bad("tests\\x.test.js"), /\/ separators/);
    assert.match(bad("tests//x.test.js"), /plain path/);
    assert.match(bad("tests/./x.test.js"), /plain path/);
    assert.match(bad(".git/hooks/x.test.js"), /\.git/);
    assert.match(bad(""), /empty/);
    assert.match(bad("tests/x\u0000.test.js"), /control character/);
    assert.deepEqual(impl.normaliseReproPath("./tests/x.test.js"), { file: "tests/x.test.js" });
    assert.equal(impl.reproCmdProblem("node --test tests/x.test.js", "tests/x.test.js"), null);
    assert.equal(impl.reproCmdProblem("pytest -x test_negative", "tests/test_negative.py"), null, "its stem");
    assert.equal(impl.reproCmdProblem("go test ./internal/x -run TestNegative", "internal/x/y_test.go"), null, "its directory");
    assert.match(impl.reproCmdProblem("npm test", "tests/x.test.js"), /does not name FILE/);
    assert.match(impl.reproCmdProblem("node --test tests/x.test.js\nrm -rf .", "tests/x.test.js"), /one line/);
    assert.match(impl.reproCmdProblem("", "tests/x.test.js"), /empty/);
  });

  await test("reproVerdict tells a failing test from a command that could not run", async () => {
    const wt = path.join(root, "verdict-wt"); write(path.join(wt, "tests/x.test.sh"), "x\n");
    const log = path.join(root, "verdict.log");
    const v = (run, text, cmd = "sh tests/x.test.sh") => { fs.writeFileSync(log, text); return laneIter.reproVerdict(run, log, wt, cmd, []); };
    assert.equal(v({ exit: 1 }, "FAILED tests/x - 1 failed, 0 passed\n").ok, true, "a pytest-style all-failing run: its summary has no 'passed' count, and it is a failing test");
    assert.equal(v({ exit: 1 }, "AssertionError: expected 0 got 2\n").ok, true);
    assert.match(v({ exit: 0 }, "1 passed\n").reason, /passes on this commit/);
    assert.match(v({ exit: 1, timed_out: true }, "partial\n").reason, /timed out/);
    assert.match(v({ exit: 127 }, "sh: nope: command not found\n").reason, /could not run \(exit 127\)/);
    assert.match(v({ exit: 126 }, "sh: tests/x: Permission denied\n").reason, /could not run \(exit 126\)/);
    assert.match(v({ exit: 139 }, "Segmentation fault\n").reason, /killed by a signal/);
    assert.match(v({ exit: 5 }, "============ no tests ran in 0.01s ============\n").reason, /ran no test: no tests ran/);
    assert.match(v({ exit: 1 }, "ERROR: file or directory not found: tests/x.py\n").reason, /ran no test/);
    assert.match(v({ exit: 1 }, "Error: connect ECONNREFUSED 127.0.0.1:5432\n").reason, /infrastructure failure/);
    assert.match(v({ exit: 1 }, "").reason, /without printing any failure/);
    assert.match(v({ exit: 1 }, "boom: assertion failed\n", "sh tests/x.test.sh tests/ghost.test.sh").reason, /names test file\(s\) that do not exist, so the runner may have skipped them: tests\/ghost\.test\.sh/);
  });

  // ------------------------------------------------------------------------------------------------ the attester's side

  await test("the attester's prompt asks for REPRO blocks in the exact format, before the FLAG and ATTEST lines", async () => {
    const { run } = await mk("prompt");
    const it = await iterate(run, EXEC_CHANGE, { route: true });
    const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: it.lane.lane_id });
    const prompt = fs.readFileSync(at.prompt_file, "utf8");
    for (const want of [
      "## Reproductions (only with a PARTIAL or NOT-FIXED verdict)",
      "REPRO R-1: <one line: the behaviour that is wrong>",
      "FILE: <new test file path, relative to the repo root>",
      "CMD: <full command that runs only this file, from the repo root: copy the runner invocation from the step's own check commands and put this file in place of theirs>",
      "followed by ONE fenced code block holding the complete test file.",
      "- A new file: never a path that already exists at this commit.",
      "- Use the repo's existing test framework and its test directory and file-name conventions, so its runner finds the file.",
      "- Assert observable behaviour (a return value, a stored result, an output), not how the code is written.",
      "- It must FAIL on this commit because of the defect and for no other reason",
      "- If you already ran a reproduction while reviewing, reuse it as the file.",
      "`REPRO: none — <reason>`",
      "Reproductions are optional: a verdict without them is recorded as it is.",
      "Finish with any REPRO blocks, any PRIOR lines asked for above, then exactly one ATTEST line, nothing after it:",
    ]) assert.ok(prompt.includes(want), `missing: ${want}`);
    assert.ok(prompt.indexOf("## Reproductions") < prompt.indexOf("Finish with any REPRO blocks"), "the section comes before the finishing instruction");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("repro_handoff false: no prompt section, REPRO blocks ignored, no repros file for lane-iter; non-boolean refused", async () => {
    const { run, repo } = await mk("off", { create: { repro_handoff: false } });
    assert.equal(run.repro_handoff, false);
    const it1 = await iterate(run, EXEC_CHANGE, { route: true });
    const at = await attest(run, it1.lane.lane_id, `${block("R-1")}${verdict("PARTIAL")}`);
    assert.ok(!at.prompt.includes("Reproductions"), "no section");
    assert.ok(at.prompt.includes("Finish with exactly one line, nothing after it:"), "the finishing instruction is the old one");
    assert.equal(at.rec.stance, "PARTIAL");
    assert.equal(at.rec.repros, undefined, "no repros field in the answer");
    assert.equal(stateOf(run).tasks[0].repros, undefined, "nothing stored");
    assert.equal(stateOf(run).repro_handoff, false);
    const it2 = await iterate(run, EXEC_FIX);
    assert.ok(!fs.existsSync(path.join(it2.lane.out_dir, "repros.json")), "lane-iter gets no repros file");
    assert.equal(it2.lane.repros, undefined);
    assert.ok(!fs.existsSync(path.join(repo, ".spec-ralph", "worktrees", "L-1", REPRO_FILE)));
    assert.match(await refused("create_impl_run", { plan_path: path.join(root, "off.plan.md"), repo, path_env: process.env.PATH, repro_handoff: "yes" }), /repro_handoff must be a boolean/);
    assert.equal((await call("create_impl_run", { plan_path: path.join(root, "off.plan.md"), repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } })).repro_handoff, false, "a resumed run keeps its setting");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  // ------------------------------------------------------------------------------------------------ record_lane_attest

  await test("PARTIAL with a block: stored on the task with the full shape, the content in a file, never inline in tracker.json", async () => {
    const { run, at, it1 } = await partialQuick("store", block("R-1"));
    assert.equal(at.rec.stance, "PARTIAL");
    assert.deepEqual(at.rec.repros.stored, [{ id: "R-1", behaviour: BEHAVIOUR, file: REPRO_FILE }]);
    assert.deepEqual(at.rec.repros.notes, []);
    assert.match(at.rec.repros.then, /the next iteration of this task verifies each on its starting commit before the executor runs/);
    const [r] = repo1(run);
    assert.deepEqual(Object.keys(r).sort(), ["behaviour", "by", "cmd", "content_file", "content_sha256", "file", "from_iter", "from_lane", "id", "proposed_at", "reviewed_sha", "status"].sort());
    assert.deepEqual([r.id, r.from_lane, r.from_iter, r.by, r.behaviour, r.file, r.cmd, r.status], ["R-1", it1.lane.lane_id, 1, "codex", BEHAVIOUR, REPRO_FILE, REPRO_CMD, "proposed"]);
    assert.equal(r.reviewed_sha, it1.rec.head_sha, "the commit the attester reviewed");
    assert.equal(fs.readFileSync(r.content_file, "utf8"), reproTest());
    assert.equal(r.content_sha256, (await import("node:crypto")).createHash("sha256").update(reproTest()).digest("hex"));
    assert.ok(path.resolve(r.content_file).startsWith(path.resolve(path.dirname(run.state_file))), "under the run's own directory");
    assert.ok(!fs.readFileSync(run.state_file, "utf8").includes("assert.equal(add(-1, 1), 0)"), "the test's text is not in tracker.json");
    const st = stateOf(run);
    assert.deepEqual(st.lanes[0].history.at(-1).repros, { stored: ["R-1"], notes: [] }, "the attest history entry says what was stored");
    assert.ok(st.events.some((e) => /repro T-1\/R-1 stored from L-1 \(codex\)/.test(e.what)), "an event");
    const board = await call("impl_status", { run_id: run.run_id });
    assert.deepEqual(board.tasks[0].repros, { proposed: 1, verified: 0, rejected: 0, passing: 0 });
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a block that cannot be kept becomes a note; the verdict is recorded all the same", async () => {
    const bad = [
      block("R-1", { file: "src/not-a-test.mjs", cmd: "node src/not-a-test.mjs" }),
      block("R-2", { file: "tests/existing.test.mjs", cmd: "node --test tests/existing.test.mjs" }),
      block("R-3", { file: "../escape.test.mjs", cmd: "node --test ../escape.test.mjs" }),
      block("R-4", { file: "/etc/passwd.test.mjs", cmd: "node --test /etc/passwd.test.mjs" }),
      block("R-5", { file: "golden/g.test.mjs", cmd: "node --test golden/g.test.mjs" }),
      block("R-6", { file: "tests/big.test.mjs", cmd: "node --test tests/big.test.mjs", code: `// ${"x".repeat(101 * 1024)}\n` }),
      block("R-7", { file: "tests/nocmd.test.mjs", cmd: "npm test" }),
      "REPRO R-8: no fence\nFILE: tests/nofence.test.mjs\nCMD: node --test tests/nofence.test.mjs\n",
      block("R-9"),
    ].join("\n");
    const { at, run } = await partialQuick("notes", bad, { plan: {}, files: { "golden/keep.txt": "g\n" }, create: {} });
    // the protected glob comes from the plan: re-run with it below; here golden/ is not protected yet
    assert.equal(at.rec.stance, "PARTIAL", "the verdict is recorded");
    const notes = at.rec.repros.notes;
    const has = (re) => assert.ok(notes.some((n) => re.test(n)), `${re}\n${notes.join("\n")}`);
    has(/^R-1 not kept: src\/not-a-test\.mjs does not match this run's test paths/);
    has(/^R-2 not kept: tests\/existing\.test\.mjs already exists at the reviewed commit [0-9a-f]{10}: a reproduction must be a new file/);
    has(/^R-3 not kept: FILE must stay inside the repo/);
    has(/^R-4 not kept: FILE must be relative to the repo root/);
    has(/^R-6 not kept: its file is over 100 KB/);
    has(/^R-7 not kept: CMD does not name FILE \(tests\/nocmd\.test\.mjs\)/);
    has(/^R-8 not kept: no code block/);
    assert.deepEqual(at.rec.repros.stored.map((r) => r.id).sort(), ["R-5", "R-9"], "the good one, and golden/ which only a protected path would refuse");
    assert.deepEqual(repo1(run).map((r) => r.id), ["R-5", "R-9"]);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a protected path of the plan is refused; the plan's Test paths extend what counts as a test file", async () => {
    const plan = { extra: "\n## Protected paths\n\n- `golden/**`\n\n## Test paths\n\n- `e2e/**`\n" };
    const text = [
      block("R-1", { file: "golden/g.test.mjs", cmd: "node --test golden/g.test.mjs" }),
      block("R-2", { file: "e2e/flow.sh", cmd: "sh e2e/flow.sh", code: 'echo "assertion failed: add(-1, 1)"; exit 1\n', lang: "sh" }),
    ].join("\n");
    const { at, run } = await partialQuick("protected", text, { plan });
    assert.deepEqual(at.rec.repros.stored.map((r) => r.id), ["R-2"]);
    assert.deepEqual(at.rec.repros.notes, ["R-1 not kept: golden/g.test.mjs is under a protected path of this run"]);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("at most 5 per attestation: the first five stay, the rest are noted; a duplicate FILE is dropped", async () => {
    const blocks = Array.from({ length: 7 }, (_, i) => block(`R-${i + 1}`, { file: `tests/many-${i + 1}.test.mjs`, behaviour: `defect ${i + 1}` })).join("\n")
      + block("R-8", { file: "tests/many-1.test.mjs", behaviour: "same file again" });
    const { at, run } = await partialQuick("cap", blocks);
    assert.deepEqual(at.rec.repros.stored.map((r) => r.id), ["R-1", "R-2", "R-3", "R-4", "R-5"]);
    assert.ok(at.rec.repros.notes.includes("R-8 not kept: tests/many-1.test.mjs is already a reproduction of T-1"));
    assert.ok(at.rec.repros.notes.includes("2 more reproduction(s) ignored: at most 5 are kept per attestation"), at.rec.repros.notes.join("\n"));
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a FIXED verdict stores nothing; PARTIAL without a block says so; a second attestation renumbers a colliding id", async () => {
    const f = await partialQuick("fixed", block("R-1"), { stance: "FIXED" });
    assert.equal(f.at.rec.stance, "FIXED");
    assert.deepEqual(f.at.rec.repros, { stored: [], notes: ["the verdict is FIXED: the reproductions were ignored"] });
    assert.equal(repo1(f.run).length, 0);
    await call("close_impl_run", { run_id: f.run.run_id, outcome: "aborted" });
    const none = await partialQuick("none", "REPRO: none — only visible in a browser\n");
    assert.deepEqual(none.at.rec.repros, { stored: [], notes: ["the attester wrote no reproduction: only visible in a browser"] });
    await call("close_impl_run", { run_id: none.run.run_id, outcome: "aborted" });
    const bare = await partialQuick("bare", "");
    assert.deepEqual(bare.at.rec.repros, { stored: [], notes: ["no reproduction came with the verdict"] });
    await call("close_impl_run", { run_id: bare.run.run_id, outcome: "aborted" });
    // second PARTIAL: the attester numbers from R-1 again
    const { run, repo, laneId } = await partialQuick("renumber", block("R-1", { file: "tests/first.test.mjs" }) + block("R-2", { file: "tests/second.test.mjs" }));
    await handIterate(run, repo);
    const again = await attest(run, laneId, `${block("R-1", { file: "tests/third.test.mjs", behaviour: "third" })}${block("R-1", { file: "tests/fourth.test.mjs", behaviour: "fourth" })}${verdict("PARTIAL")}`);
    assert.deepEqual(again.rec.repros.stored.map((r) => r.id), ["R-3", "R-4"]);
    const all = repo1(run);
    assert.deepEqual(all.map((r) => [r.id, r.attester_id ?? null, r.file]), [["R-1", null, "tests/first.test.mjs"], ["R-2", null, "tests/second.test.mjs"], ["R-3", "R-1", "tests/third.test.mjs"], ["R-4", "R-1", "tests/fourth.test.mjs"]]);
    assert.equal(new Set(all.map((r) => r.content_file)).size, 4, "each has its own content file");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  // ------------------------------------------------------------------------------------------------ verification (lane-iter)

  await test("verified on the reviewed commit, shown to the executor, a check that must pass, committed with the lane's work", async () => {
    const { run, repo, laneId, at } = await partial("verify", block("R-1"));
    const [stored] = repo1(run);
    const it2 = await iterate(run, EXEC_FIX);
    // lane-iter's own result: one outcome, a check row carrying `repro`
    assert.equal(it2.result.repros.length, 1);
    const o = it2.result.repros[0];
    assert.deepEqual([o.id, o.outcome, o.was, o.same_commit, o.base_sha], ["R-1", "verified", "proposed", true, stored.reviewed_sha]);
    assert.notEqual(o.exit, 0);
    assert.equal(o.changed, false); assert.equal(o.deleted, false);
    const row = it2.result.checks.find((c) => c.repro === "R-1");
    assert.deepEqual([row.ac, row.cmd, row.exit], ["repro R-1", REPRO_CMD, 0], "after the fix the check passes");
    assert.equal(it2.result.all_passed, true);
    // the executor's prompt: its own section, with behaviour, file, cmd, the failing output, and the rules
    const prompt = it2.effective();
    for (const want of [
      "## Reproductions of defects a reviewer demonstrated",
      "Each fails now (one marked otherwise already passes and must stay passing); make them pass without changing what they assert.",
      `- R-1: ${BEHAVIOUR}`, `  file: \`${REPRO_FILE}\``, `  cmd: \`${REPRO_CMD}\``,
      `  now: fails on ${stored.reviewed_sha.slice(0, 10)} (verified at the start of this iteration, exit `, "the commit the reviewer examined",
      "Fix the code, not the test",
    ]) assert.ok(prompt.includes(want), `missing: ${want}\n${prompt.slice(-1800)}`);
    assert.match(prompt, /AssertionError|not ok|fail/i, "the failing output is shown");
    // the tracker
    assert.equal(it2.rec.lane_status, "attesting");
    assert.deepEqual(it2.rec.repros, { verified: ["R-1"], passed: ["R-1"] });
    const [r] = repo1(run);
    assert.equal(r.status, "verified");
    assert.deepEqual([r.verified_on.sha, r.verified_on.lane, r.verified_on.iter, r.verified_on.same_commit], [stored.reviewed_sha, laneId, 2, true]);
    assert.deepEqual(r.last_run, { lane: laneId, iter: 2, head_sha: it2.rec.head_sha, passed: true });
    assert.deepEqual(r.passed, { lane: laneId, iter: 2, head_sha: it2.rec.head_sha });
    // committed with the lane's work
    assert.equal(git(repo, "show", `${it2.rec.head_sha}:${REPRO_FILE}`) + "\n", reproTest());
    assert.ok(git(repo, "diff", "--name-only", `${stored.reviewed_sha}..${it2.rec.head_sha}`).split("\n").includes(REPRO_FILE));
    // the next attester is told how the reproduction stands at this head
    const at2 = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
    const p2 = fs.readFileSync(at2.prompt_file, "utf8");
    assert.ok(p2.includes(`- Reproduction R-1 (${BEHAVIOUR}): \`${REPRO_FILE}\`, written by reviewer codex and verified to fail on ${stored.reviewed_sha.slice(0, 10)}; it passes at this head`), p2);
    const board = await call("impl_status", { run_id: run.run_id });
    assert.deepEqual(board.tasks[0].repros, { proposed: 0, verified: 1, rejected: 0, passing: 1 });
    assert.ok(stateOf(run).events.some((e) => /repro T-1\/R-1 verified: it fails on/.test(e.what)));
    void at; await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("rejected: passes on the reviewed commit, command not found, runs no test, silent exit, timeout; a pytest-style all-failing run is verified", async () => {
    const sh = (name, body) => ({ file: `tests/${name}.test.sh`, cmd: `sh tests/${name}.test.sh`, code: body, lang: "sh", behaviour: `defect ${name}` });
    const blocks = [
      block("R-1", { file: "tests/ok-passes.test.mjs", cmd: "node --test tests/ok-passes.test.mjs", code: 'import test from "node:test";\ntest("fine", () => {});\n', behaviour: "passes already" }),
      block("R-2", { file: "tests/ghost.test.mjs", cmd: "nonexistent-runner-xyz tests/ghost.test.mjs", code: "x\n", behaviour: "needs a runner nobody has" }),
      block("R-3", sh("noruns", 'echo "no tests ran in 0.01s"; exit 5\n')),
      block("R-4", sh("hang", "sleep 30\n")),
      block("R-5", sh("pytestish", 'echo "FAILED tests/x.py::test_neg - 1 failed, 0 passed"; exit 1\n')),
    ].join("\n");
    const { run, repo, laneId, at } = await partial("reject", blocks);
    assert.equal(repo1(run).length, 5, JSON.stringify(at.rec.repros.notes));
    const it2 = await iterate(run, EXEC_NOOP, { checkTimeout: 2 });
    const byId = Object.fromEntries(repo1(run).map((r) => [r.id, r]));
    assert.deepEqual(Object.fromEntries(Object.entries(byId).map(([id, r]) => [id, r.status])), { "R-1": "rejected", "R-2": "rejected", "R-3": "rejected", "R-4": "rejected", "R-5": "verified" });
    assert.match(byId["R-1"].reject_reason, /passes on this commit/);
    assert.match(byId["R-2"].reject_reason, /could not run \(exit 127\)/);
    assert.match(byId["R-3"].reject_reason, /ran no test: no tests ran/);
    assert.match(byId["R-4"].reject_reason, /timed out/);
    // a rejected file is removed again, with the directories it made; the verified one stays
    const wt = path.join(repo, ".spec-ralph", "worktrees", laneId);
    for (const f of ["tests/ok-passes.test.mjs", "tests/ghost.test.mjs", "tests/noruns.test.sh", "tests/hang.test.sh"]) assert.ok(!fs.existsSync(path.join(wt, f)), `${f} was removed`);
    assert.ok(fs.existsSync(path.join(wt, "tests/pytestish.test.sh")));
    // the answer says what happened; the rejected ones are prose in the prompt, with the reason
    assert.deepEqual(it2.rec.repros.verified, ["R-5"]);
    assert.deepEqual(it2.rec.repros.rejected.map((x) => x.id), ["R-1", "R-2", "R-3", "R-4"]);
    const prompt = it2.effective();
    assert.ok(prompt.includes("## Defects a reviewer described that could not be kept as a check"));
    assert.ok(prompt.includes("- R-1: passes already: not kept (it passes on this commit, so it does not demonstrate the defect)"), prompt.slice(-2500));
    assert.ok(prompt.includes("- R-4: defect hang: not kept (the command timed out, so it demonstrates nothing)"));
    assert.ok(prompt.includes("- R-5: defect pytestish"), "the verified one is in the check section");
    assert.ok(stateOf(run).events.some((e) => /repro T-1\/R-2 rejected: the command could not run \(exit 127\)/.test(e.what)));
    // rejected ones are shown again, as prose only, in the next iteration; they are not checks
    assert.equal(it2.result.checks.filter((c) => c.repro).length, 1);
    const it3 = await iterate(run, EXEC_NOOP, { checkTimeout: 2 });
    assert.ok(it3.effective().includes("- R-2: needs a runner nobody has: not kept (the command could not run (exit 127))"));
    assert.equal(it3.result.checks.filter((c) => c.repro).length, 1);
    const board = await call("impl_status", { run_id: run.run_id });
    assert.deepEqual(board.tasks[0].repros, { proposed: 0, verified: 1, rejected: 4, passing: 0 });
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a FILE that cannot be written, or that resolves outside the worktree through a symlinked directory, is rejected at verification", async () => {
    const outside = path.join(root, "outside-dir"); fs.mkdirSync(outside);
    const sh = (file, behaviour) => block("R-" + (file.startsWith("blocked") ? 1 : 2), { file, cmd: `sh ${file}`, code: 'echo "failed: still wrong"; exit 1\n', lang: "sh", behaviour });
    const { run } = await partial("unwritable", sh("blocked/x.test.sh", "under a file") + sh("linked/y.test.sh", "under a symlink"), {
      files: { blocked: "a file where a directory is wanted\n" },
      prep: (repo) => fs.symlinkSync(outside, path.join(repo, "linked")),
    });
    assert.equal(repo1(run).length, 2, "both pass the record-time checks: the path is plain, relative and new");
    await iterate(run, EXEC_NOOP);
    const [a, b] = repo1(run);
    assert.deepEqual([a.status, b.status], ["rejected", "rejected"]);
    assert.match(a.reject_reason, /the file could not be written: (ENOTDIR|EEXIST)/);
    assert.match(b.reject_reason, /FILE linked\/y\.test\.sh resolves outside the worktree \(a symlinked directory\)/);
    assert.deepEqual(fs.readdirSync(outside), [], "nothing was written outside the worktree");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a verified repro the executor does not fix fails the iteration, and is not verified again", async () => {
    const { run, laneId } = await partial("mustpass", block("R-1"));
    const it2 = await iterate(run, EXEC_NOOP);
    assert.equal(it2.rec.lane_status, "checking");
    assert.equal(it2.rec.all_passed, false);
    assert.deepEqual(it2.rec.failing.map((f) => f.ac), ["repro R-1"]);
    assert.deepEqual(it2.rec.repros, { verified: ["R-1"], failed: ["R-1"] });
    assert.equal(repo1(run)[0].passed, null);
    const it3 = await iterate(run, EXEC_NOOP);
    assert.equal(it3.result.repros[0].outcome, "carried", "verified once, then carried");
    assert.equal(repo1(run)[0].verified_on.iter, 2, "its verification is the iteration-2 one");
    // the server's own prompt names the failed check of the previous attempt; lane-iter says what it does today
    const server = fs.readFileSync(path.join(it3.lane.out_dir, "prompt.md"), "utf8");
    assert.match(server, /## Previous attempt \(iteration 2\) failed these checks\n### repro R-1 `node --test tests\/add-negative\.test\.mjs` \(exit 1\)/);
    assert.ok(it3.effective().includes("  now: fails (exit 1)"));
    assert.ok(it3.effective().includes("- R-1: " + BEHAVIOUR));
    const it4 = await iterate(run, EXEC_FIX);
    assert.equal(it4.rec.lane_status, "attesting");
    assert.deepEqual(it4.rec.repros, { passed: ["R-1"] });
    void laneId; await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a repro that already passes at the lane's commit is not run at the start, and the prompt says so", async () => {
    const { run } = await partial("known", block("R-1"));
    await iterate(run, EXEC_FIX);
    // attest PARTIAL again (about something else), so the lane iterates once more with the fixed repro in place
    const st = stateOf(run); const lane = st.lanes[0];
    const at = await attest(run, lane.id, `${verdict("PARTIAL", "another gap")}`);
    assert.equal(at.rec.lane_status, "checking");
    const it3 = await iterate(run, EXEC_NOOP);
    assert.equal(it3.result.repros[0].now, "passes");
    assert.ok(it3.effective().includes("now: passes (it passed at its last run (iteration 2) on this commit)"), it3.effective().slice(-900));
    assert.equal(it3.result.checks.find((c) => c.repro === "R-1").exit, 0, "it still runs after the executor");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  // ------------------------------------------------------------------------------------------------ protection (light)

  await test("an edited repro is flagged J-n to the attester, who must answer it; OK is recorded, PROBLEM makes a FIXED verdict PARTIAL", async () => {
    const run1 = await partial("edit-ok", block("R-1"));
    // the executor fixes the code AND the test (a comment: still the same assertion)
    const it2 = await iterate(run1.run, `${EXEC_FIX}; echo '// import path fixed' >> ${REPRO_FILE}`);
    assert.equal(it2.rec.lane_status, "attesting", "an edit does not hard-fail the iteration");
    assert.deepEqual(it2.rec.repros, { verified: ["R-1"], passed: ["R-1"], edited: ["R-1"] });
    assert.equal(it2.result.repros[0].changed, true);
    assert.notEqual(it2.result.repros[0].final_sha256, it2.result.repros[0].start_sha256);
    const edits = repo1(run1.run)[0].edits;
    assert.deepEqual(edits.map((e) => [e.lane, e.iter, e.kind, e.answered]), [[run1.laneId, 2, "repro_edited", false]]);
    const at = await call("assign_lane_attest", { run_id: run1.run.run_id, lane_id: run1.laneId });
    assert.deepEqual(at.flags, [`J-1 repro_edited ${REPRO_FILE}`]);
    const prompt = fs.readFileSync(at.prompt_file, "utf8");
    assert.ok(prompt.includes("- J-1: reproduction R-1's test file `tests/add-negative.test.mjs` was EDITED in iteration 2, after the harness had verified that it fails."), prompt);
    assert.ok(prompt.includes(`\`diff ${repo1(run1.run)[0].content_file} ${REPRO_FILE}\``), "the attester is told how to compare it with the original");
    // an unanswered flag takes the existing path: nothing recorded, re-attest
    write(at.output_file, verdict("FIXED"));
    assert.equal((await call("record_lane_attest", { run_id: run1.run.run_id, lane_id: run1.laneId })).needs_reattest, true);
    const again = await attest(run1.run, run1.laneId, `FLAG J-1: OK — only a comment was added, the assertion is the same\n${verdict("FIXED")}`);
    assert.equal(again.rec.stance, "FIXED");
    assert.deepEqual(again.rec.flags, ["J-1 OK — only a comment was added, the assertion is the same"]);
    assert.equal(repo1(run1.run)[0].edits[0].answered, true, "answered once an attestation is recorded");
    await call("close_impl_run", { run_id: run1.run.run_id, outcome: "aborted" });

    const run2 = await partial("edit-bad", block("R-1"));
    await iterate(run2.run, `${EXEC_FIX}; printf 'import test from "node:test";\\ntest("add", () => {});\\n' > ${REPRO_FILE}`);
    // the rewritten file runs a test that passes: the check passes, and the edit is flagged
    assert.equal(repo1(run2.run)[0].edits[0].kind, "repro_edited");
    const bad = await attest(run2.run, run2.laneId, `FLAG J-1: PROBLEM — the assertion was removed\n${verdict("FIXED")}`);
    assert.equal(bad.rec.stance, "PARTIAL");
    assert.match(bad.rec.contradiction, /FLAG J-1 \(tests\/add-negative\.test\.mjs\) was answered PROBLEM — the assertion was removed/);
    await call("close_impl_run", { run_id: run2.run.run_id, outcome: "aborted" });
  });

  await test("a deleted repro fails the iteration (non_run), is put back for the next one, and is flagged to the attester", async () => {
    const { run, laneId, repo } = await partial("deleted", block("R-1"));
    const it2 = await iterate(run, `${EXEC_FIX}; rm ${REPRO_FILE}`);
    const row = it2.result.checks.find((c) => c.repro === "R-1");
    assert.match(row.non_run, /the reproduction file tests\/add-negative\.test\.mjs was deleted/);
    assert.equal(row.acceptance_valid, false);
    assert.equal(it2.result.all_passed, false);
    assert.equal(it2.rec.lane_status, "checking", "the iteration failed");
    assert.equal(it2.rec.all_passed, false);
    assert.deepEqual(it2.rec.failing.map((f) => [f.ac, f.reason]), [["repro R-1", "exits without running a test: the reproduction file tests/add-negative.test.mjs was deleted"]]);
    assert.deepEqual(it2.rec.repros, { verified: ["R-1"], failed: ["R-1"], deleted: ["R-1"] });
    assert.equal(repo1(run)[0].edits[0].kind, "repro_deleted");
    // next iteration: the harness puts the original back, tells the executor, and the check passes again
    const it3 = await iterate(run, EXEC_NOOP);
    assert.equal(it3.result.repros[0].restored, true);
    assert.ok(it3.effective().includes("the harness put the file back, it was missing"));
    assert.equal(fs.readFileSync(path.join(repo, ".spec-ralph", "worktrees", laneId, REPRO_FILE), "utf8"), reproTest());
    assert.equal(it3.rec.lane_status, "attesting");
    const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
    const prompt = fs.readFileSync(at.prompt_file, "utf8");
    assert.ok(prompt.includes("- J-1: reproduction R-1's test file `tests/add-negative.test.mjs` was DELETED in iteration 2"), prompt);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a repro whose check runs no test (the file rewritten to hold none) fails the iteration through non_run", async () => {
    // (a node file with no test still counts as one passing test for `node --test`, so the runner is a shell script)
    const sh = block("R-1", { file: "tests/flaky.test.sh", cmd: "sh tests/flaky.test.sh", code: 'echo "FAILED: 1 failed"; exit 1\n', lang: "sh" });
    const { run } = await partial("notest", sh);
    const it2 = await iterate(run, `${EXEC_FIX}; printf 'echo "no tests ran in 0.01s"\\n' > tests/flaky.test.sh`);
    const row = it2.result.checks.find((c) => c.repro === "R-1");
    assert.equal(row.exit, 0, "the command exits 0 ...");
    assert.match(row.non_run, /no tests ran/, "... without having run a test");
    assert.equal(row.acceptance_valid, false);
    assert.equal(it2.rec.lane_status, "checking");
    assert.equal(it2.result.all_passed, false);
    assert.equal(it2.rec.all_passed, false);
    assert.match(it2.rec.failing[0].reason, /^exits without running a test: no tests ran/);
    assert.equal(repo1(run)[0].passed, null);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  // ------------------------------------------------------------------------------------------------ the task outlives the lane

  const returnedLane = async (name, { dropLastBranch = false } = {}) => {
    const { run, repo } = await mk(name, { create: { lane_iter_cap: 1 } });
    const it1 = await iterate(run, EXEC_CHANGE, { route: true });
    const at = await attest(run, it1.lane.lane_id, `${block("R-1")}${verdict("PARTIAL")}`);
    assert.equal(at.rec.lane_status, "returned", "at the iteration cap");
    assert.equal(at.rec.task_status, "returned");
    await merge(run); gateOpen(run);
    // the fresh lane gets room to iterate (the first was returned by the cap of 1)
    { const st = stateOf(run); st.lane_iter_cap = 5; if (dropLastBranch) delete st.tasks[0].last_branch; write(run.state_file, st); }
    return { run, repo, first: it1.lane.lane_id, head: it1.rec.head_sha };
  };

  await test("a repro survives a returned lane: the fresh lane starts from the reviewed commit and verifies it there", async () => {
    const { run, first, head } = await returnedLane("fresh-same");
    assert.equal(repo1(run)[0].status, "proposed");
    const it = await iterate(run, EXEC_FIX, { route: true });
    assert.notEqual(it.lane.lane_id, first, "a fresh lane");
    assert.equal(it.lane.start_from, stateOf(run).tasks[0].last_branch);
    assert.deepEqual(it.lane.repros.to_verify, ["R-1"]);
    const [r] = repo1(run);
    assert.equal(r.status, "verified");
    assert.deepEqual([r.verified_on.sha, r.verified_on.same_commit, r.verified_on.lane], [head, true, it.lane.lane_id]);
    assert.equal(r.from_lane, first, "it still says where it came from");
    assert.equal(it.rec.lane_status, "attesting");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a fresh lane that does not start from the reviewed commit verifies against its own base and says so", async () => {
    const { run, head } = await returnedLane("fresh-own", { dropLastBranch: true });
    const it = await iterate(run, EXEC_NOOP, { route: true });
    const [r] = repo1(run);
    assert.equal(r.status, "verified", "the defect is on the wave base too");
    assert.equal(r.verified_on.same_commit, false);
    assert.notEqual(r.verified_on.sha, head);
    assert.ok(it.effective().includes(`the reviewer examined ${head.slice(0, 10)}, which this lane did not start from`), it.effective().slice(-900));
    assert.ok(stateOf(run).events.some((e) => /repro T-1\/R-1 verified: it fails on [0-9a-f]{10} \(the lane's own base; the reviewer examined [0-9a-f]{10}\)/.test(e.what)));
    assert.match(await closeReport(run), /verified on [0-9a-f]{10} \(the lane's own base, not the reviewed commit\)/);
  });

  await test("a verified repro is put back in a fresh lane whose worktree lacks the file, and is never overwritten when it is there", async () => {
    const { run, repo } = await returnedLane("fresh-restore", { dropLastBranch: true });
    const it = await iterate(run, EXEC_NOOP, { route: true });
    assert.equal(repo1(run)[0].status, "verified");
    const wt = path.join(repo, ".spec-ralph", "worktrees", it.lane.lane_id);
    assert.equal(fs.readFileSync(path.join(wt, REPRO_FILE), "utf8"), reproTest());
    // the executor repairs the test in this lane (a comment); the next iteration must keep that edit
    const it2 = await iterate(run, `${EXEC_NOOP}; echo '// repaired' >> ${REPRO_FILE}`);
    assert.equal(it2.result.repros[0].changed, true);
    const it3 = await iterate(run, EXEC_NOOP);
    assert.equal(it3.result.repros[0].restored, false);
    assert.ok(fs.readFileSync(path.join(wt, REPRO_FILE), "utf8").endsWith("// repaired\n"), "the executor's repair is kept");
    assert.equal(it3.result.repros[0].changed, false, "unchanged in this iteration: no new flag");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  // ------------------------------------------------------------------------------------------------ merge

  await test("a verified repro that passed on a lane that merges is a merge check of that wave and a regression check of the next", async () => {
    const { run, repo, laneId } = await partial("merge", block("R-1"), { plan: TWO_STEPS });
    // wave 1 holds T-1 only: the plan's own merge checks are none here
    await iterate(run, EXEC_FIX);
    const fixedAt = await attest(run, laneId, verdict("FIXED"));
    assert.equal(fixedAt.rec.stance, "FIXED");
    const m1 = await merge(run);
    const rows = m1.manifest.checks.merge;
    assert.deepEqual(rows.map((c) => [c.ac, c.cmd, c.repro, c.lane]), [[null, REPRO_CMD, "T-1/R-1", laneId]], "the repro is a merge check of this wave");
    assert.equal(rows[0].check_kind, "behavioral_test", "the merge needs evidence that a test ran");
    assert.equal(m1.rec.all_checks_passed, true);
    const [r] = repo1(run);
    assert.equal(r.merge.passed, true); assert.equal(r.merge.wave, 1); assert.equal(r.merge_passed_wave, 1);
    assert.equal(stateOf(run).waves[0].merge.merge_checks[0].repro, "T-1/R-1", "the stored row says which repro it was");
    assert.ok(stateOf(run).events.some((e) => /repro T-1\/R-1 passed on the merged head \(wave 1\)/.test(e.what)));
    // the file is on the integration branch
    assert.ok(git(repo, "ls-tree", "-r", "--name-only", stateOf(run).integration_branch).split("\n").includes(REPRO_FILE));
    gateOpen(run);
    // wave 2: another task; the repro rides along as a regression check
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-2" }] });
    const l2 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-2" });
    runLane(l2, "echo second > second.txt");
    await call("record_lane_iteration", { run_id: run.run_id, lane_id: l2.lane_id });
    const at2 = await call("assign_lane_attest", { run_id: run.run_id, lane_id: l2.lane_id });
    write(at2.output_file, "ATTEST T-2: FIXED — fine\n");
    await call("record_lane_attest", { run_id: run.run_id, lane_id: l2.lane_id });
    const m2 = await merge(run);
    assert.deepEqual(m2.manifest.checks.merge.map((c) => [c.cmd, c.repro, c.lane]), [[REPRO_CMD, "T-1/R-1", laneId]], "a later wave runs it again, naming the lane that merged earlier");
    assert.equal(m2.rec.all_checks_passed, true);
    const rep = await closeReport(run);
    assert.match(rep, /## Reproductions/);
    assert.match(rep, new RegExp(`- T-1 R-1: ${BEHAVIOUR} — from ${laneId} iteration 1 \\(codex, reviewed [0-9a-f]{10}\\), \`${REPRO_FILE.replace(/[.]/g, "\\.")}\`; verified on [0-9a-f]{10}; passed on merge \\(wave 1\\)`));
  });

  await test("a repro whose lane did not merge is no merge check: a conflicting branch drops its row, and nothing fails for it", async () => {
    const { run, repo } = await mk("conflict", { plan: TWO_STEPS });
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
    const lanes = [];
    for (const [i, task] of ["T-1", "T-2"].entries()) {
      const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
      runLane(lane, `echo '// pass one ${i}' >> src/add.mjs`);
      await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id });
      const file = i === 0 ? "tests/add-negative.test.mjs" : "tests/add-zero.test.mjs";
      const code = i === 0 ? reproTest() : reproTest("add keeps the sign of a lone negative", "add(0, -3), -3");
      const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
      write(at.output_file, `${block("R-1", { file, code })}ATTEST ${task}: PARTIAL — gap\n`);
      await call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
      lanes.push(lane);
    }
    // each fixes the same line differently: the second merge conflicts
    for (const [i, task] of ["T-1", "T-2"].entries()) {
      const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
      runLane(lane, `printf 'export const add = (a, b) => a + b; // fix ${i}\\n' > src/add.mjs`);
      assert.equal((await call("record_lane_iteration", { run_id: run.run_id, lane_id: lane.lane_id })).lane_status, "attesting");
      const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
      write(at.output_file, `ATTEST ${task}: FIXED — fine\n`);
      await call("record_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id });
    }
    const m = await merge(run);
    assert.deepEqual(m.manifest.checks.merge.map((c) => c.repro), ["T-1/R-1", "T-2/R-1"], "both lanes are in the manifest, so both rows are");
    assert.equal(m.rec.conflicts.length, 1, "the second branch conflicts");
    assert.equal(m.rec.conflicts[0].task_id, "T-2");
    assert.deepEqual(m.rec.failing, [], "the missing file of the lane that did not land is not a failing check");
    assert.equal(m.rec.all_checks_passed, true);
    assert.deepEqual(m.rec.new_tasks.length, 1, "only the merge-conflict task");
    assert.equal(repo1(run, "T-1")[0].merge.passed, true);
    assert.equal(repo1(run, "T-2")[0].merge, undefined, "no result for the lane that did not land");
    const stored = stateOf(run).waves[0].merge.merge_checks;
    assert.deepEqual(stored.map((c) => c.repro), ["T-1/R-1"], "and no row for it in the recorded merge");
    void repo; void lanes; await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  });

  await test("a repro that fails on the merged head is a failing merge check (a verification retry is offered first)", async () => {
    const { run, laneId } = await partial("mergefail", block("R-1"));
    await iterate(run, EXEC_FIX);
    await attest(run, laneId, verdict("FIXED"));
    // something on the integration branch breaks it after the lane passed: the wave-merge's own checks see it
    const a = await call("assign_wave_merge", { run_id: run.run_id });
    const manifest = read(a.manifest_file);
    manifest.checks.merge[0].cmd = "node --test tests/add-negative.test.mjs && false";
    write(a.manifest_file, manifest);
    const ran = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 120000 });
    assert.equal(ran.status, 0, ran.stderr);
    const rec = await call("record_wave_merge", { run_id: run.run_id });
    assert.equal(rec.all_checks_passed, false);
    assert.deepEqual(rec.failing.map((c) => [c.kind, c.ac]), [["merge", null]]);
    assert.equal(rec.note, "retry_wave_verification next", "the first failure of a wave is retried before a fix task is made");
    assert.equal(repo1(run)[0].merge.passed, false);
    assert.equal(repo1(run)[0].merge_passed_wave, undefined);
    assert.match(await closeReport(run), /; failed on merge \(wave 1\)/);
  });

  // ------------------------------------------------------------------------------------------------ report, legacy, workspace

  await test("the report's Reproductions section: per task id, behaviour, origin, status and where it ended; rejected and never passed too", async () => {
    const blocks = block("R-1", { file: "tests/never.test.sh", cmd: "sh tests/never.test.sh", code: 'echo "failed: still wrong"; exit 1\n', lang: "sh", behaviour: "never fixed" })
      + block("R-2", { file: "tests/okpass.test.mjs", cmd: "node --test tests/okpass.test.mjs", code: 'import test from "node:test";\ntest("fine", () => {});\n', behaviour: "passes already" })
      + block("R-3", { file: "src/nope.mjs", cmd: "node src/nope.mjs", behaviour: "not a test file" });
    const { run } = await partial("report", blocks);
    await iterate(run, EXEC_NOOP);
    const rep = await closeReport(run);
    assert.match(rep, /## Reproductions \(failing tests an attester attached to a PARTIAL or NOT-FIXED verdict\)/);
    assert.match(rep, /- T-1 R-1: never fixed — from L-1 iteration 1 \(codex, reviewed [0-9a-f]{10}\), `tests\/never\.test\.sh`; verified on [0-9a-f]{10}; never passed/);
    assert.match(rep, /- T-1 R-2: passes already — from L-1 iteration 1 .*; rejected; rejected: it passes on this commit, so it does not demonstrate the defect/);
    assert.match(rep, /Not kept:\n- T-1 attestation by codex \(L-1, [0-9a-f]{10}\): R-3 not kept: src\/nope\.mjs does not match this run's test paths/);
  });

  await test("a tracker from before this change (no repro_handoff, no task.repros) works: treated as on, and nothing is reported for a task without repros", async () => {
    const { run } = await mk("legacy");
    const st = stateOf(run);
    delete st.repro_handoff; for (const t of st.tasks) delete t.repros;
    write(run.state_file, st);
    const board0 = await call("impl_status", { run_id: run.run_id });
    assert.equal("repros" in board0.tasks[0], false);
    const it1 = await iterate(run, EXEC_CHANGE, { route: true });
    assert.ok(!fs.existsSync(path.join(it1.lane.out_dir, "repros.json")), "no repros file while the task has none");
    assert.equal(it1.rec.repros, undefined);
    assert.equal(it1.effective === undefined, false);
    const at = await attest(run, it1.lane.lane_id, `${block("R-1")}${verdict("PARTIAL")}`);
    assert.ok(at.prompt.includes("## Reproductions (only with a PARTIAL or NOT-FIXED verdict)"), "a run without the setting counts as on");
    assert.equal(at.rec.repros.stored.length, 1);
    const it2 = await iterate(run, EXEC_FIX);
    assert.deepEqual(it2.rec.repros, { verified: ["R-1"], passed: ["R-1"] });
    // a closed legacy run still reports
    const st2 = stateOf(run); delete st2.repro_handoff; write(run.state_file, st2);
    assert.match(await closeReport(run), /## Reproductions/);
  });

  await test("a workspace run: the repro belongs to the lane's repo, its commands carry SR_REPO, and its merge check runs in that repo", async () => {
    const ws = path.join(root, "ws"); fs.mkdirSync(path.join(ws, ".claude", "specs"), { recursive: true });
    const api = path.join(ws, "api"), web = path.join(ws, "web");
    fs.mkdirSync(api); fs.mkdirSync(web);
    for (const r of [api, web]) {
      git(r, "init", "-q", "-b", "main"); git(r, "config", "user.email", "t@t"); git(r, "config", "user.name", "t");
      write(path.join(r, "README.md"), "x\n");
    }
    write(path.join(api, "src/add.mjs"), BUGGY); write(path.join(api, "tests/existing.test.mjs"), EXISTING_TEST);
    for (const r of [api, web]) { git(r, "add", "-A"); git(r, "commit", "-qm", "init"); }
    write(path.join(ws, ".spec-workspace.json"), '{"id":"acme"}');
    const plan = path.join(ws, ".claude", "specs", "wsrepro.plan.md");
    write(plan, `# wsrepro\n> Status: APPROVED by user on 2026-11-20\n\n## Repos\n- \`api\` — backend\n- \`web\` — frontend\n\n## Steps\n1. **Refactor add.** Files: \`src/add.mjs\`.\n   Repo: api\n   Depends on: none\n2. **Note in web.** Create \`src/note.txt\`.\n   Repo: web\n   Depends on: none\n\n## AC trace table\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f src/add.mjs\` |\n| AC-2 | 2 | [static_assertion] [new] \`test -f src/note.txt\` |\n\n## Verification\n- [api] \`test -f README.md\`\n`);
    const run = await call("create_impl_run", { plan_path: plan, workspace: ws, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null }, repro_citations: false });
    assert.equal(run.repro_handoff, true);
    const it1 = await iterate(run, EXEC_CHANGE, { route: true });
    const at = await attest(run, it1.lane.lane_id, `${block("R-1")}${verdict("PARTIAL")}`);
    assert.equal(repo1(run)[0].repo, "api");
    assert.equal(repo1(run)[0].cmd, REPRO_CMD, "stored as the attester wrote it");
    const it2 = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    const file = read(path.join(it2.out_dir, "repros.json"));
    assert.equal(file.repros[0].cmd, `SR_REPO=api ${REPRO_CMD}`, "lane-iter gets the command like a plan check, with its repo");
    runLane(it2, EXEC_FIX);
    const rec = await call("record_lane_iteration", { run_id: run.run_id, lane_id: it2.lane_id });
    assert.deepEqual(rec.repros, { verified: ["R-1"], passed: ["R-1"] });
    const fx = await attest(run, it2.lane_id, verdict("FIXED"));
    assert.equal(fx.rec.stance, "FIXED");
    const m = await merge(run);
    assert.deepEqual(m.manifest.checks.merge.map((c) => [c.cmd, c.repro]), [[`SR_REPO=api ${REPRO_CMD}`, "T-1/R-1"]], "the merge check runs in the repo of the lane");
    assert.equal(m.rec.all_checks_passed, true);
    assert.equal(repo1(run)[0].merge.passed, true);
    assert.equal(m.rec.merge_checks === undefined, true);
    void at;
    assert.match(await closeReport(run), /- T-1 R-1 \[api\]: /);
  });
  // ------------------------------------------------------------------------------------------------------------ citations
  // With repro_cite (the default of a new run) a block becomes a check only when it cites a pin or criterion of its task, or
  // the plan's Stakes, and quotes words from it. Every other block is filed on the task as a note.
  const PIN_TEXT = "a file with zero tests, a skipped pin and a pin passing twice each exit 1";
  const STAKE = "A feature credited without a successful execution of its exact current procedure.";
  const CITE_PLAN = { extra: `\n## Pins\n\n- P-1.1 ${PIN_TEXT}\n\n## Stakes\n\n- Never acceptable:\n  - ${STAKE}\n- Routine scale: one operator.\n` };
  const cited = (id, cites, opts = {}) => block(id, opts).replace(/^(CMD: .*)$/m, `$1\nCITES: ${cites}`);

  await test("parseCite, stakesLines and reproCiteProblem: what holds as a citation, and today's replay", async () => {
    assert.deepEqual(impl.parseCite("none"), { none: true });
    assert.deepEqual(impl.parseCite('P-1.8 — "a file with zero tests"'), { id: "P-1.8", quote: "a file with zero tests" });
    assert.deepEqual(impl.parseCite("stakes: “A feature credited”"), { id: "STAKES", quote: "A feature credited" });
    assert.deepEqual(impl.parseCite("ac-6 - exits 1 on residue"), { id: "AC-6", quote: "exits 1 on residue" });
    assert.match(impl.parseCite("").problem, /no CITES line/);
    assert.match(impl.parseCite("the plan step says so").problem, /names no pin/);
    assert.deepEqual(impl.stakesLines(`# p\n\n## Stakes\n\n- Never acceptable:\n  - ${STAKE}\n* Routine.\n\n## Steps\n- not a stake\n`), ["Never acceptable:", STAKE, "Routine."]);
    assert.deepEqual(impl.stakesLines("# p\n\n## Steps\n- x\n"), []);
    // the contract of S03's T-1 on 2026-12-02, cut down: AC-1 with its text, one pin, and the Stakes
    const contract = [
      { id: "AC-1", kind: "ac", texts: ["`verify-map.mjs check <repo>` validates a manifest against schema v1. It lists each problem.", PIN_TEXT] },
      { id: "P-1.8", kind: "pin", texts: [`check: ${PIN_TEXT}`] },
      { id: "STAKES", kind: "stakes", texts: ["Never acceptable:", STAKE] },
    ];
    const why = (c) => impl.reproCiteProblem(c, contract);
    // kept: the pin gate that passes a zero-test file (R-20), credit without a successful execution (R-18)
    assert.equal(why('P-1.8 — "a file with zero tests"'), null);
    assert.equal(why('STAKES — "a feature credited without a successful execution"'), null, "case and typography do not matter");
    assert.equal(why("AC-1 — `It lists each   problem`"), null, "markdown marks and runs of spaces do not matter");
    // filed: a duplicate helper hides a digest error (R-8), cited to the plan step's prose or to operator guidance
    assert.match(why("none"), /cites nothing/);
    assert.match(why(null), /no CITES line/);
    assert.match(why('AC-1 — "validateMap collects every problem; it never stops at the first"'), /the words it quotes are not in AC-1/);
    assert.match(why('P-9.1 — "only on Write it"'), /P-9\.1, which is not a pin or acceptance criterion of this task/);
    assert.match(why('P-1.8 — "exit 1"'), /fewer than 12 characters/);
    assert.match(why('STAKES — "secrets are never read by anything"'), /not in the plan's Stakes/);
    assert.match(impl.reproCiteProblem('STAKES — "a feature credited without"', contract.slice(0, 2)), /the plan has no Stakes lines/);
    assert.equal(impl.reproCiteProblem("AC-2 — anything at all here", [{ id: "AC-2", kind: "ac", texts: [] }]), null, "an AC with no text and no pin: the id is enough");
    const { blocks } = impl.parseRepros(cited("R-1", 'P-1.1 — "a skipped pin"'));
    assert.equal(blocks[0].cites, 'P-1.1 — "a skipped pin"');
    assert.equal(blocks[0].problem, null);
  });

  await test("citations on: a cited block is stored, an uncited or wrongly cited one is filed as a note; prompt, status, report", async () => {
    const other = "tests/other.test.mjs";
    const third = "tests/third.test.mjs";
    const blocks = cited("R-1", 'P-1.1 — "a skipped pin and a pin passing twice"')
      + cited("R-2", "none", { behaviour: "a manifest malformed twice reports one problem", file: other })
      + cited("R-3", 'P-1.1 — "it collects every problem and never stops"', { behaviour: "quotes words the pin does not hold", file: third })
      + block("R-4", { behaviour: "no CITES line at all", file: "tests/fourth.test.mjs" });
    const { run, at, it1 } = await partialQuick("cite", blocks, { plan: CITE_PLAN, create: { repro_citations: true } });
    assert.equal(run.repro_cite, true);
    assert.equal(at.rec.stance, "PARTIAL");
    // the prompt: the CITES line in the format, the rule, and what this task may cite
    assert.match(at.prompt, /## Reproductions and notes/);
    assert.match(at.prompt, /CITES: <P-n\.m, AC-n or STAKES> — "<words copied from that pin, criterion or Stakes line>"/);
    assert.match(at.prompt, /does not make the task PARTIAL by itself/);
    assert.ok(at.prompt.includes(`### What a reproduction of this task may cite\n- AC-1: ${PIN_TEXT}\n- P-1.1: ${PIN_TEXT}\n- STAKES: Never acceptable:\n- STAKES: ${STAKE}`), at.prompt.split("### What")[1]);
    assert.ok(at.prompt.indexOf("### What a reproduction") < at.prompt.indexOf("ATTEST T-1: FIXED|PARTIAL|NOT-FIXED"));
    // what was stored and what was filed
    assert.deepEqual(at.rec.repros.stored, [{ id: "R-1", behaviour: BEHAVIOUR, file: REPRO_FILE }]);
    assert.deepEqual(at.rec.repros.filed.map((n) => [n.id, n.behaviour]), [["N-1", "a manifest malformed twice reports one problem"], ["N-2", "quotes words the pin does not hold"], ["N-3", "no CITES line at all"]]);
    assert.match(at.rec.repros.filed[0].why, /cites nothing/);
    assert.match(at.rec.repros.filed[1].why, /the words it quotes are not in P-1\.1/);
    assert.match(at.rec.repros.filed[2].why, /no CITES line/);
    assert.match(at.rec.repros.filed_means, /not checks/);
    const st = stateOf(run);
    const task = st.tasks[0];
    assert.deepEqual(task.repros.map((r) => [r.id, r.cites]), [["R-1", 'P-1.1 — "a skipped pin and a pin passing twice"']]);
    assert.deepEqual(task.repro_notes.map((n) => n.id), ["N-1", "N-2", "N-3"]);
    const n1 = task.repro_notes[0];
    assert.deepEqual([n1.attester_id, n1.from_lane, n1.from_iter, n1.by, n1.file, n1.cites], ["R-2", it1.lane.lane_id, 1, "codex", other, "none"]);
    assert.equal(fs.readFileSync(n1.content_file, "utf8"), reproTest(), "the note keeps its test, outside tracker.json");
    assert.deepEqual(st.lanes[0].history.at(-1).repros, { stored: ["R-1"], notes: [], filed: ["N-1", "N-2", "N-3"] });
    assert.ok(st.events.some((e) => /repro note T-1\/N-1 filed from L-1 \(codex\)/.test(e.what)));
    assert.deepEqual(st.stakes, ["Never acceptable:", STAKE, "Routine scale: one operator."]);
    const board = await call("impl_status", { run_id: run.run_id });
    assert.deepEqual(board.tasks[0].repros, { proposed: 1, verified: 0, rejected: 0, passing: 0, filed: 3 });
    // only the stored one reaches the next executor
    const next = await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" });
    const handed = read(path.join(next.out_dir, "repros.json")).repros.map((r) => r.id);
    assert.deepEqual(handed, ["R-1"]);
    const report = await closeReport(run);
    assert.match(report, /Filed as notes \(a reviewer's block that cites no pin, acceptance criterion or Stakes line of its task/);
    assert.match(report, /- T-1 N-1: a manifest malformed twice reports one problem — from L-1 iteration 1 \(codex, reviewed [0-9a-f]{10}\); it cites nothing \(CITES: none\); its test is saved at /);
  });

  await test("citations on: a FIXED verdict files its uncited blocks and ignores the cited ones; the next attester is told of the notes", async () => {
    const blocks = cited("R-1", "none", { behaviour: "error text could name the field" }) + cited("R-2", 'STAKES — "credited without a successful execution"', { file: "tests/other.test.mjs" });
    const { run, at } = await partialQuick("citefixed", blocks, { plan: CITE_PLAN, create: { repro_citations: true }, stance: "FIXED" });
    assert.equal(at.rec.stance, "FIXED");
    assert.deepEqual(at.rec.repros.stored, []);
    assert.deepEqual(at.rec.repros.filed.map((n) => n.id), ["N-1"]);
    assert.deepEqual(at.rec.repros.notes, ["the verdict is FIXED: the reproductions that cite a pin, a criterion or the Stakes were ignored"]);
    const task = stateOf(run).tasks[0];
    assert.equal(task.status, "done");
    assert.equal(task.repros, undefined);
    assert.equal(task.repro_notes.length, 1);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    // a later review of the same task sees the note as a fact. The PARTIAL also keeps a cited reproduction, so the task
    // iterates: a PARTIAL whose every block is a note closes the task done (the notes-only close below).
    const two = await partialQuick("citefacts", cited("R-1", "none", { behaviour: "error text could name the field" }) + cited("R-2", 'P-1.1 — "a skipped pin and a pin passing twice"', { file: "tests/other.test.mjs" }), { plan: CITE_PLAN, create: { repro_citations: true } });
    assert.equal(two.at.rec.accepted_on_notes, undefined, "a kept reproduction keeps the task open");
    const again = await handIterate(two.run, two.repo);
    const at2 = await call("assign_lane_attest", { run_id: two.run.run_id, lane_id: again.lane.lane_id });
    assert.match(fs.readFileSync(at2.prompt_file, "utf8"), /- Note N-1 \(error text could name the field\) is already filed for the operator from an earlier review \(it cites nothing \(CITES: none\)\): it is not a requirement of this task, so do not raise it again/);
    await call("close_impl_run", { run_id: two.run.run_id, outcome: "aborted" });
  });

  await test("notes alone never block: a PARTIAL whose every block is filed as a note closes the task done; one with a kept reproduction does not", async () => {
    const notes = cited("R-1", "none", { behaviour: "error text could name the field" }) + cited("R-2", 'P-1.1 — "it collects every problem and never stops"', { behaviour: "quotes words the pin does not hold", file: "tests/other.test.mjs" });
    const { run, at, laneId } = await partialQuick("notesonly", notes, { plan: CITE_PLAN, create: { repro_citations: true } });
    assert.equal(at.rec.stance, "PARTIAL", "the verdict is kept as the attester gave it");
    assert.deepEqual(at.rec.repros.stored, []);
    assert.deepEqual(at.rec.accepted_on_notes, ["N-1", "N-2"]);
    assert.equal(at.rec.lane_status, "done");
    assert.equal(at.rec.task_status, "done");
    assert.equal(at.rec.next, "done");
    const st = stateOf(run);
    assert.equal(st.tasks[0].status, "done");
    assert.deepEqual(st.lanes.find((l) => l.id === laneId).attest.accepted_on_notes, ["N-1", "N-2"]);
    assert.deepEqual(st.tasks[0].repro_notes.map((n) => n.id), ["N-1", "N-2"], "the notes stay filed for the operator");
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    // a kept reproduction is a cited defect: the lane iterates as before
    const mixed = await partialQuick("notesmixed", cited("R-1", 'P-1.1 — "a skipped pin and a pin passing twice"') + cited("R-2", "none", { behaviour: "error text could name the field", file: "tests/other.test.mjs" }), { plan: CITE_PLAN, create: { repro_citations: true } });
    assert.equal(mixed.at.rec.accepted_on_notes, undefined);
    assert.notEqual(mixed.at.rec.task_status, "done");
    await call("close_impl_run", { run_id: mixed.run.run_id, outcome: "aborted" });
    // a PARTIAL with no block at all names a defect without a reproduction: it still blocks
    const bare = await partialQuick("notesbare", "", { plan: CITE_PLAN, create: { repro_citations: true } });
    assert.equal(bare.at.rec.accepted_on_notes, undefined);
    assert.notEqual(bare.at.rec.task_status, "done");
    await call("close_impl_run", { run_id: bare.run.run_id, outcome: "aborted" });
  });

  await test("citations off, or a run from before them: every valid block is a check and the prompt is the old one", async () => {
    assert.match(await refused("create_impl_run", { plan_path: path.join(root, "cite.plan.md"), repo: path.join(root, "cite"), path_env: process.env.PATH, repro_citations: "yes" }), /repro_citations must be a boolean/);
    const off = await partialQuick("citeoff", block("R-1"), { plan: CITE_PLAN });
    assert.equal(off.run.repro_cite, false);
    assert.ok(!off.at.prompt.includes("CITES"), "no CITES line is asked for");
    assert.deepEqual(off.at.rec.repros.stored.map((r) => r.id), ["R-1"]);
    assert.equal(off.at.rec.repros.filed, undefined);
    assert.deepEqual(stateOf(off.run).stakes, []);
    await call("close_impl_run", { run_id: off.run.run_id, outcome: "aborted" });
    // a tracker written before the change has no repro_cite at all
    const { run, repo } = await mk("citeold", { plan: CITE_PLAN, create: { repro_citations: true } });
    const it1 = await handIterate(run, repo, { route: true });
    const st = stateOf(run); delete st.repro_cite; delete st.stakes; write(run.state_file, st);
    const at = await attest(run, it1.lane.lane_id, `${block("R-1")}${verdict("PARTIAL")}`);
    assert.ok(!at.prompt.includes("CITES"));
    assert.deepEqual(at.rec.repros.stored.map((r) => r.id), ["R-1"]);
    await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
    // handoff off turns citations off with it
    const none = await mk("citenohandoff", { plan: CITE_PLAN, create: { repro_handoff: false, repro_citations: true } });
    assert.equal(none.run.repro_cite, false);
    await call("close_impl_run", { run_id: none.run.run_id, outcome: "aborted" });
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

// the report is written when the run is closed
async function closeReport(run) {
  await call("close_impl_run", { run_id: run.run_id, outcome: "aborted" });
  const st = read(run.state_file);
  return fs.readFileSync(st.layout >= 3 ? path.join(st.state_root, "report.md") : path.join(st.repo, ".spec-ralph", "report.md"), "utf8");
}
