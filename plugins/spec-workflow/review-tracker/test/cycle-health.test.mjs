import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { TRACKER_ROOT, initGitRepo, setupTestEnv } from "./helpers/env.mjs";
import { answerProblems, approvedRows, collect, holdOf, keptWithoutAPromise, pruneCalls, readAnswer, renderEvidence, rowsWithRule } from "../bin/cycle-health.mjs";

const env = setupTestEnv("rt-cycle-health-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");

const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const TITLES = ["P-1.1 adds", "adds zero", "adds again", "rounds", "prints"];
const report = (failing = []) => `<testsuites><testsuite name="test/sum.test.ts">${TITLES.map((title) =>
  `<testcase classname="test/sum.test.ts" name="${title}" time="0.5">${failing.includes(title) ? "<failure>expected 2</failure>" : ""}</testcase>`).join("")}</testsuite></testsuites>`;
const nameOf = (title) => `{"name":"test/sum.test.ts"} > test/sum.test.ts | ${title}`;

function build() {
  const repo = path.join(env.root, "repo");
  initGitRepo(repo);
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
  const base = git("rev-parse", "HEAD");
  write(path.join(repo, "src/sum.ts"), "export const sum = 1;\n");
  write(path.join(repo, "src/extra.ts"), "export const extra = 1;\n");
  write(path.join(repo, "test/sum.test.ts"), TITLES.map((title) => `test("${title}")\n`).join(""));
  write(path.join(repo, "test/late-reply.test.ts"), "test('late reply')\n");
  git("add", "-A");
  git("commit", "-qm", "wave 1");
  const head = git("rev-parse", "HEAD");
  const iter = path.join(repo, ".spec-ralph", "abc", "lanes", "L-1", "iter-1");
  const run = (name, failing) => { write(path.join(iter, `${name}.xml`), report(failing)); write(path.join(iter, `${name}.log`), "ran\n"); return path.join(iter, `${name}.log`); };
  const before = run("before");
  const cmd = "npx vitest run test/sum.test.ts";
  const change = (id, failing) => ({ file: "src/sum.ts", line: 1, id, outcome: "caught", failed_tests: failing.slice(0, 5).map(nameOf), runs: [{ cmd, log: run(id, failing) }] });
  write(path.join(iter, "result.json"), JSON.stringify({
    head_sha: head, diff_base: base, checks: [{ ac: "AC-1", cmd, timed_out: false, log: before }], twins: [],
    mutation: { checks: [{ ac: "AC-1", cmd, log: before }], rows: [change("only", ["rounds"]), change("pair", ["adds zero", "adds again"])] },
  }));
  write(path.join(iter, "prompt.md"), "## Test discipline\n");
  write(path.join(iter, "executor.out"), "done\n");
  return { kind: "implement", run_id: "i-1", layout: 2, run8: "abc", repo, base_sha: base, integration_head: head, plan_path: "plan.md", test_paths: [],
    acs: [{ ac: "AC-1", check: { cmd }, pins: [{ id: "P-1.1" }] }], merge_checks: [],
    waves: [{ n: 1, base_sha: base, merge: { result_path: path.join(iter, "none.json") } }],
    tasks: [{ id: "T-1", title: "Sum", files_line: ["src/sum.ts", "test/sum.test.ts"], names_text: "", repros: [{ id: "R-1", file: "test/late-reply.test.ts", status: "verified", behaviour: "a late reply", cites: 'P-1.1 — "adds"', merge: { passed: true } }] }],
    lanes: [{ id: "L-1", task_id: "T-1", wave: 1, merged: true, status: "done", last_head_sha: head, history: [{ iter: 1, head_sha: head, result_path: path.join(iter, "result.json") }, { attest: "FIXED" }] }] };
}

test("the evidence names what a cycle did, the rules hold back tests that something rests on, and the approved rest becomes one task", () => {
  const run = build();
  const e = collect(run, { processes: [{ pid: 7, ppid: 1, age: "06:00:00", command: "node ... x" }] });
  const text = renderEvidence(e);
  for (const flag of ["6 test lines against 2 code lines", "src/extra.ts", 'no "Tests added:" line', "Process 7 lost its parent", "Reviewers' tests to delete"]) assert.ok(text.includes(flag), `${flag}\n${text}`);
  const idOf = Object.fromEntries(e.tests.map(({ id, title }) => [title ?? "file", id]));
  assert.equal(e.tests.length, 6);
  const rows = (verdicts) => readAnswer(Object.entries(verdicts).map(([title, [verdict, reason = "r"]]) => `| ${idOf[title]} | ${verdict} | ${reason} | e |`).join("\n"));
  const others = { "adds zero": ["keep"], "adds again": ["keep"], rounds: ["keep"], prints: ["keep"] };
  assert.deepEqual(answerProblems(e, rows(others)), [], "a test named after a pin needs no row");
  assert.deepEqual(keptWithoutAPromise(e, rows({ ...others, "adds zero": ["keep", "plan step 1"] })), ["adds again", "prints"].map((title) => idOf[title]), "the only catch of a change needs no other reason");

  for (const [verdicts, problem] of [
    [{ "P-1.1 adds": ["remove"] }, /has to stay: named after P-1\.1/],
    [{ rounds: ["remove"] }, /may only be merged or kept: the only test that catches/],
    [{ "adds zero": ["remove"], "adds again": ["remove"] }, /would be caught by no test/],
    [{ rounds: [`merge into ${idOf.prints}`], prints: ["remove"] }, /which does not stay/],
    [{ prints: [`merge into ${idOf.file}`] }, /a reviewer's test, whose text may not change/],
  ]) assert.match(answerProblems(e, rows({ ...others, ...verdicts })).join("\n"), problem);

  const oneWrong = rows({ ...others, rounds: ["remove"], prints: ["remove"] });
  assert.deepEqual(answerProblems(e, approvedRows(oneWrong, { only: [idOf.prints] })), [], "a wrong row that the operator did not approve holds nothing up");
  assert.match(answerProblems(e, approvedRows(oneWrong, { only: [idOf.prints], also: [idOf.rounds] })).join(), /may only be merged or kept/, "the rules hold for the operator's own choice too");

  const [repro] = run.tasks[0].repros;
  const fileOf = (change) => { Object.assign(repro, change); return collect(run, { processes: [] }).tests.find(({ title }) => title === null); };
  for (const [change, why] of [[{ merge: { passed: false } }, /has not landed/], [{ merge: { passed: true }, cites: "P-9.9" }, /no other test covers P-9\.9/]]) {
    assert.equal(holdOf(fileOf(change)).only, "keep");
    assert.match(holdOf(fileOf(change)).why, why);
  }
  assert.deepEqual(rowsWithRule(e).filter(({ verdict }) => verdict === "remove").map(({ id }) => id), [idOf.file], "without an audit the landed reviewer's test alone goes");

  const approved = rowsWithRule(e, rows({ ...others, rounds: [`merge into ${idOf["P-1.1 adds"]}`], prints: ["remove (temporary)"] }));
  assert.deepEqual(answerProblems(e, approved), []);
  const { retire, candidates, receipt_commands } = pruneCalls(e, approved, { decisionRef: "chat", reason: "yes" });
  assert.deepEqual(retire, [{ task_id: "T-1", repro_id: "R-1", reason: "yes", decision_ref: "chat" }]);
  assert.deepEqual([candidates.length, receipt_commands], [1, ["npx vitest run test/sum.test.ts"]]);
  const task = candidates[0].new;
  assert.deepEqual([task.title, task.ac_refs, task.operator_decision], ["Prune 3 tests", [], { decision_ref: "chat", reason: "yes" }]);
  for (const line of ['In `test/sum.test.ts`:\n- merge "rounds" into "P-1.1 adds"\n- remove "prints"', "In `test/late-reply.test.ts`:\n- remove the whole file"]) assert.ok(task.rationale.includes(line), task.rationale);
});

test("a health run hands its lane the audit brief, takes its table without a structured review, and closes", async () => {
  const start = (params) => tools.create_run.run({ name: "health", base_dir: path.join(env.root, "health"), lanes: [{ lane: "codex-health", role: "attack", model: "gpt-6-luna", effort: "high" }], mode: "advisory", skeleton_stage: "health", require_skeleton: true, cycle_cap: 1, ...params });
  await assert.rejects(async () => start({ mode: "adversary", lanes: ["codex-health"] }), /needs mode advisory/);
  const { run_id } = await start();
  const values = { EVIDENCE_PATH: "/e.md", PLAN_PATH: "/p.md", SNAPSHOT: "abc", DIFF_CMD: "git diff" };
  const task = await tools.assign_task.run({ run_id, lane: "codex-health", prompt_values: values });
  for (const part of ["gpt-6-luna", "--effort high"]) assert.ok(task.command.includes(part), task.command);
  const prompt = fs.readFileSync(task.prompt_file, "utf8");
  for (const part of ["Cycle health audit", "/e.md", "remove (temporary)", "Do not call submit_review"]) assert.ok(prompt.includes(part), part);
  assert.doesNotMatch(prompt, /VERDICT: SHIP|at most 5|\{\{/);
  write(task.output_file, "## Tests\n| TST-1 | keep | r | e |\n");
  assert.equal((await tools.record_result.run({ run_id, lane: "codex-health" })).status, "returned");
  const next = await tools.next_action.run({ run_id });
  assert.equal(next.now[0].tool, "close_run", JSON.stringify(next));
  await tools.close_run.run({ run_id, reason: "audited" });
});
