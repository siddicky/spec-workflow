// The bounded build review loop end to end (AC-10, step 5 of the plan): one build of two tasks (T-2 depends on T-1,
// lane_iter_cap 2) runs from route to `close_impl_run complete`. T-1's first attestation keeps an EXPECTED reproduction the
// executor then fixes; its second, at the cap, rates one block EDGE (filed as a note) and proposes one EXPECTED block, so T-1
// returns. The operator's one input is `resolve_task accepted`; a merge-only wave lands T-1's branch with its passing
// reproduction as a merge check; T-2 routes from the integration head and lands. Every build call is the one
// `impl_status.next` names and every gate lane call is one the gate run returns. No model call is made: the executor is a
// shell command run by the real lane-iter, the attester's answers are written by hand, the merges run the real wave-merge.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, read, write, git } from "./helpers/realign.mjs";

const root = tmpRoot("rt-e2e-");
const stateDir = path.join(root, "state");
const home = path.join(root, "home");
fs.mkdirSync(home);
Object.assign(process.env, {
  HOME: home,
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
});
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
const { tools } = await import("../server/review-tracker.mjs");
const call = (name, args) => tools[name].run(args);

// A reproduction command runs a test runner itself, so lanes and merges run without this runner's NODE_TEST_CONTEXT.
async function outsideRunner(fn) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return await fn(); }
  finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
}
const runShell = (command, env = {}) => {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env: { ...process.env, ...env } });
  assert.equal(ran.status, 0, `${command}\n${ran.stdout}\n${ran.stderr}`);
};

const AC1_TEXT = "The file src/f1.txt holds the word one after step 1.";
const PIN_TEXT = 'src/f1.txt reads exactly "one".';
const EXTRA = `\n## Pins\n\n- P-1.1 [AC-1.E1] ${PIN_TEXT}\n- P-2.1 [AC-2.E1] src/f2.txt exists after step 2.\n\n## Stakes\n\n- Never acceptable:\n  - A feature credited without a successful execution.\n- Routine scale and workflow:\n  - One operator runs one build at a time.\n`;
const PLAN = planText({ steps: 2, extra: EXTRA })
  .replace("2. **Add file 2.** Files: `src/f2.txt`.\n   Depends on: none", "2. **Add file 2.** Files: `src/f2.txt`.\n   Depends on: step 1");
const CLAIMS = ["AC-1", "P-1.1", "AC-2", "P-2.1"];
const REASON = "T-1 passed every plan check; the open findings go to the known-issue offer";
const TRIGGER = "two merges land in the same second";
const SIGNAL = "a duplicate merge row in the report";

const BUGGY = "export const add = (a, b) => Math.abs(a) + Math.abs(b);\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const EXEC = {
  "T-1": ["mkdir -p src && echo one > src/f1.txt", `printf '${FIXED}' > src/add.mjs`],
  "T-2": ["mkdir -p src && echo two > src/f2.txt"],
};
const block = (id, { cites, realism, expr }) => {
  const file = `tests/${id.toLowerCase()}.test.mjs`;
  const body = `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\ntest("${id} add keeps the sign", () => {\n  assert.equal(${expr});\n});\n`;
  return `REPRO ${id}: add drops the sign of a negative operand (${id})\nFILE: ${file}\nCMD: node --test ${file}\nCITES: ${cites}\nREALISM: ${realism}\n\`\`\`js\n${body}\`\`\`\n`;
};
const CITE_AC1 = 'AC-1 — "file src/f1.txt holds the word one"';
const CITE_P11 = 'P-1.1 — "src/f1.txt reads exactly"';
const ANSWERS = {
  "T-1": [
    `${block("R-1", { cites: CITE_AC1, realism: "EXPECTED", expr: "add(-1, 1), 0" })}ATTEST T-1: PARTIAL — add drops the sign\n`,
    `${block("R-2", { cites: CITE_P11, realism: `EDGE — trigger: ${TRIGGER}; signal: ${SIGNAL}`, expr: "add(-2, 1), -1" })}`
      + `${block("R-3", { cites: CITE_AC1, realism: "EXPECTED", expr: "add(1, 1), 3" })}ATTEST T-1: PARTIAL — two more findings\n`,
  ],
  "T-2": ["ATTEST T-2: FIXED — checked the diff and ran it\n"],
};

const toolOf = (hint) => hint.match(/^[a-z_]+/)?.[0];
const idAfter = (hint, tool) => {
  const id = hint.slice(tool.length).trim().split(/\s/)[0];
  assert.match(id, /^[TL]-\d+$/, `the hint names a task or lane: ${hint}`);
  return id;
};
const routeArgs = (hint) => {
  const m = hint.match(/^route_wave (\{.*?\})(?:\s|$)/);
  assert.ok(m, `the route hint carries its arguments: ${hint}`);
  return JSON.parse(m[1]);
};

async function runGateLanes(run, gate) {
  const dir = path.dirname(run.state_file);
  for (const lane of gate.gate_lanes ?? []) {
    const stem = path.join(dir, `gate-${gate.cycle}-${lane.lane}`);
    write(`${stem}.md`, lane.prompt_skeleton.replace(/\{\{[A-Z_]+\}\}/g, "fixture"));
    const review = `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: gate.snapshot, findings: [] })}\n${lane.role === "attack" ? "" : "VERDICT: SHIP\n"}`;
    write(`${stem}.canned`, review);
    const a = await call("assign_task", { run_id: gate.gate_run_id, lane: lane.lane, prompt_file: `${stem}.md`, command: `cat ${JSON.stringify(`${stem}.canned`)} > ${JSON.stringify(`${stem}.out`)}`, output_file: `${stem}.out` });
    runShell(a.command);
    await call("record_result", { run_id: gate.gate_run_id, lane: lane.lane, exit_code: 0 });
  }
}

const t1ReturnedAndWaveGated = (st) => st.tasks.find((t) => t.id === "T-1").status === "returned" && Boolean(st.waves.at(-1)?.gate);

async function scenario() {
  const dir = path.join(root, "b");
  fs.mkdirSync(dir);
  installFakeDocker(dir, { exec: execRules(CLAIMS) });
  const repo = makeRepo(dir, "repo", { stateDir, files: { "src/add.mjs": BUGGY } });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, PLAN);
  write(path.join(dir, "build.md"), `# fixture spec\n\n## Acceptance criteria\n\n- AC-1 ${AC1_TEXT}\n\n\`\`\`contract\nac: AC-1\nensures:\n  E1: src/f1.txt holds the word one\n\`\`\`\n\n- AC-2 The file src/f2.txt exists after step 2.\n\n\`\`\`contract\nac: AC-2\nensures:\n  E1: src/f2.txt exists\n\`\`\`\n`);
  const run = await createNewRulesBuild(tools, dir, { repo, plan: planFile, plan_opts: { steps: 2 }, runtime: runtimeFor(CLAIMS), params: { lane_iter_cap: 2 } });
  const created = read(run.state_file);
  delete created.runtime;
  write(run.state_file, created);

  const iterations = {};
  const attests = {};
  const laneRuns = {};
  const hints = [];
  const out = { run, repo, hints, iterations: [], attestations: [], merges: [], gates: [], accept: null, hintAfterAccept: null, close: null };
  for (let step = 0; step < 60 && !out.close; step++) {
    const st = read(run.state_file);
    const next = (await call("impl_status", { run_id: run.run_id })).next;
    if (!out.accept && t1ReturnedAndWaveGated(st)) {
      out.accept = await call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "accepted", reason: REASON });
      out.hintAfterAccept = (await call("impl_status", { run_id: run.run_id })).next;
      continue;
    }
    const hint = next[0];
    hints.push(hint);
    const tool = toolOf(hint);
    if (tool === "route_wave") await call("route_wave", routeArgs(hint));
    else if (tool === "assign_lane_iteration") {
      const task = idAfter(hint, tool);
      const n = iterations[task] = (iterations[task] ?? 0) + 1;
      const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: task });
      await outsideRunner(async () => runShell(lane.command, { SPEC_RALPH_EXECUTOR_CMD: EXEC[task].slice(0, n).join(" && ") }));
      laneRuns[lane.lane_id] = { task, n, lane, wave: st.wave };
    } else if (tool === "record_lane_iteration") {
      const laneId = idAfter(hint, tool);
      const rec = await outsideRunner(() => call("record_lane_iteration", { run_id: run.run_id, lane_id: laneId }));
      out.iterations.push({ ...laneRuns[laneId], rec });
    } else if (tool === "assign_lane_attest") {
      const laneId = idAfter(hint, tool);
      const task = st.lanes.find((l) => l.id === laneId).task_id;
      const n = attests[task] = (attests[task] ?? 0) + 1;
      const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
      write(at.output_file, ANSWERS[task][n - 1]);
    } else if (tool === "record_lane_attest") {
      const laneId = idAfter(hint, tool);
      const task = st.lanes.find((l) => l.id === laneId).task_id;
      out.attestations.push({ task, n: attests[task], rec: await call("record_lane_attest", { run_id: run.run_id, lane_id: laneId }) });
    } else if (tool === "assign_wave_merge") {
      const a = await call("assign_wave_merge", { run_id: run.run_id });
      out.merges.push({ wave: st.wave, manifest: read(a.manifest_file) });
      await outsideRunner(async () => runShell(a.command));
    } else if (/^run the wave-merge command/.test(hint)) {
      out.merges.at(-1).rec = await call("record_wave_merge", { run_id: run.run_id });
    } else if (tool === "open_wave_gate") {
      await runGateLanes(run, await call("open_wave_gate", { run_id: run.run_id }));
    } else if (/\brecord_wave_gate\b/.test(hint)) {
      out.gates.push(await call("record_wave_gate", { run_id: run.run_id }));
    } else if (tool === "close_impl_run") {
      assert.equal(hint, "close_impl_run outcome=complete");
      out.close = await call("close_impl_run", { run_id: run.run_id, outcome: "complete" });
    } else assert.fail(`a hint the scenario does not take: ${hint}`);
  }
  out.state = read(run.state_file);
  out.report = out.close ? fs.readFileSync(out.close.report, "utf8") : "";
  return out;
}

const ran = scenario();

test("P-10.1 the scenario runs from route to close_impl_run complete on next[] alone with resolve_task accepted as its one ruling", async () => {
  const r = await ran;
  assert.ok(r.close, `the run reached close_impl_run complete: ${r.hints.join("\n")}`);
  assert.equal(r.state.status, "closed");
  assert.equal(r.state.outcome, "complete");

  const t1Attests = r.attestations.filter((a) => a.task === "T-1");
  assert.deepEqual(t1Attests[0].rec.repros.stored.map((x) => x.id), ["R-1"]);
  assert.deepEqual(r.iterations.find((i) => i.task === "T-1" && i.n === 2).rec.repros.passed, ["R-1"]);
  assert.deepEqual(t1Attests[1].rec.repros.stored.map((x) => x.id), ["R-3"]);
  assert.equal(t1Attests[1].rec.lane_status, "returned");
  assert.equal(r.merges[0].rec.merged.length, 0, "the wave T-1 returned in merges nothing");

  const t1 = r.state.tasks.find((t) => t.id === "T-1");
  const l1 = r.state.lanes.find((l) => l.task_id === "T-1");
  assert.equal(t1.status, "done");
  assert.equal(t1.resolution.kind, "accepted");
  assert.equal(t1.resolution.reason, REASON);
  assert.equal(r.accept.resolution.head_sha, l1.accepted_head);
  assert.equal(r.state.lanes.filter((l) => l.task_id === "T-1").length, 1, "T-1's lane is never dispatched again");

  const afterAccept = r.hintAfterAccept.join("\n");
  assert.match(afterAccept, /accepted by the operator/);
  assert.match(afterAccept, /lands in the next merge/);
  assert.doesNotMatch(afterAccept, /failed to merge/);
  assert.ok(afterAccept.includes(l1.id), afterAccept);

  const landing = r.merges.find((m) => m.rec.merged.includes(l1.id));
  assert.equal(landing.wave, 2);
  assert.equal(r.state.waves[1].route.merge_only, true, "wave 2 is a merge-only wave");
  assert.ok(landing.manifest.lanes.some((l) => l.branch === l1.branch && l.sha === l1.accepted_head), JSON.stringify(landing.manifest.lanes));
  assert.equal(spawnSync("git", ["-C", r.repo, "merge-base", "--is-ancestor", l1.accepted_head, r.state.integration_branch]).status, 0);

  const t2Iter = r.iterations.find((i) => i.task === "T-2");
  assert.equal(t2Iter.wave, 3);
  assert.equal(t2Iter.lane.start_from, r.state.waves[1].merge.head_sha, "T-2's lane starts from the integration head wave 2 left");
  const t2 = r.state.tasks.find((t) => t.id === "T-2");
  assert.equal(t2.status, "done");
  assert.equal(r.attestations.find((a) => a.task === "T-2").rec.stance, "FIXED");

  for (const f of ["src/f1.txt", "src/f2.txt"]) assert.ok(git(r.repo, "ls-tree", "-r", "--name-only", r.state.integration_branch).split("\n").includes(f), f);

  const gateLanes = r.gates.filter((g) => g.cycle != null);
  assert.ok(gateLanes.length >= 2, "the merges that landed something were reviewed by their gate run's lanes");
});

test("P-10.2 the report lists the EDGE note with its trigger and signal, the converted note and the operator's reason", async () => {
  const r = await ran;
  const t1 = r.state.tasks.find((t) => t.id === "T-1");
  const edge = t1.repro_notes.find((x) => x.realism?.rating === "EDGE");
  const converted = t1.repro_notes.find((x) => x.from_repro === "R-3");
  assert.ok(edge && converted, JSON.stringify(t1.repro_notes));
  const filed = r.report.split("Filed as notes")[1] ?? "";
  const edgeLine = filed.split("\n").find((l) => l.startsWith(`- T-1 ${edge.id}:`));
  assert.ok(edgeLine, r.report);
  assert.ok(edgeLine.includes(`trigger: ${TRIGGER}`) && edgeLine.includes(`signal: ${SIGNAL}`), edgeLine);
  const convertedLine = filed.split("\n").find((l) => l.startsWith(`- T-1 ${converted.id}:`));
  assert.ok(convertedLine?.includes(`open when the operator accepted T-1: ${REASON}`), convertedLine ?? r.report);
  assert.ok(r.report.includes(`accepted: ${REASON}`), r.report);
});

test("P-10.3 the merge-only wave runs the kept reproduction as a merge check and it passes", async () => {
  const r = await ran;
  const merge = r.state.waves[1].merge;
  const row = merge.merge_checks.find((c) => c.repro === "T-1/R-1");
  assert.ok(row, JSON.stringify(merge.merge_checks));
  assert.equal(row.exit, 0, JSON.stringify(row));
  assert.equal(row.execution_status, "ran", JSON.stringify(row));
  assert.ok(row.executed_count >= 1, JSON.stringify(row));
  assert.equal(merge.all_checks_passed, true);
});
