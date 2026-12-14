import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { block, reproCode } from "./helpers/repro-build.mjs";
import { tmpRoot, makeRepo, createNewRulesBuild, drivers, read, write, receiptsOf } from "./helpers/realign.mjs";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";
import { REPRO_PROMPT, reproPrompt, reproCitePrompt, reproStakesPrompt, reproFactLines, registerImplTools } from "../server/impl.mjs";
import { openRisks } from "../server/repro-container.mjs";
import { cmdProblem } from "../server/repro-evidence.mjs";

const stateDir = process.env.REVIEW_TRACKER_STATE_DIR;
const STAKE = "A build must never stay blocked by reviewer findings that no container run can confirm";
const STAKES_CITE = 'CITES: STAKES — "never stay blocked by reviewer findings"\n';
const CMD_LINE = "CMD: <full command that runs only this file, from the repo root: copy the runner invocation from the step's own check commands and put this file in place of theirs>";
const LEGACY_START_RULE = "- CMD must start the same way the step's own check commands do, run from the repo root. A command whose program cannot start (exit 126 or 127) is dropped with its test.";
const WRAPPER_RULE = /^- CMD must start the same way the step's own check commands do, run from the repo root, except when they go through a repository wrapper script/;
const DIRECT_RULE = /^- Run the one file with the test runner directly, as a single-file command/;
const HINT = "runs the test runner itself on that one file";
const sha = (x) => crypto.createHash("sha256").update(JSON.stringify(x)).digest("hex");

const planText = (stakes) => "# Fixture\n> Status: APPROVED by user on 2026-12-03\n\n" +
  (stakes ? `## Stakes\n\n- ${STAKE}\n\n` : "") +
  "## Steps\n\n### Step 1. Correct value\nDepends on: none\nFiles: ~src/f.mjs~\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] ~test -f src/f.mjs~ |\n".replaceAll("~", "\x60");

async function build(t, { params = {}, stakes = false } = {}) {
  const root = tmpRoot("mic-build-");
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const dock = installVmapDocker(root, {});
  t.after(() => {
    dock.restore();
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const { tools } = await import("../server/review-tracker.mjs");
  const d = drivers(tools);
  const repo = makeRepo(root, "repo", { stateDir, files: { "src/f.mjs": "export const value = 1;\n", "tests/existing.test.mjs": reproCode(1) } });
  const plan = path.join(root, "plan.md");
  write(plan, planText(stakes));
  const run = await createNewRulesBuild(tools, root, { repo, plan, plan_opts: { steps: 1 }, params: { repro_citations: false, monotonic_gate: true, ...params } });
  const args = { run_id: run.run_id };
  const state = () => read(run.state_file);
  const edit = (fn) => { const st = state(); fn(st); write(run.state_file, st); };
  await d.call("route_wave", { ...args, candidates: [{ task_id: "T-1" }] });
  const first = await d.iterate(run, "T-1", "echo '// first iteration' >> src/f.mjs");
  const laneId = first.lane.lane_id;
  const assign = () => d.call("assign_lane_attest", { ...args, lane_id: laneId });
  const record = () => d.call("record_lane_attest", { ...args, lane_id: laneId });
  const attest = async (body, stance = "PARTIAL") => {
    const at = await assign();
    write(at.output_file, body + `ATTEST T-1: ${stance} — fixture finding\n`);
    return { at, prompt: fs.readFileSync(at.prompt_file, "utf8"), result: await record() };
  };
  return {
    root, dock, d, run, args, state, edit, laneId, assign, record, attest,
    task: () => state().tasks[0],
    lane: () => state().lanes.find((l) => l.id === laneId),
    reps: () => state().tasks[0].repros ?? [],
    iterate: (cmd = "echo '// next iteration' >> src/f.mjs") => d.iterate(run, "T-1", cmd),
  };
}

const earlierIds = (prompt) => [...prompt.matchAll(/^- (L-\d+#\d+) (?:PARTIAL|NOT-FIXED)/gm)].map((m) => m[1]);
const priorLines = (ids, verdict = () => "FIXED") => ids.map((id, i) => [id, verdict(id, i)]).filter(([, v]) => v).map(([id, v]) => `PRIOR ${id}: ${v} — checked\n`).join("");

// A PARTIAL, a second iteration, then a second PARTIAL that answers the earlier finding(s): the flow every convergence
// needs (one PARTIAL alone has no earlier finding answered FIXED).
async function second(t, { params, stakes, firstBody = "", next, control, before, body = "", stance = "PARTIAL", prior } = {}) {
  const h = await build(t, { params, stakes });
  const one = await h.attest(firstBody);
  assert.equal(one.result.lane_status, "checking");
  await h.iterate(next);
  if (control) h.dock.setControl(control);
  if (before) await before(h);
  const at = await h.assign();
  const prompt = fs.readFileSync(at.prompt_file, "utf8");
  const ids = earlierIds(prompt);
  write(at.output_file, body + priorLines(ids, prior) + `ATTEST T-1: ${stance} — fixture finding\n`);
  const result = await h.record();
  return { h, result, prompt, ids, first: one };
}

function assertConverged(h, result) {
  assert.equal(result.lane_status, "done");
  assert.equal(result.task_status, "done");
  assert.equal(result.accepted_on_unconfirmed, true);
  assert.ok(result.accepted_on_notes.length > 0);
  const task = h.task();
  assert.equal(task.status, "done");
  assert.equal(task.accepted_on_unconfirmed, true);
  const notes = new Set((task.repro_notes ?? []).map((n) => n.id));
  for (const id of result.accepted_on_notes) assert.ok(notes.has(id), id);
}
function assertOpen(h, result) {
  assert.ok(["checking", "returned"].includes(result.lane_status), result.lane_status);
  assert.notEqual(h.task().status, "done");
  assert.equal(h.task().accepted_on_unconfirmed, undefined);
  assert.equal(h.lane().attest.accepted_on_unconfirmed, undefined);
  assert.equal(result.accepted_on_unconfirmed, undefined);
}

const nodeWhen = (id = "R-1") => `--test-reporter=tap tests/${id}.test.mjs`;
const PYTEST = "python -m pytest tests/test_repro.py";
const pyBlock = (cmd = PYTEST) => block("R-1", { file: "tests/test_repro.py", command: cmd, code: "def test_value():\n    assert False\n" });
const nodeReport = (entry, tail) => `TAP version 13\n# Subtest: fixture\n${entry}\n1..1\n# tests 1\n${tail}\n`;
const failing = (type, extra = "") => nodeReport(`not ok 1 - fixture\n  ---\n  duration_ms: 100\n  type: 'test'\n  failureType: '${type}'\n  error: 'fixture'\n  code: 'ERR_TEST_FAILURE'\n  ...`, `# pass 0\n# fail 0\n${extra}`);
const CLEAN_TODO = nodeReport("ok 1 - fixture # TODO\n  ---\n  duration_ms: 0.5\n  type: 'test'\n  ...", "# pass 0\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 1");
const shortTimeout = (h) => h.edit((st) => { st.check_timeout_sec = 2; });
const SLOW = 'import test from "node:test";\ntest("slow", async () => { await new Promise((r) => setTimeout(r, 6000)); });\n';
const commandShape = block("R-1", { command: "env -u NODE_TEST_CONTEXT node --test --test-reporter=tap tests/R-1.test.mjs tests/existing.test.mjs" });

// ---------- P-1.1 unflagged shapes ----------

test("P-1.1 unflagged prompts and fact lines are byte-identical to the legacy ones", () => {
  const contract = [{ id: "AC-1", kind: "ac", texts: ["the value is two"] }, { id: "P-1.1", kind: "pin", texts: ["value is two"] }, { id: "STAKES", kind: "stakes", texts: ["builds never block forever"] }];
  const task = { repros: [
    { id: "R-1", behaviour: "b", status: "rejected", cmd: "node --test a.test.mjs", reject_reason: "passed" },
    { id: "R-2", behaviour: "c", status: "unresolved", cmd: "npm test", unresolved_reason: "x", unresolved_kind: "command_shape" },
    { id: "R-3", behaviour: "v", status: "verified", file: "t.test.mjs", by: "codex", reviewed_sha: "abc", last_run: { head_sha: "h", passed: true } },
  ], repro_notes: [{ id: "N-1", behaviour: "n", why: "w" }] };
  assert.equal(sha(REPRO_PROMPT), "bf3d7c3f709f31605204cca8549b080f1f92de3e9564e0cc395f58bfd2af2686");
  assert.equal(reproPrompt(), REPRO_PROMPT);
  assert.equal(reproPrompt({ monotonicGate: false }), REPRO_PROMPT);
  assert.equal(sha(reproCitePrompt(contract)), "23fb7ede9f04eaa356a334c3ec10ffe75e05afe7556ec49c9c27421f88755746");
  assert.equal(sha(reproCitePrompt(contract, { monotonicGate: false })), "23fb7ede9f04eaa356a334c3ec10ffe75e05afe7556ec49c9c27421f88755746");
  assert.equal(sha(reproStakesPrompt(["builds never block forever"])), "79431c59c0b5e1a03d1a793d052c0f36b7cca7ceda2bfebbfb5186d76876f0cc");
  assert.equal(sha(reproStakesPrompt([])), "3e2589f09e219d13c05fa46d2a082a7cca25298588514eba7cc49796b8581246");
  assert.equal(sha(reproFactLines(task, { last_head_sha: "h" })), "84b0148eda86808e286e4e1800571e4506dc487969d00001e5d4625474f39b27");
  assert.equal(sha(reproFactLines(task, { last_head_sha: "h" }, { monotonicGate: false })), "84b0148eda86808e286e4e1800571e4506dc487969d00001e5d4625474f39b27");
});

test("P-1.1 an unflagged container build stores no unresolved_kind, cites_stakes or blocked_convergence and never closes unconfirmed", async (t) => {
  const { h, result } = await second(t, { params: { monotonic_gate: undefined }, body: block("R-1", { command: "env -u NODE_TEST_CONTEXT node --test --test-reporter=tap tests/R-1.test.mjs tests/existing.test.mjs", suffix: STAKES_CITE }) });
  assert.equal(h.state().monotonic_gate, undefined);
  const [rep] = h.reps();
  assert.equal(rep.status, "unresolved");
  assert.equal(Object.hasOwn(rep, "unresolved_kind"), false);
  assert.equal(Object.hasOwn(rep, "cites_stakes"), false);
  assert.equal(Object.hasOwn(rep, "cites"), false);
  assert.equal(Object.hasOwn(rep, "converged_note_id"), false);
  assert.deepEqual(Object.keys(h.lane().attest.repros).sort(), ["notes", "stored"]);
  assert.deepEqual(Object.keys(rep), ["id", "from_lane", "from_iter", "reviewed_sha", "by", "behaviour", "file", "cmd", "content_sha256", "content_file", "status", "proposed_at", "runs", "unresolved_reason"]);
  assert.deepEqual(rep.runs.map((r) => Object.keys(r)), [["id", "evidence_id", "receipt_sha256", "oracle_sha256", "heads", "attempt", "phase", "class", "reason"]]);
  assert.deepEqual(h.lane().attest.repros, { stored: ["R-1"], notes: [] });
  assert.deepEqual(Object.keys(h.lane().history.at(-1)), ["attest", "by", "ts", "snapshot", "reviewed_iter", "summary", "output_file", "execution", "finished_at", "prior", "repros"]);
  assert.deepEqual(Object.keys(h.task()), ["id", "title", "plan_step", "step_text", "names_text", "files", "depends_on", "ac_refs", "local_checks", "attest_only", "status", "source", "history", "exec_runs", "attest_runs", "repros"]);
  assertOpen(h, result);
  assert.ok(!/could not be confirmed or refuted/.test(fs.readFileSync((await h.state()).lanes[0].attest.prompt_file, "utf8")));
});

// ---------- P-7.1 prompts ----------

test("P-7.1 flagged plain, cite and stakes prompts keep the CMD line and qualify the start rule for wrapper scripts", () => {
  const contract = [{ id: "AC-1", kind: "ac", texts: ["the value is two"] }, { id: "STAKES", kind: "stakes", texts: ["builds never block forever"] }];
  const prompts = {
    plain: reproPrompt({ monotonicGate: true }),
    cite: reproCitePrompt(contract, { monotonicGate: true }),
    stakes: reproStakesPrompt(["builds never block forever"], { monotonicGate: true }),
    stakesEmpty: reproStakesPrompt([], { monotonicGate: true }),
  };
  for (const [name, lines] of Object.entries(prompts)) {
    assert.equal(lines.filter((l) => l === CMD_LINE).length, 1, name);
    assert.equal(lines.includes(LEGACY_START_RULE), false, name);
    assert.equal(lines.filter((l) => WRAPPER_RULE.test(l)).length, 1, name);
    const direct = lines.filter((l) => DIRECT_RULE.test(l));
    assert.equal(direct.length, 1, name);
    assert.doesNotMatch(lines.join("\n"), /\bPATH\b/, name);
    assert.ok(lines.includes("Reproductions are optional: a verdict without them is recorded as it is."), name);
    assert.ok(lines.indexOf(direct[0]) > lines.indexOf(CMD_LINE), name);
  }
  assert.equal(prompts.cite[0], "## Reproductions and notes");
  assert.ok(prompts.cite.includes("### What a reproduction of this task may cite"));
  assert.ok(prompts.stakes.includes("- STAKES: builds never block forever"));
  assert.equal(REPRO_PROMPT.includes(LEGACY_START_RULE), true);
  assert.equal(REPRO_PROMPT.some((l) => DIRECT_RULE.test(l)), false);
});

test("P-7.1 every single-file command a flagged prompt shows names its file and nothing else", () => {
  const contract = [{ id: "AC-1", kind: "ac", texts: ["the value is two"] }];
  for (const lines of [reproPrompt({ monotonicGate: true }), reproCitePrompt(contract, { monotonicGate: true }), reproStakesPrompt(["x"], { monotonicGate: true })]) {
    const examples = lines.filter((l) => DIRECT_RULE.test(l)).flatMap((l) => [...l.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
    assert.ok(examples.length > 0);
    for (const cmd of examples) {
      const oracle = cmd.split(/\s+/).find((tok) => /\//.test(tok));
      assert.ok(oracle, cmd);
      assert.equal(cmdProblem(cmd, oracle, { isTest: (tok) => tok !== oracle && /[._]test|test_/.test(tok), exists: (tok) => tok.includes("/") && tok !== oracle }), null, cmd);
    }
  }
});

test("P-7.1 the assigned attester prompt of a flagged build carries the wrapper rule; an unflagged one the legacy rule", async (t) => {
  const flagged = await build(t);
  const a = await flagged.assign();
  const fp = fs.readFileSync(a.prompt_file, "utf8").split("\n");
  assert.ok(fp.includes(CMD_LINE));
  assert.ok(fp.some((l) => WRAPPER_RULE.test(l)) && fp.some((l) => DIRECT_RULE.test(l)));
  assert.equal(fp.includes(LEGACY_START_RULE), false);
  const plain = await build(t, { params: { monotonic_gate: undefined } });
  const p = fs.readFileSync((await plain.assign()).prompt_file, "utf8").split("\n");
  assert.ok(p.includes(CMD_LINE) && p.includes(LEGACY_START_RULE));
  assert.equal(p.some((l) => WRAPPER_RULE.test(l) || DIRECT_RULE.test(l)), false);
});

// ---------- P-7.3 harness facts ----------

const factsSection = (prompt) => prompt.slice(prompt.indexOf("## Harness facts"), prompt.indexOf("\n## ", prompt.indexOf("## Harness facts") + 3));
async function factsAfter(t, firstBody, { params, control, before } = {}) {
  const h = await build(t, { params });
  if (control) h.dock.setControl(control);
  if (before) before(h);
  await h.attest(firstBody);
  h.dock.setControl({});
  await h.iterate();
  const at = await h.assign();
  return { h, facts: factsSection(fs.readFileSync(at.prompt_file, "utf8")) };
}

test("P-7.3 a command_shape unresolved reproduction renders its reason, command and the direct-runner hint", async (t) => {
  const { h, facts } = await factsAfter(t, commandShape);
  const [rep] = h.reps();
  assert.equal(rep.unresolved_kind, "command_shape");
  const line = facts.split("\n").find((l) => l.startsWith("- Reproduction R-1"));
  assert.ok(line, facts);
  assert.ok(line.includes(rep.unresolved_reason));
  assert.ok(line.includes("tests/R-1.test.mjs tests/existing.test.mjs"));
  assert.ok(line.includes(HINT));
});

test("P-7.3 a test_shape unresolved reproduction renders its reason and command without the hint", async (t) => {
  const { h, facts } = await factsAfter(t, pyBlock(), { control: { exec: [{ when: "pytest tests/test_repro.py", status: 5, stdout: "no tests ran in 0.01s\n" }] } });
  const [rep] = h.reps();
  assert.equal(rep.unresolved_kind, "test_shape");
  const line = facts.split("\n").find((l) => l.startsWith("- Reproduction R-1"));
  assert.ok(line.includes(rep.unresolved_reason) && line.includes(PYTEST));
  assert.ok(!line.includes(HINT));
});

test("P-7.3 an infra unresolved reproduction (a timeout) renders its reason and command without the hint", async (t) => {
  const { h, facts } = await factsAfter(t, block("R-1", { code: SLOW }), { before: shortTimeout });
  const [rep] = h.reps();
  assert.equal(rep.status, "unresolved");
  assert.equal(rep.unresolved_kind, "infra");
  const line = facts.split("\n").find((l) => l.startsWith("- Reproduction R-1"));
  assert.ok(line.includes(rep.unresolved_reason) && line.includes("tests/R-1.test.mjs"));
  assert.ok(!line.includes(HINT));
});

test("P-7.3 an unflagged build renders no line for an unresolved reproduction", async (t) => {
  const { h, facts } = await factsAfter(t, commandShape, { params: { monotonic_gate: undefined } });
  assert.equal(h.reps()[0].status, "unresolved");
  assert.ok(facts.includes("## Harness facts"));
  assert.ok(!facts.includes("Reproduction R-1"));
});

// ---------- P-8.2 convergence on an unconfirmed PARTIAL ----------

const FIX = "printf '%s\\n' 'export const value = 2;' > src/f.mjs";
const nodeRule = (rule) => ({ exec: [{ when: nodeWhen(), ...rule }] });
const pyRule = (rule) => ({ exec: [{ when: "pytest tests/test_repro.py", ...rule }] });
const injectFlag = (h) => h.edit((st) => {
  const lane = st.lanes.find((l) => l.id === h.laneId);
  lane.facts ??= {};
  lane.facts.integrity_flags = { likely_weakened: [{ file: "tests/existing.test.mjs", why: "an assertion was loosened", source: "heuristic" }], test_disabled: [], unclear: [] };
});
const olderFindings = (count) => (h) => h.edit((st) => {
  const lane = st.lanes.find((l) => l.id === h.laneId);
  lane.history.unshift(...Array.from({ length: count }, (_, i) => ({
    attest: "PARTIAL", by: "codex", ts: `2026-01-0${i + 1}T00:00:00.000Z`, snapshot: "f".repeat(40), reviewed_iter: 101 + i, summary: `older finding ${i + 1}`,
  })));
});
const nonReproReceipts = (h) => receiptsOf(stateDir, h.run.run_id).filter((r) => !String(r.claim).startsWith("repro:"));
const receiptFile = (h, id) => path.join(stateDir, "orbstack", h.run.run_id, `${id}.json`);
const dropRuntimeReceipts = (h) => { for (const r of nonReproReceipts(h)) fs.rmSync(receiptFile(h, r.evidence_id)); };
const moveRuntimeReceipts = (h) => {
  for (const r of nonReproReceipts(h)) write(receiptFile(h, r.evidence_id), { ...r, source: { ...r.source, heads: { ".": "0".repeat(40) } } });
};
const citeNone = block("R-1", { suffix: "CITES: none\n", command: "env -u NODE_TEST_CONTEXT node --test --test-reporter=tap tests/R-1.test.mjs tests/existing.test.mjs" });

test("P-8.2 a refuted-only PARTIAL closes done with a summary note recording the evidence", async (t) => {
  const { h, result } = await second(t, { body: block("R-1", { code: reproCode(1) }) });
  assert.equal(h.reps()[0].status, "rejected");
  assertConverged(h, result);
  const [note] = h.task().repro_notes;
  assert.deepEqual(result.accepted_on_notes, [note.id]);
  assert.equal(note.evidence, "fixture finding");
  assert.equal(h.lane().attest.accepted_on_unconfirmed, true);
});

test("P-8.2 a command_shape PARTIAL closes done, files the reproduction as a note and leaves it out of openRisks", async (t) => {
  const { h, result } = await second(t, { body: commandShape });
  const [rep] = h.reps();
  assert.equal(rep.unresolved_kind, "command_shape");
  assertConverged(h, result);
  assert.equal(rep.converged_note_id, result.accepted_on_notes[0]);
  assert.equal(h.task().repro_notes.find((n) => n.id === rep.converged_note_id).from_repro, rep.id);
  const risks = openRisks(h.state());
  assert.equal(risks.some((r) => r.kind === "unresolved" && r.id === rep.id), false);
  assert.equal(risks.filter((r) => r.kind === "not_kept" && r.id === rep.converged_note_id).length, 1);
});

test("P-8.2 a clean all-TODO Node report (test_shape) closes done", async (t) => {
  const { h, result } = await second(t, { body: block("R-1"), control: nodeRule({ status: 0, stdout: CLEAN_TODO, report: CLEAN_TODO }) });
  assert.equal(h.reps()[0].unresolved_kind, "test_shape");
  assertConverged(h, result);
});

test("P-8.2 pytest exit 5 through OrbStack and runSet is test_shape, not a report read error, and closes done", async (t) => {
  const { h, result } = await second(t, { body: pyBlock(), control: pyRule({ status: 5, stdout: "no tests ran in 0.01s\n" }) });
  const [rep] = h.reps();
  assert.equal(rep.status, "unresolved");
  assert.equal(rep.unresolved_kind, "test_shape");
  assert.equal(read(receiptFile(h, rep.runs.at(-1).evidence_id)).repro.unresolved_kind, "test_shape");
  assertConverged(h, result);
});

test("P-8.2 a zero-reproduction PARTIAL closes done with a summary note and stamps an earlier command_shape reproduction", async (t) => {
  const { h, result } = await second(t, { firstBody: commandShape });
  const [rep] = h.reps();
  assert.equal(rep.unresolved_kind, "command_shape");
  assertConverged(h, result);
  assert.ok(rep.converged_note_id);
  const summary = h.task().repro_notes.find((n) => !n.from_repro);
  assert.equal(summary.evidence, "fixture finding");
  assert.deepEqual(new Set(result.accepted_on_notes), new Set([rep.converged_note_id, summary.id]));
});

test("P-8.2 a 9-review streak whose 8 earlier findings are all answered FIXED closes done", async (t) => {
  const { h, result, ids } = await second(t, { body: commandShape, before: olderFindings(7) });
  assert.equal(ids.length, 8);
  assertConverged(h, result);
});

test("P-8.2 replan_after 0 still asks for PRIOR lines and closes done once they say FIXED", async (t) => {
  const { h, result, ids } = await second(t, { params: { replan_after: 0 }, body: commandShape });
  assert.deepEqual(ids, `${h.laneId}#1`.split(" "));
  assertConverged(h, result);
});

test("P-8.2 a verified reproduction that passes on the current head does not hold the close", async (t) => {
  const { h, result } = await second(t, { firstBody: block("R-1"), next: FIX });
  assert.equal(h.reps()[0].status, "verified");
  assertConverged(h, result);
});

test("P-8.2 an integrity flag answered OK does not hold the close", async (t) => {
  const { h, result } = await second(t, { body: commandShape + "FLAG J-1: OK — the step asks for it\n", before: injectFlag });
  assertConverged(h, result);
});

test("P-8.2 a notes-only PARTIAL with every earlier finding FIXED closes done on its notes", async (t) => {
  const { h, result } = await second(t, { params: { repro_citations: true }, body: citeNone });
  assert.equal(result.lane_status, "done");
  assert.equal(h.task().status, "done");
  assert.ok(result.accepted_on_notes.length > 0);
  assert.equal(h.task().accepted_on_unconfirmed, undefined);
});

// ---------- P-8.3 every guardrail keeps the task open ----------

const infraCases = {
  "a timeout": { body: block("R-1", { code: SLOW }), before: shortTimeout },
  "an internal Node testTimeoutFailure": { body: block("R-1"), control: nodeRule({ status: 1, stdout: failing("testTimeoutFailure", "# cancelled 1"), report: failing("testTimeoutFailure", "# cancelled 1") }) },
  "a cancelled Node test": { body: block("R-1"), control: nodeRule({ status: 1, stdout: failing("cancelledByParent", "# cancelled 1"), report: failing("cancelledByParent", "# cancelled 1") }) },
  "a Node hookFailed": { body: block("R-1"), control: nodeRule({ status: 1, stdout: failing("hookFailed"), report: failing("hookFailed") }) },
  "an incomplete Node TAP report": { body: block("R-1"), control: nodeRule({ status: 0, stdout: "TAP version 13\n1..1\n", report: "TAP version 13\n1..1\n" }) },
  "exit 127": { body: block("R-1"), control: nodeRule({ status: 127, stderr: "sh: 1: node: not found\n" }) },
  "a missing pytest": { body: pyBlock(), control: pyRule({ status: 1, stdout: "/usr/bin/python: No module named pytest\n" }) },
  "a missing module": { body: block("R-1"), control: nodeRule({ status: 1, stdout: "Error: Cannot find module 'left-pad'\n" }) },
  "a deployment failure": { body: block("R-1"), control: { fail: { up: { stderr: "fixture unavailable" } } } },
  "a report read error": { body: block("R-1"), control: { exec: [{ when: "cat --", status: 1, stderr: "cat: /tmp/report.tap: Not a directory\n" }, { when: nodeWhen(), status: 0, stdout: CLEAN_TODO, report: CLEAN_TODO }] } },
  "EACCES with exit 1": { body: block("R-1"), control: nodeRule({ status: 1, stdout: "Error: EACCES: permission denied, open '/app/out'\n" }) },
  "EACCES with # tests 0": { body: block("R-1"), control: nodeRule({ status: 1, stdout: "Error: EACCES: permission denied, open '/app/out'\n# tests 0\n", report: CLEAN_TODO }) },
  "a parsed Node report with a wrapper": { body: block("R-1"), control: nodeRule({ status: 1, stdout: "", report: "TAP version 13\nnot ok 1 - /app/tests/R-1.test.mjs\n  ---\n  duration_ms: 3.1\n  type: 'file'\n  error: 'boom'\n  ...\n1..1\n" }) },
  "a non-Node mismatch with exit 1": { body: pyBlock(), control: pyRule({ status: 1, stdout: "1 passed in 0.01s\n" }) },
  "a missing Node report": { body: block("R-1"), control: nodeRule({ status: 1, stdout: "something odd happened\n" }) },
  "test file not found": { body: pyBlock(), control: pyRule({ status: 4, stdout: "ERROR: file or directory not found: tests/test_repro.py\n" }) },
};
for (const [name, scenario] of Object.entries(infraCases)) {
  test(`P-8.3 an infra reproduction (${name}) keeps the task open`, async (t) => {
    const { h, result } = await second(t, scenario);
    const [rep] = h.reps();
    assert.equal(rep.status, "unresolved");
    assert.equal(rep.unresolved_kind, "infra");
    assertOpen(h, result);
    assert.equal(rep.converged_note_id, undefined);
  });
}

function stakesShapeBody() { return block("R-1", { suffix: STAKES_CITE, command: "env -u NODE_TEST_CONTEXT node --test --test-reporter=tap tests/R-1.test.mjs tests/existing.test.mjs" }); }
const stakesShape = block("R-1", { suffix: STAKES_CITE, command: "env -u NODE_TEST_CONTEXT node --test --test-reporter=tap tests/R-1.test.mjs tests/existing.test.mjs" });
const stakesCases = {
  "with repro_citations false": {},
  "on a task with an acceptance criterion": { params: { repro_citations: true }, stakes: true },
  "on a task with no acceptance criterion": { params: { repro_citations: true }, stakes: true, before: (h) => h.edit((st) => { st.tasks[0].ac_refs = []; st.tasks[0].delivers_acs = []; }) },
};
for (const [name, scenario] of Object.entries(stakesCases)) {
  test(`P-8.3 an unresolved reproduction that cites STAKES ${name} keeps the task open`, async (t) => {
    const { h, result } = await second(t, { ...scenario, body: stakesShape });
    const [rep] = h.reps();
    assert.equal(rep.status, "unresolved");
    assert.equal(rep.unresolved_kind, "command_shape");
    assert.equal(rep.cites_stakes, true);
    assert.match(rep.cites, /^STAKES/);
    assertOpen(h, result);
  });
}

test("P-8.3 a STAKES block filed as a note before storage blocks convergence", async (t) => {
  const body = block("R-1", { suffix: 'CITES: STAKES — "words that stand nowhere in the plan at all"\n' });
  const { h, result } = await second(t, { params: { repro_citations: true }, stakes: true, body });
  assert.deepEqual(h.reps(), []);
  assert.equal(h.lane().attest.repros.blocked_convergence[0].attester_id, "R-1");
  assertOpen(h, result);
});

test("P-8.3 a reproduction whose file could not be saved blocks convergence", async (t) => {
  const original = fs.writeFileSync;
  const { h, result } = await second(t, { body: commandShape, before: (hh) => {
    const real = hh.record;
    hh.record = async () => {
      const mock = t.mock.method(fs, "writeFileSync", (file, ...rest) => {
        if (/[\\/]repros[\\/]T-1[\\/]R-1-[^\\/]+\.src$/.test(String(file))) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
        return original.call(fs, file, ...rest);
      });
      try { return await real(); } finally { mock.mock.restore(); }
    };
  } });
  assert.deepEqual(h.reps(), []);
  assert.match(h.lane().attest.repros.blocked_convergence[0].why, /EIO/);
  assertOpen(h, result);
});

const priorCases = {
  "finding #1 of 9 unanswered": { before: olderFindings(7), prior: (id, i) => (i === 0 ? null : "FIXED"), count: 8 },
  "the immediately preceding finding unanswered": { before: olderFindings(7), prior: (id, i) => (i === 7 ? null : "FIXED"), count: 8 },
  "an earlier finding STILL-BROKEN": { prior: () => "STILL-BROKEN", count: 1 },
  "an earlier finding NOT-CHECKED": { prior: () => "NOT-CHECKED", count: 1 },
};
for (const [name, { count, ...scenario }] of Object.entries(priorCases)) {
  test(`P-8.3 ${name} keeps the task open`, async (t) => {
    const { h, result, ids } = await second(t, { ...scenario, body: commandShape });
    assert.equal(ids.length, count);
    assert.equal(h.reps()[0].unresolved_kind, "command_shape");
    assertOpen(h, result);
  });
}

test("P-8.3 a malformed block keeps the task open", async (t) => {
  const { h, result } = await second(t, { body: commandShape + "REPRO R-2: a block with no command or file body\nFILE: tests/R-2.test.mjs\n" });
  assert.ok(h.lane().attest.repros.malformed.length > 0);
  assertOpen(h, result);
});

test("P-8.3 a FIXED verdict contradicted by a PROBLEM flag keeps the task open", async (t) => {
  const { h, result } = await second(t, { stance: "FIXED", body: "FLAG J-1: PROBLEM — the assertion was loosened\n", before: injectFlag });
  assert.equal(result.stance, "PARTIAL");
  assert.ok(result.contradiction);
  assertOpen(h, result);
});

test("P-8.3 a PARTIAL with a PROBLEM flag keeps the task open", async (t) => {
  const { h, result } = await second(t, { body: commandShape + "FLAG J-1: PROBLEM — the assertion was loosened\n", before: injectFlag });
  assertOpen(h, result);
});

test("P-8.3 an unanswered flag asks for a re-attestation first, then keeps the task open", async (t) => {
  const { h, result } = await second(t, { body: commandShape, before: injectFlag });
  assert.equal(result.needs_reattest, true);
  assert.equal(result.lane_status, "attesting");
  assert.equal(h.lane().status, "attesting");
  assert.notEqual(h.task().status, "done");
  assert.equal(h.task().accepted_on_unconfirmed, undefined);
  const at = await h.assign();
  const ids = earlierIds(fs.readFileSync(at.prompt_file, "utf8"));
  write(at.output_file, priorLines(ids) + "ATTEST T-1: PARTIAL — fixture finding\n");
  const again = await h.record();
  assert.deepEqual(again.unanswered_flags, ["J-1"]);
  assertOpen(h, again);
});

for (const [name, before] of Object.entries({ "missing": dropRuntimeReceipts, "wrong-head": moveRuntimeReceipts })) {
  test(`P-8.3 a ${name} runtime receipt keeps an unconfirmed PARTIAL open without throwing`, async (t) => {
    const { h, result } = await second(t, { body: commandShape, before });
    assert.equal(h.reps()[0].unresolved_kind, "command_shape");
    assertOpen(h, result);
  });
  test(`P-8.3 a ${name} runtime receipt keeps a notes-only PARTIAL open without throwing`, async (t) => {
    const { h, result } = await second(t, { params: { repro_citations: true }, body: citeNone, before });
    assert.ok(h.lane().attest.repros.filed.length > 0);
    assertOpen(h, result);
  });
}

test("P-8.3 a verified reproduction whose fix receipt is gone keeps the task open", async (t) => {
  const { h, result } = await second(t, { firstBody: block("R-1"), next: FIX, before: (hh) => {
    const fix = hh.reps()[0].runs.findLast((r) => r.phase === "fix");
    assert.equal(fix.class, "passed");
    fs.rmSync(receiptFile(hh, fix.evidence_id));
  } });
  assertOpen(h, result);
});

async function recordInMemory(t, carried, output) {
  const outputFile = "/virtual/attest.out.md";
  const task = { id: "T-1", status: "assigned", local_checks: [], ac_refs: ["AC-1"], history: [], repros: [{ id: "R-1", status: "unresolved", ...carried }] };
  const lane = {
    id: "L-1", task_id: "T-1", wave: 1, executor: "claude", status: "attesting", iterations: 2, worktree: "/virtual/worktree", last_head_sha: "b",
    history: [{ attest: "PARTIAL", reviewed_iter: 1, ts: "2026-01-01T00:00:00Z" }, { iter: 2, head_sha: "b" }],
    attest: { lane: "codex", snapshot: "b", iteration: 2, flags: [], output_file: outputFile },
  };
  const state = {
    handover: 1, rules: 2, runtime: {}, proof_reasons: { "T-1": "fixture claim exempt" }, repo: "/virtual/repo", monotonic_gate: true, repro_cite: true,
    repro_container: { on: true }, acs: [{ ac: "AC-1" }], tasks: [task], lanes: [lane], wave: 1, waves: [{ n: 1 }], lane_iter_cap: 5,
  };
  let saved;
  const tools = {};
  registerImplTools(tools, {
    ToolError: Error, git() {}, loadRun: () => state, requireOpen() {}, laneBase: (vendor) => vendor, nowIso: () => "2026-01-02T00:00:00Z",
    pushEvent() {}, saveRun: (value) => { saved = structuredClone(value); },
  });
  const readFile = fs.readFileSync.bind(fs);
  t.mock.method(fs, "readFileSync", (file, ...rest) => (file === outputFile ? output : readFile(file, ...rest)));
  t.mock.method(fs, "mkdirSync", () => {});
  t.mock.method(fs, "writeFileSync", () => {});
  const result = await tools.record_lane_attest.run({ run_id: "fixture", lane_id: "L-1" });
  return { result, saved };
}

const answeredFixed = "PRIOR L-1#1: FIXED — repaired\nATTEST T-1: PARTIAL — concern remains\n";
const noteBlock = "REPRO R-2: a follow-up\nFILE: tests/follow-up.test.mjs\nCMD: node --test tests/follow-up.test.mjs\nCITES: none\n```js\nthrow new Error('x');\n```\n\n";
const carriedKinds = {
  infra: { unresolved_kind: "infra" },
  "with no unresolved_kind": {},
  "citing STAKES": { unresolved_kind: "command_shape", cites_stakes: true, cites: 'STAKES — "a production blocker"' },
  proposed: { status: "proposed" },
};
for (const [kind, carried] of Object.entries(carriedKinds)) {
  for (const [branch, output] of Object.entries({ "zero-reproduction": answeredFixed, "notes-only": noteBlock + answeredFixed })) {
    test(`P-8.3 a ${branch} PARTIAL cannot close over an earlier unresolved reproduction ${kind}`, async (t) => {
      const { result, saved } = await recordInMemory(t, carried, output);
      if (branch === "notes-only") assert.deepEqual(saved.lanes[0].attest.repros.filed, ["N-1"]);
      assert.equal(result.lane_status, "checking");
      assert.equal(saved.lanes[0].status, "checking");
      assert.equal(saved.tasks[0].status, "assigned");
      assert.equal(saved.tasks[0].accepted_on_unconfirmed, undefined);
      assert.equal(saved.tasks[0].repros[0].converged_note_id, undefined);
    });
  }
}

test("P-8.2 a notes-only PARTIAL closes over an earlier command_shape reproduction and files it as a note", async (t) => {
  const { result, saved } = await recordInMemory(t, { unresolved_kind: "command_shape" }, noteBlock + answeredFixed);
  assert.equal(result.lane_status, "done");
  assert.equal(saved.tasks[0].status, "done");
  const rep = saved.tasks[0].repros[0];
  assert.ok(rep.converged_note_id);
  assert.deepEqual(saved.lanes[0].attest.accepted_on_notes, ["N-1", rep.converged_note_id]);
  assert.equal(saved.tasks[0].repro_notes.find((n) => n.id === rep.converged_note_id).from_repro, "R-1");
  assert.equal(openRisks(saved).some((r) => r.kind === "unresolved" && r.id === "R-1"), false);
});

test("P-8.2 a zero-reproduction PARTIAL closes over an earlier command_shape reproduction (in-memory control)", async (t) => {
  const { result, saved } = await recordInMemory(t, { unresolved_kind: "command_shape" }, answeredFixed);
  assert.equal(result.lane_status, "done");
  assert.equal(saved.tasks[0].accepted_on_unconfirmed, true);
  assert.ok(saved.tasks[0].repros[0].converged_note_id);
});

for (const [name, firstBody, before] of [
  ["an infra timeout", block("R-1", { code: SLOW }), shortTimeout],
  ["a STAKES-cited command_shape", stakesShapeBody(), null],
]) {
  test(`P-8.3 an earlier ${name} reproduction keeps a later zero-reproduction PARTIAL open`, async (t) => {
    const h = await build(t);
    if (before) before(h);
    assert.equal((await h.attest(firstBody)).result.lane_status, "checking");
    const [rep] = h.reps();
    assert.equal(rep.status, "unresolved");
    await h.iterate();
    const at = await h.assign();
    write(at.output_file, priorLines(earlierIds(fs.readFileSync(at.prompt_file, "utf8"))) + "ATTEST T-1: PARTIAL — fixture finding\n");
    const result = await h.record();
    assertOpen(h, result);
    assert.equal(h.reps()[0].converged_note_id, undefined);
  });
}

const rewriteFixRun = (h, change) => h.edit((st) => {
  const run = st.tasks[0].repros[0].runs.findLast((r) => r.phase === "fix");
  assert.equal(run.class, "passed");
  const receipt = read(receiptFile(h, run.evidence_id));
  change(receipt, run);
  const bytes = JSON.stringify(receipt);
  fs.writeFileSync(receiptFile(h, run.evidence_id), bytes);
  run.receipt_sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
});

test("P-8.3 a verified reproduction whose fix run on the current head failed keeps the task open", async (t) => {
  const { h, result } = await second(t, { firstBody: block("R-1"), next: FIX, before: (hh) => rewriteFixRun(hh, (receipt, run) => {
    receipt.outcome = "confirmed";
    receipt.repro.class = "failed";
    run.class = "failed";
  }) });
  assert.equal(h.reps()[0].status, "verified");
  assertOpen(h, result);
});

test("P-8.3 a verified reproduction whose passing fix run belongs to an earlier attempt keeps the task open", async (t) => {
  const { h, result } = await second(t, { firstBody: block("R-1"), next: FIX, before: (hh) => rewriteFixRun(hh, (receipt, run) => {
    const stale = { ...run.attempt, iter: run.attempt.iter - 1 };
    receipt.repro.attempt = stale;
    run.attempt = stale;
  }) });
  assert.equal(h.reps()[0].status, "verified");
  assertOpen(h, result);
});

test("P-8.3 a newly confirmed reproduction keeps the task open", async (t) => {
  const { h, result } = await second(t, { body: block("R-1") });
  assert.equal(h.reps()[0].status, "verified");
  assertOpen(h, result);
});

test("P-8.3 a NOT-FIXED verdict keeps the task open", async (t) => {
  const { h, result } = await second(t, { stance: "NOT-FIXED", body: commandShape });
  assertOpen(h, result);
});

test("P-8.3 a notes-only PARTIAL with an unanswered earlier finding keeps the task open", async (t) => {
  const { h, result } = await second(t, { params: { repro_citations: true }, body: citeNone, prior: () => null });
  assert.ok(h.lane().attest.repros.filed.length > 0);
  assertOpen(h, result);
});

test("P-8.3 a notes-only NOT-FIXED keeps the task open", async (t) => {
  const { h, result } = await second(t, { params: { repro_citations: true }, stance: "NOT-FIXED", body: citeNone });
  assert.ok(h.lane().attest.repros.filed.length > 0);
  assertOpen(h, result);
});
