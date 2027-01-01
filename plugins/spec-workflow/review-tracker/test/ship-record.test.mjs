import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import { claimsOf, createNewRulesBuild, drivers, execRules, installFakeDocker, makeRepo, planText, read, runtimeFor, write } from "./helpers/realign.mjs";

let T;
// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
after(() => T.cleanup());
T = setupTestEnv("rt-ship-record-");
putRealGitFirstOnPath();

installFakeDocker(T.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(claimsOf({ steps: 2, verification: ["test -f README.md"] })) });

const { tools } = await import("../server/review-tracker.mjs");
const { notConverged, replaceSection } = await import("../server/ship-record.mjs");
const D = drivers(tools);

const refused = (call) => call.then(() => assert.fail("the call was not refused"), (err) => err.message);
const bytes = (file) => fs.readFileSync(file);
const text = (file) => fs.readFileSync(file, "utf8");
const stateOf = (run) => read(run.state_file);
const edit = (run, change) => {
  const state = stateOf(run);
  change(state);
  write(run.state_file, state);
};
const copyOf = (run, name) => path.join(T.stateDir, "records", run.run_id, name);
const section = (report, title) => report.split(/^(?=## )/m).find((part) => part.startsWith(`## ${title}\n`));

const SPEC = `# spec

## Acceptance criteria

- AC-1 the first file exists.

\`\`\`contract
ac: AC-1
ensures:
  E1: "the first file exists"
\`\`\`

- AC-2 the second file exists.

\`\`\`contract
ac: AC-2
ensures:
  E1: "the second file exists"
\`\`\`
`;

const ISSUES = (...rows) => `# Known issues

| KI | From | Trigger | Signal in production | Fix if it happens | Status |
| --- | --- | --- | --- | --- | --- |
${rows.map(([id, trigger, status = "open", from = "plan F-001"]) => `| ${id} | ${from} | ${trigger} | unknown | fix it | ${status} |`).join("\n")}
`;
const MARKED = ISSUES(["KI-2", "[owner: money] a double charge"], ["KI-5", "[owner: trust-safety] a leaked address"]);

let builds = 0;
async function createBuild({ repo, issues, spec } = {}) {
  const name = `ship-${++builds}`;
  const plan = path.join(T.root, `${name}.plan.md`);
  write(plan, planText({ steps: 2, extra: spec ? "\n## Pins\n\n- P-1.1 [AC-1.E1] the first file exists\n- P-2.1 [AC-2.E1] the second file exists\n" : "" }));
  if (spec) write(path.join(T.root, `${name}.md`), spec);
  if (issues) write(path.join(T.root, `${name}.known-issues.md`), issues);
  repo ??= makeRepo(T.root, name, { stateDir: T.stateDir });
  const runtime = runtimeFor([...claimsOf({ steps: 2 }), ...(spec ? ["P-1.1", "P-2.1"] : [])]);
  const run = await createNewRulesBuild(tools, T.root, { name, repo, plan, runtime, plan_opts: { steps: 2 } });
  return { ...run, repo, issuesFile: path.join(T.root, `${name}.known-issues.md`) };
}

const close = (run, outcome) => D.call("close_impl_run", { run_id: run.run_id, outcome, reason: "stopped" });
const abort = (run) => close(run, "aborted");
const closedBuild = async (options) => {
  const run = await createBuild(options);
  const result = await abort(run);
  return { ...run, report: result.report, result };
};

const decide = (run, params = {}) => D.call("record_ship_decision", { run_id: run.run_id, decision: "no_pull_request", by: "Operator", reason: "not yet", ...params });
const answer = (id, params = {}) => ({ known_issue_id: id, ships: true, by: "Owner", words: `${id} may ship`, ...params });

const mergeRecord = (state, cmd, ac) => ({
  head_sha: state.base_sha,
  base_sha: state.base_sha,
  merged: [],
  conflicts: [],
  errors: [],
  verification: [],
  merge_checks: [{ ac, cmd, exit: 1 }],
  local_checks: [],
  all_checks_passed: false,
});

function seedUnconverged(run) {
  edit(run, (state) => {
    state.tasks[0].status = "pending";
    state.tasks[1].status = "returned";
    state.waves = [
      { n: 1, task_ids: [], merge: mergeRecord(state, "test -f earlier-only", "AC-9"), gate: { cycle: 1, status: "HELD", unresolved: [] } },
      { n: 2, task_ids: [], merge: mergeRecord(state, "test -f src/f1.txt", "AC-1"), gate: { cycle: 2, status: "HELD", unresolved: ["F-003(adopted, fix not landed)"] } },
    ];
    state.wave = state.wave_cap = 2;
    state.contract_obligations = state.contract_obligations.filter((o) => o.id === "AC-2.E1");
    assert.equal(state.contract_obligations.length, 1);
  });
}

test("P-5.1 a wave_cap close and an aborted close name the tasks, the latest failed check, the finding and the open clause", async () => {
  for (const outcome of ["wave_cap", "aborted"]) {
    const run = await createBuild({ spec: SPEC });
    seedUnconverged(run);
    const result = await close(run, outcome);
    const report = section(text(result.report), "Did not converge");

    assert.deepEqual(result.not_converged.map((item) => item.id), ["T-1", "T-2", "AC-1", "F-003", "AC-2.E1"], outcome);
    for (const id of ["T-1", "T-2", "AC-1", "F-003", "AC-2.E1"]) assert.match(report, new RegExp(id.replace(".", "\\.")), `${outcome} ${id}`);
    assert.doesNotMatch(report + JSON.stringify(result.not_converged), /earlier-only/);
  }
});

test("P-5.2 an abort before any merge says so, and one without a gate verdict lists the verdict and the open MAJOR finding", async () => {
  const unmerged = await closedBuild();
  assert.ok(unmerged.result.not_converged.some((item) => item.text === "no wave was merged"));
  assert.match(text(unmerged.report), /^- no wave was merged$/m);

  const gate = await D.call("create_run", { name: "gate", lanes: ["codex", "claude"], base_dir: path.join(T.root, "gate") });
  for (const severity of ["MINOR", "MINOR", "MINOR", "MAJOR"]) {
    await D.call("ledger_add", { run_id: gate.run_id, severity, description: `a ${severity} defect`, scope_kind: "requirement", scope_ref: "AC-1", trigger: "a call", consequence: "a wrong result", evidence: "read the code" });
  }
  const run = await createBuild();
  edit(run, (state) => {
    state.waves = [{ n: 1, task_ids: [], merge: mergeRecord(state, "test -f src/f1.txt", "AC-1") }];
    state.wave = 1;
    state.gate_run_id = gate.run_id;
  });
  const result = await abort(run);
  const listed = result.not_converged.map((item) => item.text);
  assert.ok(listed.includes("wave 1 has no gate verdict"), listed.join("\n"));
  assert.deepEqual(result.not_converged.filter((item) => item.kind === "finding").map((item) => item.id), ["F-004"]);
  const report = section(text(result.report), "Did not converge");
  assert.match(report, /wave 1 has no gate verdict[\s\S]*F-004/);
});

test("P-5.3 an unconverged close records no decision and needs one", async () => {
  for (const outcome of ["wave_cap", "aborted"]) {
    const run = await createBuild();
    edit(run, (state) => { state.wave = state.wave_cap; });
    const result = await close(run, outcome);
    assert.match(text(result.report), /## Pull request\n\nDecision: none recorded\. This build did not converge: no pull request without the operator's decision\.\n\n## Did not converge\n[\s\S]*## Waves\n/);
    assert.deepEqual(result.pull_request, { decision_needed: true, why: "no decision recorded: this build did not converge, so a pull request needs the operator's decision" }, outcome);
  }
});

test("P-5.4 a complete build has no not-converged parts, and a build of an earlier version keeps its report and result", async () => {
  const complete = await createBuild();
  await D.call("route_wave", { run_id: complete.run_id, candidates: ["T-1", "T-2"] });
  const executor = path.join(T.root, "executor.sh");
  write(executor, "#!/bin/sh\nmkdir -p src && printf done > src/f1.txt && printf done > src/f2.txt\n");
  fs.chmodSync(executor, 0o755);
  for (const task of ["T-1", "T-2"]) {
    const { lane } = await D.iterate(complete, task, executor);
    await D.attest(complete, lane.lane_id, task);
  }
  assert.equal((await D.merge(complete)).all_checks_passed, true);
  await D.gateReview(complete);
  const done = await D.call("close_impl_run", { run_id: complete.run_id, outcome: "complete" });
  assert.equal("not_converged" in done, false);
  assert.doesNotMatch(text(done.report), /Did not converge/);
  assert.deepEqual(done.owner_questions, []);
  assert.equal(done.pull_request.decision_needed, false);

  const earlier = await createBuild({ issues: MARKED });
  edit(earlier, (state) => {
    assert.equal(state.ship_decision, true);
    delete state.ship_decision;
    state.wave = state.wave_cap;
  });
  const capped = await close(earlier, "wave_cap");
  for (const field of ["not_converged", "owner_questions", "pull_request"]) assert.equal(field in capped, false, field);
  assert.doesNotMatch(text(capped.report), /## Pull request|## Did not converge/);
  assert.match(await refused(decide(earlier)), /earlier version/);
});

test("P-6.1 a decision and its answer are stored and shown, and a later decision keeps the earlier one", async () => {
  const run = await closedBuild({ issues: MARKED });
  await decide(run, { by: "Ada", reason: "wait for the owner", answers: [answer("KI-2", { by: "Cleo", words: "fine by me" })] });
  const first = stateOf(run).ship_decisions;
  assert.equal(first.length, 1);
  assert.equal(first[0].decision, "no_pull_request");
  assert.equal(first[0].by, "Ada");
  assert.equal(first[0].reason, "wait for the owner");
  assert.deepEqual(first[0].answers, [answer("KI-2", { by: "Cleo", words: "fine by me" })]);
  const shown = section(text(run.report), "Pull request");
  for (const part of ["no_pull_request", "Ada", "wait for the owner", "KI-2", "fine by me"]) assert.ok(shown.includes(part), part);
  const answered = shown.split("\n").find((line) => line.includes("KI-2"));
  assert.match(answered, /Cleo/);
  assert.match(answered, /\bships\b/);

  await decide(run, { decision: "open_pull_request", by: "Bea", reason: "owner agreed", answers: [answer("KI-5")] });
  const both = stateOf(run).ship_decisions;
  assert.deepEqual(both.map((d) => d.decision), ["no_pull_request", "open_pull_request"]);
  assert.deepEqual(both[0], first[0]);
  const current = section(text(run.report), "Pull request");
  for (const part of ["open_pull_request", "Bea", "owner agreed", "fine by me", "KI-5 may ship"]) assert.ok(current.includes(part), part);
  assert.doesNotMatch(current, /no_pull_request|Decision: none/);
});

test("P-6.2 open_pull_request needs a complete positive answer for every marked issue", async () => {
  const run = await closedBuild({ issues: MARKED });
  const open = (answers) => refused(decide(run, { decision: "open_pull_request", answers }));
  const before = bytes(run.state_file);

  assert.match(await refused(decide(run, { by: "  " })), /by/);
  assert.match(await refused(decide(run, { reason: "" })), /reason/);
  assert.match(await open(undefined), /KI-2.*KI-5/);
  const one = await open([answer("KI-2")]);
  assert.match(one, /KI-5/);
  assert.doesNotMatch(one, /KI-2/);
  assert.match(await open([answer("KI-2"), answer("KI-5", { ships: false })]), /KI-5/);
  assert.match(await open([answer("KI-2"), answer("KI-5", { by: " " })]), /KI-5/);
  assert.match(await open([answer("KI-2", { words: "" }), answer("KI-5")]), /KI-2/);
  assert.match(await open([answer("KI-2"), answer("KI-5"), answer("KI-9")]), /KI-9/);
  assert.deepEqual(bytes(run.state_file), before);

  await decide(run, { answers: [answer("KI-2"), answer("KI-5", { ships: false })] });
  assert.match(await open([]), /KI-5/);
  assert.equal((await decide(run, { decision: "open_pull_request", answers: [answer("KI-5")] })).decision, "open_pull_request");
  const unanswered = await closedBuild({ issues: MARKED });
  assert.equal((await decide(unanswered)).decision, "no_pull_request");
});

test("P-6.3 an open build is refused and nothing is written", async () => {
  const run = await createBuild();
  const before = bytes(run.state_file);
  assert.match(await refused(decide(run)), /open/);
  assert.deepEqual(bytes(run.state_file), before);
  assert.equal(fs.existsSync(path.join(run.repo, ".spec-ralph", "report.md")), false);
});

test("P-6.4 a decision leaves every byte outside the Pull request section as it is", async () => {
  const run = await closedBuild();
  const changed = text(run.report).replace(/(Label: Checked within bounds\n\n)[^\n]*/, "$1- KI-1: pass — checked at the base");
  assert.notEqual(changed, text(run.report));
  fs.writeFileSync(run.report, changed);
  await decide(run);
  const after = text(run.report);
  const outside = (report) => report.replace(section(report, "Pull request"), "");
  assert.notEqual(after, changed);
  assert.equal(outside(after), outside(changed));
});

test("P-6.5 a decision for a build whose tracker a later build archived leaves the later build's files alone", async () => {
  const earlier = await closedBuild();
  const later = await closedBuild({ repo: earlier.repo });
  const trackerFile = later.state_file;
  assert.equal(stateOf(later).run_id, later.run_id);
  const before = [bytes(trackerFile), bytes(later.report)];

  await decide(earlier, { by: "Ada", reason: "for the earlier build" });

  assert.deepEqual([bytes(trackerFile), bytes(later.report)], before);
  const folder = path.dirname(trackerFile);
  const archived = fs.readdirSync(folder).find((name) => name.startsWith(`tracker-${earlier.run_id}`));
  assert.equal(read(path.join(folder, archived)).ship_decisions[0].by, "Ada");
  assert.deepEqual(bytes(copyOf(earlier, "tracker.json")), bytes(path.join(folder, archived)));
  assert.match(section(text(copyOf(earlier, "report.md")), "Pull request"), /for the earlier build/);
});

test("P-6.6 each decision refreshes both copies, and a failed copy leaves the decision stored with one event", async () => {
  const run = await closedBuild();
  fs.appendFileSync(run.report, "\n## Guard notes\n\nadded after the close\n");
  for (const reason of ["first", "second"]) {
    await decide(run, { reason });
    assert.deepEqual(bytes(copyOf(run, "tracker.json")), bytes(run.state_file), reason);
    assert.deepEqual(bytes(copyOf(run, "report.md")), bytes(run.report), reason);
    assert.match(text(copyOf(run, "report.md")), /added after the close/);
  }

  fs.rmSync(copyOf(run, "report.md"));
  fs.mkdirSync(copyOf(run, "report.md"));
  assert.equal((await decide(run, { reason: "third" })).reason, "third");
  assert.equal(stateOf(run).ship_decisions.at(-1).reason, "third");
  const prefix = "record copy failed: ";
  const failures = stateOf(run).events.filter(({ what }) => what.startsWith(prefix));
  assert.equal(failures.length, 1);
  assert.ok(failures[0].what.slice(prefix.length).trim());
  assert.equal(read(copyOf(run, "tracker.json")).ship_decisions.at(-1).reason, "second");
});

test("P-6.7 the close lists every open marked issue and each hold-policy issue that no row names", async () => {
  const run = await createBuild({
    issues: ISSUES(
      ["KI-1", "[owner: compliance] a missing consent"],
      ["KI-2", "a slow page"],
      ["KI-3", "[owner: legal] an unclear term"],
      ["KI-4", "[owner: money] a double refund", "fixed by demo on 2026-01-02"],
      ["KI-6", "a retry", "open", "hold PH-2"],
    ),
  });
  const hold = (id) => ({ id, task: "T-1", lane: "L-1", head: "abc", rule: 3, answer: "return_task", severity: null, deviates: "differs" });
  edit(run, (state) => { state.plan_hold_known_issues = [hold("PH-1"), hold("PH-2")]; });
  const result = await abort(run);
  assert.deepEqual(result.owner_questions, ["KI-1", "KI-3", "PH-1"]);
  assert.match(await refused(decide(run, { decision: "open_pull_request", answers: [answer("KI-1"), answer("KI-3")] })), /PH-1/);
});

test("P-5.1 P-6.4 P-6.6 the open items and a decision hold on the inputs a reviewer showed", async (t) => {
  const cmd = "test -f README.md";
  const repo = makeRepo(T.root, "ship-twice", { stateDir: T.stateDir });
  const twice = await createNewRulesBuild(tools, T.root, { name: "ship-twice", repo, plan_opts: { steps: 2, verification: [cmd, cmd] } });
  await D.call("route_wave", { run_id: twice.run_id, candidates: ["T-1", "T-2"] });
  const executor = path.join(T.root, "executor-twice.sh");
  write(executor, "#!/bin/sh\nmkdir -p src && printf done > src/f1.txt && printf done > src/f2.txt\n");
  fs.chmodSync(executor, 0o755);
  for (const task of ["T-1", "T-2"]) {
    const { lane } = await D.iterate(twice, task, executor);
    await D.attest(twice, lane.lane_id, task);
  }
  const { result_path } = await D.assignMerge(twice);
  const lanes = stateOf(twice).lanes;
  const baselined = (...sigs) => ({ cmd, exit: 1, sigs, setup_succeeded: true, failure_evidence: { complete: true } });
  fs.rmSync(path.join(path.dirname(result_path), "baseline-1.log"), { force: true });
  write(result_path, {
    ...read(result_path),
    merged: [],
    already: [],
    errors: lanes.map(({ id, branch }) => ({ lane: id, branch, error: "branch was unavailable" })),
    local_checks: lanes.map(({ task_id }) => ({ task_id, ac: "AC-1", cmd, exit: 1 })),
    baseline: [baselined("old failure")],
    verification: [baselined("old failure"), baselined("old failure", "new failure")],
  });
  const merged = await D.call("record_wave_merge", { run_id: twice.run_id });
  const open = (await close(twice, "aborted")).not_converged.filter(({ text }) => text.includes(cmd));

  const archived = await closedBuild();
  await closedBuild({ repo: archived.repo });
  const trackerCopy = copyOf(archived, "tracker.json");
  const reportCopy = copyOf(archived, "report.md");
  const pair = () => [bytes(trackerCopy), fs.statSync(reportCopy, { throwIfNoEntry: false })?.isFile() ? bytes(reportCopy) : null];
  const folder = path.dirname(archived.state_file);
  const archive = path.join(folder, fs.readdirSync(folder).find((name) => name.startsWith(`tracker-${archived.run_id}`)));
  const failures = () => read(archive).events.filter(({ what }) => what.startsWith("record copy failed: ")).length;
  async function decisionWithFailedCopy(reason) {
    const [count, before] = [failures(), pair()];
    assert.equal((await decide(archived, { reason })).reason, reason);
    assert.equal(read(archive).ship_decisions.at(-1).reason, reason);
    assert.equal(failures(), count + 1);
    assert.deepEqual(pair(), before);
  }

  const lines = ["## Pull request", "", "Decision: no_pull_request"];
  const replaced = lines.join("\n");
  const rows = [
    ["P-6.4 a fenced heading before the section stays", () => {
      const fenced = "```md\n## Pull request\nan example\n```\n\n";
      assert.equal(replaceSection(`${fenced}## Pull request\n\nOld.\n`, "Pull request", lines), `${fenced}${replaced}\n`);
    }],
    ["P-6.4 the section starts and ends at headings as CommonMark reads them", () => {
      const next = "Guard notes\n-----------\n\nKeep.\n";
      assert.equal(replaceSection(`- run: i-demo\n\n  ## Pull request ##\n\nOld.\n\n${next}`, "Pull request", lines), `- run: i-demo\n\n${replaced}\n\n${next}`);
      assert.equal(replaceSection("## Pull request\n\nOld.\n\n```\n## Example\n", "Pull request", lines), `${replaced}\n`);
    }],
    ["P-5.2 a pending retry keeps the verdict of the recorded merge", () => {
      const merge = { all_checks_passed: false, merge_checks: [{ ac: "AC-1", cmd, exit: 1 }] };
      const wave = { n: 1, verification_attempts: [{ merge, gate: { unresolved: ["F-003 open"] } }], merge_assigned: {} };
      assert.deepEqual(notConverged({ waves: [wave] }).map(({ id }) => id), ["AC-1", "F-003"]);
    }],
    ["P-5.1 one command gives every check that failed or waits on it", () => {
      const merge = { all_checks_passed: false, merge_checks: [{ ac: null, cmd, exit: 1 }], verification: [{ cmd, exit: 1 }], deferred_verification: [{ claim: "verification", cmd }] };
      assert.deepEqual(notConverged({ waves: [{ n: 1, merge, gate: { unresolved: [] } }] }).map(({ kind }) => kind), ["check", "check", "deferred"]);
    }],
    ["P-5.1 a failure the base had does not excuse a second row of the command", () => {
      assert.equal(merged.failing.filter((failed) => failed.cmd === cmd).length, 1);
      assert.equal(open.filter(({ kind }) => kind === "check").length, 1);
    }],
    ["P-5.1 two checks of one command that are deferred late are both listed", () => {
      assert.equal(open.filter(({ kind }) => kind === "deferred").length, 2);
    }],
    ["P-6.6 an archived run without a copy of its report records a failed copy", async () => {
      const kept = bytes(reportCopy);
      fs.rmSync(reportCopy);
      await decisionWithFailedCopy("no report copy");
      fs.writeFileSync(reportCopy, kept);
    }],
    ["P-6.6 an archived run whose report copy belongs to another run records a failed copy", async () => {
      const kept = bytes(reportCopy);
      write(reportCopy, "- run: i-of-another-build\n");
      await decisionWithFailedCopy("report of another run");
      fs.writeFileSync(reportCopy, kept);
    }],
    ["P-6.6 a failed tracker copy puts the earlier report copy back", async (st) => {
      const rename = fs.renameSync;
      const fault = st.mock.method(fs, "renameSync", (from, to) => {
        if (to === trackerCopy) throw new Error("rename refused");
        return rename(from, to);
      });
      try {
        await decisionWithFailedCopy("rename refused");
      } finally {
        fault.mock.restore();
      }
    }],
    ["P-6.6 an archived run whose report copy cannot be read still gets the decision", async () => {
      fs.rmSync(reportCopy);
      fs.mkdirSync(reportCopy);
      await decisionWithFailedCopy("unreadable report copy");
    }],
  ];
  for (const [name, row] of rows) await t.test(name, row);
});
