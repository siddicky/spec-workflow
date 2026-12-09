// The operator's accept of the bounded build review loop (AC-4, AC-5; D5 of the plan): `resolve_task {resolution: "accepted"}`
// lands a returned task's last recorded iteration as it is, keeps the reproductions that passed on that head (host and container)
// as merge checks, files the others as notes, and refuses with nothing written whenever the recorded iteration does not prove the
// plan's checks. No model call is made: the executor is a shell command run by the real lane-iter, the attester's answer is
// written by hand, the container answers come from the fake docker, and the merge runs the real wave-merge.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { commandClaim } from "../server/orbstack.mjs";
import { tmpRoot, makeRepo, installFakeDocker, createNewRulesBuild, planText, execRules, runtimeFor, drivers, read, write, refused, git } from "./helpers/realign.mjs";

const root = tmpRoot("rt-accept-");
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
const driver = drivers(tools);
const call = driver.call;

// A reproduction command runs a test runner itself, so lanes and merges run without this runner's NODE_TEST_CONTEXT.
async function outsideRunner(fn) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return await fn(); }
  finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
}
const runShell = (command) => {
  const ran = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000, env: process.env });
  assert.equal(ran.status, 0, ran.stderr);
};

const BUGGY = "export const add = (a, b) => Math.abs(a) + Math.abs(b);\n";
const FIXED = "export const add = (a, b) => a + b;\n";
const reproTest = (name, expr = "add(-1, 1), 0") => `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\ntest("${name}", () => {\n  assert.equal(${expr});\n});\n`;
const reproFile = (id) => `tests/${id.toLowerCase()}.test.mjs`;
// a block whose test fails on the buggy add and passes on the fixed one; `never`: one that fails on both
const block = (id, { never = false } = {}) => `REPRO ${id}: add drops the sign of a negative operand (${id})\nFILE: ${reproFile(id)}\nCMD: node --test ${reproFile(id)}\n\`\`\`js\n${reproTest(`${id} add keeps the sign`, never ? "add(1, 1), 3" : undefined)}\`\`\`\n`;
const answer = (task, blocks, stance = "PARTIAL") => `${blocks.join("")}ATTEST ${task}: ${stance} — checked the diff and ran it\n`;
const EXEC = { "T-1": "mkdir -p src && echo 1 > src/f1.txt", "T-2": "mkdir -p src && echo 2 > src/f2.txt" };
const FIX = (task) => `${EXEC[task]} && printf '${FIXED}' > src/add.mjs`;
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const REASON = "ship T-1, file the rest";

let n = 0;
// A new-rules build. `plan`: the plan text (default: planText({steps})); `claims`: the runtime's claims (the fake docker answers
// each); `runtimeOff`: the run is rewritten through its state file to have no `runtime`.
async function build({ steps = 1, plan, claims = ["AC-1"], cap = 1, unprovable, runtimeOff = false } = {}) {
  const dir = path.join(root, `b${++n}`);
  fs.mkdirSync(dir);
  const docker = installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", { stateDir, files: { "src/add.mjs": BUGGY } });
  const planFile = path.join(dir, "build.plan.md");
  write(planFile, plan ?? planText({ steps }));
  const run = await createNewRulesBuild(tools, dir, {
    repo, plan: planFile, plan_opts: { steps }, runtime: runtimeFor(claims.filter((c) => !Object.hasOwn(unprovable ?? {}, c))), unprovable,
    params: { repro_citations: false, lane_iter_cap: cap },
  });
  // This suite supplies original claim receipts for reproductions from a pre-S05 build.
  const existing = read(run.state_file);
  delete existing.repro_container;
  if (runtimeOff) delete existing.runtime;
  write(run.state_file, existing);
  const b = {
    dir, repo, run, docker, claims,
    state: () => read(run.state_file),
    bytes: () => fs.readFileSync(run.state_file, "utf8"),
    task: (id = "T-1") => read(run.state_file).tasks.find((t) => t.id === id),
    lane: (id) => read(run.state_file).lanes.find((l) => l.id === id),
    edit: (fn) => { const st = read(run.state_file); fn(st); write(run.state_file, st); },
    iterate: (task, exec) => outsideRunner(() => driver.iterate(run, task, exec)),
    attest: async (laneId, text) => {
      const at = await call("assign_lane_attest", { run_id: run.run_id, lane_id: laneId });
      write(at.output_file, text);
      return call("record_lane_attest", { run_id: run.run_id, lane_id: laneId });
    },
    accept: async (task = "T-1", reason = REASON) => call("resolve_task", { run_id: run.run_id, task_id: task, resolution: "accepted", reason }),
    route: (ids) => call("route_wave", { run_id: run.run_id, candidates: ids.map((task_id) => ({ task_id })) }),
    // container checks for the reproductions `ok` (answered) and `blocked` (no answer: the check exits 1)
    reproChecks: (ok, blocked = []) => {
      const st = read(run.state_file);
      for (const id of [...ok, ...blocked]) st.runtime.checks[id] = { service: "web", argv: ["echo", `${id}: ok`], expected: `${id}: ok`, observation: `${id} holds` };
      write(run.state_file, st);
      docker.setControl({ exec: execRules([...claims, ...ok]) });
    },
    // the wave's merge (assign, run, record) and its gate, landing nothing new or something
    mergeAndGate: async () => {
      const merged = await outsideRunner(() => driver.merge(run));
      if ((read(run.state_file).waves.at(-1).merge.merged ?? []).length) driver.gateOpen(run);
      else await driver.gate(run);
      return merged;
    },
    integration: () => read(run.state_file).integration_branch,
  };
  return b;
}
const rowOf = (lane) => lane.history.findLast((h) => h.head_sha);
const manifestOf = (a) => read(a.manifest_file);

// T-1 at the cap (lane_iter_cap 1): iteration 1 passed every check, its attestation PARTIAL with one block, kept as `proposed`
async function returnedProposed(opts = {}) {
  const b = await build(opts);
  await b.route(["T-1"]);
  const it = await b.iterate("T-1", EXEC["T-1"]);
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  const at = await b.attest(it.lane.lane_id, answer("T-1", [block("R-1")]));
  assert.deepEqual(at.repros.stored.map((r) => r.id), ["R-1"]);
  assert.equal(at.lane_status, "returned");
  assert.equal(b.task().status, "returned");
  return { ...b, laneId: it.lane.lane_id };
}

// T-1 (cap 2): iteration 1 green, attested PARTIAL with `ids`; iteration 2 fixes add (or not: `fix: false`). The reproductions
// in `blocked` have a container check that fails. When iteration 2 is green, its attestation is PARTIAL with a new block `last`.
async function returnedAfterRepros({ ids = ["R-1"], blocked = [], fix = true, last = "R-9", never = [], task = "T-1", ...opts } = {}) {
  const b = await build({ cap: 2, ...opts });
  await b.route([task]);
  const one = await b.iterate(task, EXEC[task]);
  assert.equal(one.rec.lane_status, "attesting", JSON.stringify(one.rec));
  const at = await b.attest(one.lane.lane_id, answer(task, ids.map((id) => block(id, { never: never.includes(id) }))));
  assert.deepEqual(at.repros.stored.map((r) => r.id), ids);
  if (b.state().runtime) b.reproChecks(ids.filter((id) => !blocked.includes(id)), blocked);
  const two = await b.iterate(task, fix ? FIX(task) : `${EXEC[task]} && echo again >> src/notes.txt`);
  let lastAt = null;
  if (two.rec.lane_status === "attesting") lastAt = await b.attest(one.lane.lane_id, answer(task, [block(last)]));
  assert.equal(b.task(task).status, "returned", JSON.stringify(two.rec));
  return { ...b, laneId: one.lane.lane_id, two, lastAt };
}

// a commit on the lane branch, made in the lane's own worktree
function commitOnBranch(repo, branch, file = "late.txt") {
  const list = git(repo, "worktree", "list", "--porcelain").split("\n\n");
  const entry = list.find((e) => e.includes(`branch refs/heads/${branch}`));
  assert.ok(entry, `a worktree has ${branch} checked out`);
  const wt = entry.split("\n")[0].replace(/^worktree /, "");
  fs.writeFileSync(path.join(wt, file), "after the accept\n");
  git(wt, "add", file);
  git(wt, "commit", "-qm", "a commit after the accept");
  return git(wt, "rev-parse", "HEAD");
}

const assertUnchanged = async (b, attempt, re) => {
  const before = b.bytes();
  const message = await refused(attempt());
  assert.match(message, re);
  assert.equal(b.bytes(), before, "the state file is byte-identical after the refusal");
  return message;
};

// ---------------------------------------------------------------- AC-4

test("P-4.1 accepted on a returned task: T-1 and its lane are done, the resolution records the reason and the lane's head", async () => {
  const b = await returnedProposed();
  const head = b.lane(b.laneId).last_head_sha;
  const out = await b.accept();
  assert.equal(out.status, "done");
  assert.equal(out.resolution.kind, "accepted");
  assert.equal(out.resolution.reason, REASON);
  assert.equal(out.resolution.head_sha, head);
  const status = await call("impl_status", { run_id: b.run.run_id });
  const t1 = status.tasks.find((t) => t.id === "T-1");
  assert.equal(t1.status, "done");
  assert.equal(t1.resolution.kind, "accepted");
  assert.equal(t1.resolution.reason, REASON);
  assert.equal(t1.resolution.head_sha, head);
  const lane = b.lane(b.laneId);
  assert.equal(lane.status, "done");
  assert.equal(lane.accepted, true);
  assert.equal(lane.accepted_head, head);
  assert.notEqual(b.task().status, "skipped");
});

test("P-4.2 a merge-only wave lands the accepted lane: the manifest lists its branch and the integration branch holds its commit", async () => {
  const b = await returnedProposed();
  await b.mergeAndGate();
  await b.accept();
  const head = b.lane(b.laneId).accepted_head;
  const next = (await call("impl_status", { run_id: b.run.run_id })).next.join("\n");
  assert.match(next, /accepted by the operator/);
  assert.doesNotMatch(next, /failed to merge/);
  const routed = await call("route_wave", { run_id: b.run.run_id, candidates: [] });
  assert.equal(routed.routed, true);
  assert.equal(routed.merge_only, true);
  const mergeHint = (await call("impl_status", { run_id: b.run.run_id })).next.find((h) => h.startsWith("assign_wave_merge"));
  assert.match(mergeHint, /merge-only wave/);
  assert.match(mergeHint, /accepted by the operator/);
  assert.ok(mergeHint.includes(b.laneId) && mergeHint.includes(head.slice(0, 10)), mergeHint);
  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  const row = manifestOf(a).lanes.find((l) => l.id === b.laneId);
  assert.equal(row.branch, b.lane(b.laneId).branch);
  assert.equal(row.sha, head);
  await outsideRunner(async () => runShell(a.command));
  const rec = await call("record_wave_merge", { run_id: b.run.run_id });
  assert.ok(rec, "the merge is recorded");
  assert.equal(b.lane(b.laneId).merged, true);
  assert.equal(spawnSync("git", ["-C", b.repo, "merge-base", "--is-ancestor", head, b.integration()]).status, 0);
});

test("P-4.3 a reproduction that passed on the head becomes a merge check; the proposed one is retired into a note the report lists", async () => {
  const b = await returnedAfterRepros({ ids: ["R-1"], last: "R-2" });
  assert.equal(b.task().repros.find((r) => r.id === "R-1").status, "verified");
  assert.equal(b.task().repros.find((r) => r.id === "R-2").status, "proposed");
  const out = await b.accept();
  assert.deepEqual(out.kept_repros, ["R-1"]);
  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  assert.ok(manifestOf(a).lanes.some((l) => l.id === b.laneId));
  assert.deepEqual(manifestOf(a).checks.merge.filter((m) => m.repro).map((m) => m.repro), ["T-1/R-1"]);
  const r2 = b.task().repros.find((r) => r.id === "R-2");
  assert.equal(r2.status, "retired");
  const note = b.task().repro_notes.find((x) => x.from_repro === "R-2");
  assert.ok(note, "R-2 is filed as a note");
  assert.ok(note.why.startsWith("open when the operator accepted T-1:"), note.why);
  const closed = await call("close_impl_run", { run_id: b.run.run_id, outcome: "aborted" });
  const report = fs.readFileSync(closed.report, "utf8");
  const filed = report.split("Filed as notes")[1] ?? "";
  assert.ok(filed.includes(`T-1 ${note.id}:`) && filed.includes(note.why), report);
  assert.ok(report.includes(`accepted: ${REASON} (head ${b.lane(b.laneId).accepted_head.slice(0, 10)})`), report);
});

test("P-4.10 an accepted lane of the current wave: next[] and the merge note say the operator accepted it and it lands in the next merge", async () => {
  const b = await returnedProposed();
  await b.accept();
  const lane = b.lane(b.laneId);
  const head = String(lane.accepted_head).slice(0, 10);
  const next = (await call("impl_status", { run_id: b.run.run_id })).next;
  const hint = next.find((h) => h.startsWith("assign_wave_merge"));
  assert.ok(hint, JSON.stringify(next));
  assert.match(hint, /accepted by the operator/);
  assert.match(hint, /lands in the next merge/);
  assert.ok(hint.includes(lane.id) && hint.includes(head), hint);
  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  assert.match(a.note, /accepted by the operator/);
  assert.ok(a.note.includes(lane.id) && a.note.includes(head), a.note);
});

test("P-4.4 a dependent of the accepted task is not ready before the accept and is picked after the branch merges", async () => {
  const plan = planText({ steps: 2 }).replace("2. **Add file 2.** Files: `src/f2.txt`.\n   Depends on: none", "2. **Add file 2.** Files: `src/f2.txt`.\n   Depends on: step 1");
  const b = await returnedProposed({ steps: 2, plan, claims: ["AC-1", "AC-2"] });
  assert.deepEqual(b.task("T-2").depends_on, ["T-1"]);
  await b.mergeAndGate();
  const before = await b.route(["T-2"]);
  assert.equal(before.routed, false);
  assert.match(before.reasons["T-2"], /^not_ready/);
  await b.accept();
  await call("route_wave", { run_id: b.run.run_id, candidates: [] });
  await b.mergeAndGate();
  assert.equal(b.lane(b.laneId).merged, true);
  const after = await b.route(["T-2"]);
  assert.equal(after.routed, true, JSON.stringify(after));
  assert.deepEqual(after.picked, ["T-2"]);
});

test("P-4.5 a reproduction that passed on the host but failed its container check is retired into a note and is no merge check", async () => {
  const b = await returnedAfterRepros({ ids: ["R-1"], blocked: ["R-1"] });
  const row = rowOf(b.lane(b.laneId));
  assert.ok((row.container_failures ?? []).some((f) => f.claim === "R-1"), JSON.stringify(row));
  assert.equal(row.runtime_evidence?.["R-1"], undefined);
  await b.accept();
  assert.equal(b.task().repros.find((r) => r.id === "R-1").status, "retired");
  assert.ok(b.task().repro_notes.some((x) => x.from_repro === "R-1"));
  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  assert.deepEqual(manifestOf(a).checks.merge.filter((m) => m.repro), []);
});

test("P-4.6 an interrupted second dispatch: accepted reads iteration 1's row (its head and its receipts)", async () => {
  const b = await build({ cap: 3 });
  await b.route(["T-1"]);
  const one = await b.iterate("T-1", EXEC["T-1"]);
  await b.attest(one.lane.lane_id, answer("T-1", [block("R-1")]));
  const first = rowOf(b.lane(one.lane.lane_id));
  assert.ok(first.runtime_evidence?.["AC-1"], "iteration 1's row holds the AC-1 receipt");
  await call("assign_lane_iteration", { run_id: b.run.run_id, task_id: "T-1" });
  assert.equal(b.lane(one.lane.lane_id).status, "running");
  await call("reset_lane", { run_id: b.run.run_id, lane_id: one.lane.lane_id });
  assert.equal(b.lane(one.lane.lane_id).status, "interrupted");
  assert.equal(b.task().status, "active");
  const out = await b.accept();
  assert.equal(out.status, "done");
  assert.equal(out.resolution.head_sha, first.head_sha);
  assert.equal(out.resolution.lane, one.lane.lane_id);
  assert.equal(b.lane(one.lane.lane_id).accepted_head, first.head_sha);
  // the receipt it checked is the one of iteration 1's row: without it the same call is refused
  const c = await build({ cap: 3 });
  await c.route(["T-1"]);
  const cOne = await c.iterate("T-1", EXEC["T-1"]);
  await c.attest(cOne.lane.lane_id, answer("T-1", [block("R-1")]));
  await call("assign_lane_iteration", { run_id: c.run.run_id, task_id: "T-1" });
  await call("reset_lane", { run_id: c.run.run_id, lane_id: cOne.lane.lane_id });
  c.edit((st) => { delete rowOf(st.lanes.find((l) => l.id === cOne.lane.lane_id)).runtime_evidence["AC-1"]; });
  await assertUnchanged(c, () => c.accept(), /AC-1/);
});

async function adoptGateFinding(b, gateId) {
  const finding = await call("ledger_add", { run_id: gateId, severity: "MAJOR", description: "add drops the sign", scope_kind: "requirement", scope_ref: "AC-1", trigger: "add(-1, 1)", consequence: "wrong sum", evidence: "fixture" });
  b.docker.setControl({ exec: execRules([...b.claims, finding.id]) });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const baseline = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim: finding.id, service: "web", argv: ["echo", `${finding.id}: ok`], expected: `${finding.id}: ok`, observation: "baseline" });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  await call("adjudicate", { run_id: gateId, finding_id: finding.id, disposition: "ADOPTED", evidence: baseline.evidence_id });
  return finding;
}

test("P-4.7 the accept is kept in the task's history, also after a gate reopen deletes the resolution", async () => {
  const b = await build();
  await b.route(["T-1"]);
  const one = await b.iterate("T-1", EXEC["T-1"]);
  await b.attest(one.lane.lane_id, answer("T-1", [], "FIXED"));
  await outsideRunner(() => driver.merge(b.run));
  const gateId = (await call("open_wave_gate", { run_id: b.run.run_id })).gate_run_id;
  const finding = await adoptGateFinding(b, gateId);
  const first = await call("record_wave_gate", { run_id: b.run.run_id });
  assert.equal(first.new_tasks.length, 1, JSON.stringify(first));
  const owner = first.new_tasks[0];

  b.reproChecks([owner]);
  await b.route([owner]);
  const it = await b.iterate(owner, FIX("T-1"));
  assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
  const at = await b.attest(it.lane.lane_id, answer(owner, [block("R-1")]));
  assert.equal(at.lane_status, "returned", JSON.stringify(at));
  const out = await b.accept(owner);
  assert.equal(out.status, "done");
  const entry = b.task(owner).history.find((h) => h.kind === "accepted");
  assert.ok(entry, "history has the accepted entry");
  assert.equal(entry.reason, REASON);
  assert.equal(entry.head_sha, out.resolution.head_sha);

  await outsideRunner(() => driver.merge(b.run));
  const gate = await call("open_wave_gate", { run_id: b.run.run_id });
  const lane = Object.keys((await call("get_run", { run_id: gateId })).lanes).find((name) => name !== finding.lane);
  b.docker.setControl({ exec: execRules([...b.claims, owner, finding.id]) });
  const dep = await tools.start_deployment.run({ run_id: gateId });
  const still = await tools.run_claim_check.run({ run_id: gateId, deployment_id: dep.deployment_id, claim: finding.id, service: "web", argv: ["echo", `${finding.id}: ok`], expected: `${finding.id}: ok`, observation: `still wrong on ${gate.snapshot}` });
  await tools.stop_deployment.run({ run_id: gateId, deployment_id: dep.deployment_id });
  assert.equal(still.outcome, "verified");
  await call("attest", { run_id: gateId, lane, attestations: [{ finding_id: finding.id, stance: "PARTIAL", evidence: still.evidence_id }] });
  const second = await call("record_wave_gate", { run_id: b.run.run_id });
  assert.deepEqual(second.reopened, [owner], JSON.stringify(second));
  assert.equal(b.task(owner).status, "returned");
  assert.equal(b.task(owner).resolution, undefined);
  const kept = b.task(owner).history.find((h) => h.kind === "accepted");
  assert.ok(kept, "the accepted entry survives the reopen");
  assert.equal(kept.reason, REASON);
  assert.equal(kept.head_sha, out.resolution.head_sha);
});

test("P-4.8 a mixed container attempt: AC-1 and R-1 verified, R-2 blocked; accepted keeps R-1 as a merge check and files R-2", async () => {
  const b = await returnedAfterRepros({ ids: ["R-1", "R-2"], blocked: ["R-2"] });
  const row = rowOf(b.lane(b.laneId));
  assert.ok(row.runtime_evidence?.["AC-1"], JSON.stringify(row));
  assert.ok(row.runtime_evidence?.["R-1"], JSON.stringify(row));
  assert.ok(row.failing.some((f) => f.ac === "R-2"), JSON.stringify(row.failing));
  const out = await b.accept();
  assert.deepEqual(out.kept_repros, ["R-1"]);
  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  assert.deepEqual(manifestOf(a).checks.merge.filter((m) => m.repro).map((m) => m.repro), ["T-1/R-1"]);
  assert.equal(b.task().repros.find((r) => r.id === "R-2").status, "retired");
  assert.ok(b.task().repro_notes.some((x) => x.from_repro === "R-2"));
});

test("P-4.9 an AC with an unprovable reason needs no receipt: accepted succeeds on a green lane without one", async () => {
  const b = await returnedProposed({ unprovable: { "AC-1": "the fixture has no deployment for it" } });
  assert.equal(rowOf(b.lane(b.laneId)).runtime_evidence?.["AC-1"], undefined);
  const out = await b.accept();
  assert.equal(out.status, "done");
});

// ---------------------------------------------------------------- AC-5

test("P-5.1 an empty or blank reason is refused naming reason, with nothing written", async () => {
  const b = await returnedProposed();
  await assertUnchanged(b, () => b.accept("T-1", ""), /reason/);
  await assertUnchanged(b, () => b.accept("T-1", "   "), /reason/);
  assert.equal(b.task().status, "returned");
});

test("P-5.2 a returned task whose latest iteration left an AC check red is refused naming the check command", async () => {
  const b = await build();
  await b.route(["T-1"]);
  const it = await b.iterate("T-1", "echo unrelated > other.txt");
  assert.equal(it.rec.lane_status, "returned", JSON.stringify(it.rec));
  await assertUnchanged(b, () => b.accept(), /test -f src\/f1\.txt/);
});

test("P-5.3 a failed reproduction row: accepted without runtime (filed as a note), refused with runtime; an AC container failure is refused", async () => {
  const off = await returnedAfterRepros({ ids: ["R-1"], fix: false, runtimeOff: true });
  assert.equal(off.two.rec.lane_status, "returned");
  await off.accept();
  assert.equal(off.task().status, "done");
  assert.equal(off.task().repros.find((r) => r.id === "R-1").status, "retired");
  assert.ok(off.task().repro_notes.some((x) => x.from_repro === "R-1"));

  const ac = await build({ claims: ["AC-1"] });
  ac.docker.setControl({ exec: [] });
  await ac.route(["T-1"]);
  const it = await ac.iterate("T-1", EXEC["T-1"]);
  assert.equal(it.rec.lane_status, "returned", JSON.stringify(it.rec));
  assert.ok(rowOf(ac.lane(it.lane.lane_id)).container_failures.some((f) => f.claim === "AC-1"));
  await assertUnchanged(ac, () => ac.accept(), /AC-1/);

  const host = await returnedAfterRepros({ ids: ["R-1"], fix: false });
  const msg = await assertUnchanged(host, () => host.accept(), /R-1/);
  assert.match(msg, /host/);
});

test("P-5.4 a pending task with no lane is refused: no lane iteration", async () => {
  const b = await build();
  await assertUnchanged(b, () => b.accept(), /no lane iteration/);
});

test("P-5.5 a lane between iterations is refused naming the lane and reset_lane; after reset_lane it is accepted", async () => {
  const b = await build({ cap: 2 });
  await b.route(["T-1"]);
  const it = await b.iterate("T-1", EXEC["T-1"]);
  await b.attest(it.lane.lane_id, answer("T-1", [block("R-1")]));
  assert.equal(b.lane(it.lane.lane_id).status, "checking");
  const msg = await assertUnchanged(b, () => b.accept(), /reset_lane/);
  assert.ok(msg.includes(it.lane.lane_id), msg);
  await call("reset_lane", { run_id: b.run.run_id, lane_id: it.lane.lane_id });
  const out = await b.accept();
  assert.equal(out.status, "done");
});

test("P-5.6 a running lane with an earlier green iteration is refused naming the lane and reset_lane", async () => {
  const b = await build({ cap: 2 });
  await b.route(["T-1"]);
  const it = await b.iterate("T-1", EXEC["T-1"]);
  await b.attest(it.lane.lane_id, answer("T-1", [block("R-1")]));
  await call("assign_lane_iteration", { run_id: b.run.run_id, task_id: "T-1" });
  assert.equal(b.lane(it.lane.lane_id).status, "running");
  const msg = await assertUnchanged(b, () => b.accept(), /reset_lane/);
  assert.ok(msg.includes(it.lane.lane_id), msg);
});

test("P-5.7 a lane branch that moved after the recorded iteration is refused naming the branch, the recorded head and the branch's SHA", async () => {
  const b = await returnedProposed();
  const lane = b.lane(b.laneId);
  const moved = commitOnBranch(b.repo, lane.branch);
  const msg = await assertUnchanged(b, () => b.accept(), new RegExp(lane.branch.replace(/[/.]/g, "\\$&")));
  assert.ok(msg.includes(lane.last_head_sha) && msg.includes(moved), msg);
});

test("P-5.8 an accepted branch that moves: assign_wave_merge refuses before assignment, and lands exactly accepted_head after it", async () => {
  const b = await returnedProposed();
  await b.accept();
  const lane = b.lane(b.laneId);
  const moved = commitOnBranch(b.repo, lane.branch);
  const msg = await refused((async () => call("assign_wave_merge", { run_id: b.run.run_id }))());
  assert.ok(msg.includes(lane.id) && msg.includes(lane.accepted_head) && msg.includes(moved), msg);

  const c = await returnedProposed();
  await c.accept();
  const cl = c.lane(c.laneId);
  const a = await call("assign_wave_merge", { run_id: c.run.run_id });
  assert.equal(manifestOf(a).lanes.find((l) => l.id === cl.id).sha, cl.accepted_head);
  const later = commitOnBranch(c.repo, cl.branch);
  await outsideRunner(async () => runShell(a.command));
  await call("record_wave_merge", { run_id: c.run.run_id });
  assert.equal(c.lane(c.laneId).merged, true);
  assert.equal(spawnSync("git", ["-C", c.repo, "merge-base", "--is-ancestor", cl.accepted_head, c.integration()]).status, 0);
  assert.equal(spawnSync("git", ["-C", c.repo, "merge-base", "--is-ancestor", later, c.integration()]).status, 1);

  const d = await returnedProposed();
  await d.accept();
  const dl = d.lane(d.laneId);
  const da = await call("assign_wave_merge", { run_id: d.run.run_id });
  git(d.repo, "update-ref", `refs/heads/${dl.branch}`, git(d.repo, "rev-parse", d.integration()));
  await outsideRunner(async () => runShell(da.command));
  const result = read(read(d.run.state_file).waves.at(-1).merge_assigned.result_path);
  assert.ok(result.merged.some((m) => m.lane === dl.id), JSON.stringify(result));
  assert.ok(!result.already.some((m) => m.lane === dl.id), JSON.stringify(result));
  await call("record_wave_merge", { run_id: d.run.run_id });
  assert.equal(spawnSync("git", ["-C", d.repo, "merge-base", "--is-ancestor", dl.accepted_head, d.integration()]).status, 0);
});

test("P-5.9 a recorded result edited after recording is refused naming result_sha256; one with no attempt_id whose digest matches is accepted", async () => {
  const b = await returnedProposed();
  const row = rowOf(b.lane(b.laneId));
  const text = fs.readFileSync(row.result_path, "utf8");
  const json = JSON.parse(text);
  json.head_sha = `${json.head_sha.slice(0, -1)}${json.head_sha.endsWith("0") ? "1" : "0"}`;
  fs.writeFileSync(row.result_path, JSON.stringify(json, null, 2));
  assert.notEqual(sha256(JSON.stringify(JSON.parse(fs.readFileSync(row.result_path, "utf8")))), row.result_sha256);
  await assertUnchanged(b, () => b.accept(), /result_sha256/);

  const c = await returnedProposed();
  const cRow = rowOf(c.lane(c.laneId));
  const result = JSON.parse(fs.readFileSync(cRow.result_path, "utf8"));
  delete result.attempt_id;
  fs.writeFileSync(cRow.result_path, JSON.stringify(result, null, 2));
  c.edit((st) => { rowOf(st.lanes.find((l) => l.id === c.laneId)).result_sha256 = sha256(JSON.stringify(result)); });
  assert.equal((await c.accept()).status, "done");
});

test("P-5.10 a recorded row missing the receipt of one of its claims is refused naming the claim", async () => {
  const b = await returnedProposed();
  b.edit((st) => { delete rowOf(st.lanes.find((l) => l.id === b.laneId)).runtime_evidence["AC-1"]; });
  await assertUnchanged(b, () => b.accept(), /AC-1/);
});

test("P-5.11 a lane assigned and reset before any iteration was recorded is refused: no lane iteration", async () => {
  const b = await build();
  await b.route(["T-1"]);
  const lane = await call("assign_lane_iteration", { run_id: b.run.run_id, task_id: "T-1" });
  await call("reset_lane", { run_id: b.run.run_id, lane_id: lane.lane_id });
  assert.equal(b.lane(lane.lane_id).status, "interrupted");
  await assertUnchanged(b, () => b.accept(), /no lane iteration/);
});

test("P-5.12 a recorded row whose pin P-1.1 receipt is missing is refused naming P-1.1", async () => {
  const plan = `${planText({ steps: 1 })}\n## Pins\n\n- P-1.1 src/f1.txt exists after step 1.\n`;
  const b = await returnedProposed({ plan, claims: ["AC-1", "P-1.1"] });
  const row = rowOf(b.lane(b.laneId));
  assert.ok(row.runtime_evidence?.["AC-1"] && row.runtime_evidence?.["P-1.1"], JSON.stringify(row.runtime_evidence));
  b.edit((st) => { delete rowOf(st.lanes.find((l) => l.id === b.laneId)).runtime_evidence["P-1.1"]; });
  await assertUnchanged(b, () => b.accept(), /P-1\.1/);
});

test("P-5.13 a task with no AC whose row passed R-1 and failed R-2 on the host is refused naming R-2; R-1 stays verified", async () => {
  const plan = planText({ steps: 2 }).replace(/^\| AC-2 \| 2 \|.*\n/m, "");
  const b = await returnedAfterRepros({ task: "T-2", steps: 2, plan, claims: ["AC-1", "T-2"], ids: ["R-1", "R-2"], never: ["R-2"] });
  assert.deepEqual(b.task("T-2").ac_refs, []);
  const msg = await assertUnchanged(b, () => b.accept("T-2"), /R-2/);
  assert.match(msg, /host/);
  assert.equal(b.task("T-2").repros.find((r) => r.id === "R-1").status, "verified");
});

test("P-5.14 without runtime: an AC check that ran no tests, and a property check printing VIOLATED, are refused naming the check", async () => {
  const zeroPlan = planText({ steps: 1 }).replace("`test -f src/f1.txt`", "`node --test tests/one.test.mjs`").replace("[static_assertion]", "[behavioral_test]");
  const zero = await build({ plan: zeroPlan, runtimeOff: true });
  await zero.route(["T-1"]);
  const it = await zero.iterate("T-1", "mkdir -p src tests && echo 1 > src/f1.txt && printf 'export {};\\n' > tests/one.test.mjs");
  assert.equal(it.rec.lane_status, "returned", JSON.stringify(it.rec));
  const msg = await assertUnchanged(zero, () => zero.accept(), /node --test tests\/one\.test\.mjs/);
  assert.match(msg, /ran no tests/);

  // a new build refuses property pins, so the property row is the one a run from before that rule records: its check exited 0
  // and printed `P-1.1: VIOLATED` (check-delta's propertyResult), written into the recorded result with its digest
  const prop = await returnedProposed({ runtimeOff: true });
  const row = rowOf(prop.lane(prop.laneId));
  const result = JSON.parse(fs.readFileSync(row.result_path, "utf8"));
  const ac = result.checks.find((c) => c.ac === "AC-1");
  Object.assign(ac, { cmd: "formal/p/check.sh P-1.1", exit: 0, acceptance_valid: false, property: { outcomes: { "P-1.1": "VIOLATED" }, binding: { ok: true, problems: [] } },
    acceptance_reason: "the property check exited 0 but not every pin printed its holds line (P-1.1: VIOLATED)" });
  fs.writeFileSync(row.result_path, JSON.stringify(result, null, 2));
  prop.edit((st) => { rowOf(st.lanes.find((l) => l.id === prop.laneId)).result_sha256 = sha256(JSON.stringify(result)); });
  const pmsg = await assertUnchanged(prop, () => prop.accept(), /formal\/p\/check\.sh P-1\.1/);
  assert.match(pmsg, /VIOLATED/);
});

// ---------------------------------------------------------------- AC-6 (the legacy shape of i-96bfa22d's T-3)

test("P-6.2 legacy runtime no-AC shape: accepted lands the branch with R-1 and R-2 as merge checks, files R-3, and T-2 routes", async () => {
  const plan = planText({ steps: 2 }).replace(/^\| AC-1 \| 1 \|.*\n/m, "")
    .replace("2. **Add file 2.** Files: `src/f2.txt`.\n   Depends on: none", "2. **Add file 2.** Files: `src/f2.txt`.\n   Depends on: step 1");
  const b = await returnedAfterRepros({ steps: 2, plan, claims: ["T-1", "AC-2"], ids: ["R-1", "R-2"], last: "R-3" });
  b.edit((st) => { st.stakes = []; });
  assert.deepEqual(b.task().ac_refs, []);
  assert.deepEqual(b.task().local_checks, []);
  assert.ok(Object.hasOwn(b.state().runtime.checks, "T-1"));
  assert.deepEqual(b.task("T-2").depends_on, ["T-1"]);
  const lane = b.lane(b.laneId);
  assert.equal(lane.history.at(-1).attest, "PARTIAL");
  const row = rowOf(lane);
  assert.equal(row.all_passed, true);
  assert.deepEqual(Object.keys(row.runtime_evidence).sort(), ["R-1", "R-2"]);
  assert.deepEqual(b.task().repros.map((r) => [r.id, r.status]), [["R-1", "verified"], ["R-2", "verified"], ["R-3", "proposed"]]);

  await b.accept();
  const note = b.task().repro_notes.find((x) => x.from_repro === "R-3");
  assert.equal(note.id, "N-1");

  const a = await call("assign_wave_merge", { run_id: b.run.run_id });
  const manifest = manifestOf(a);
  assert.ok(manifest.lanes.some((l) => l.branch === lane.branch));
  const reproRows = manifest.checks.merge.filter((m) => m.repro);
  assert.deepEqual(reproRows.map((m) => m.repro).sort(), ["T-1/R-1", "T-1/R-2"]);
  await outsideRunner(async () => runShell(a.command));
  const derived = reproRows.map((m) => commandClaim(m.cmd));
  const missing = await refused((async () => call("record_wave_merge", { run_id: b.run.run_id }))());
  for (const claim of derived) assert.ok(missing.includes(claim), `${claim} in: ${missing}`);

  b.docker.setControl({ exec: execRules([...b.claims, "R-1", "R-2", ...derived]) });
  const dep = await call("start_deployment", { run_id: b.run.run_id });
  for (const claim of derived) {
    const taken = await call("run_claim_check", { run_id: b.run.run_id, deployment_id: dep.deployment_id, claim, service: "web",
      argv: ["echo", `${claim}: ok`], expected: `${claim}: ok`, observation: `${claim} holds` });
    assert.equal(taken.outcome, "verified", JSON.stringify(taken));
  }
  await call("stop_deployment", { run_id: b.run.run_id, deployment_id: dep.deployment_id });
  await call("record_wave_merge", { run_id: b.run.run_id });
  assert.equal(b.lane(b.laneId).merged, true);
  driver.gateOpen(b.run);
  const routed = await b.route(["T-2"]);
  assert.deepEqual(routed.picked, ["T-2"], JSON.stringify(routed));
});
