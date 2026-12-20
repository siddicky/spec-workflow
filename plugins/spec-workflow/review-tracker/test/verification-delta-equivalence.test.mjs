// One delta rule for host and container (AC-3): the host `verificationDelta` (judged through record_wave_merge on a
// synthetic run state) and the container `check` (the deployment store against the fake docker) judge the same
// baseline/candidate pair the same way, with the same new failure lines, and neither keeps a private comparator.
//
// Every property case (P-3.1) and every pin that compares the two paths runs in a child process of this file
// (`--case <json>`), handled here before any test registers: the child exits 0 when the case holds, 1 when it does not.
// The build pins (P-6.3, P-6.4) drive one new-rules build per case in this process.
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const CHECK_DELTA = pathToFileURL(path.join(HERE, "../bin/check-delta.mjs")).href;
const RUN = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
const EXPECTED = "AC-1: holds";
const CMD = "tsc --noEmit";

// ---- the generated failures and their signatures, written out here (never computed by the matcher under test)
const TSC = [
  { line: "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.", sig: "compiler:src/a.ts:TS2590:Expression produces a union type that is too complex to represent." },
  { line: "src/b.ts(1,1): error TS2590: Expression produces a union type that is too complex to represent.", sig: "compiler:src/b.ts:TS2590:Expression produces a union type that is too complex to represent." },
  { line: "src/a.ts(4,2): error TS2322: Type 'string' is not assignable to type 'boolean'.", sig: "compiler:src/a.ts:TS2322:Type 'string' is not assignable to type 'boolean'." },
  { line: "src/a.ts(5,1): error TS2304: Cannot find name 'foo'.", sig: "compiler:src/a.ts:TS2304:Cannot find name 'foo'." },
  { line: "src/c.ts(9,9): error TS7006: Parameter 'x' implicitly has an 'any' type.", sig: "compiler:src/c.ts:TS7006:Parameter 'x' implicitly has an 'any' type." },
  { line: "src/a.ts(3,7): error TS2590: Union too wide.", sig: "compiler:src/a.ts:TS2590:Union too wide." },
];
const JEST = [
  { name: "parser reads a header", message: "expected header" },
  { name: "parser reads a body", message: "expected body" },
  { name: "writer flushes", message: "flush never called" },
  { name: "writer closes", message: "close threw" },
].map((t) => ({ ...t, sig: `test:${t.name}:${t.message}` }));

// A log for a multiset of failures (indices into the family): its text, exit code and independently known signatures.
// An empty multiset is a clean run printing the claim's expected line (or, with `silent`, printing nothing useful).
function render(family, picks, { silent = false } = {}) {
  if (!picks.length) return { text: silent ? "done\n" : `${EXPECTED}\n`, exit: 0, sigs: [] };
  if (family === "tsc") {
    const n = picks.length;
    const summary = n === 1 ? "Found 1 error." : `Found ${n} errors.`;
    return { text: `${picks.map((i) => TSC[i].line).join("\n")}\n${summary}\n`, exit: 2, sigs: [...picks.map((i) => TSC[i].sig), n === 1 ? "Found <n> error." : "Found <n> errors."] };
  }
  const report = { numFailedTests: picks.length, testResults: [{ name: "suite", assertionResults: picks.map((i) => ({ status: "failed", fullName: JEST[i].name, title: JEST[i].name, failureMessages: [JEST[i].message] })) }] };
  return { text: JSON.stringify(report), exit: 1, sigs: picks.map((i) => JEST[i].sig) };
}

// the multiset difference candidate - baseline, written independently of signatureDelta
function multisetMinus(candidate, baseline) {
  const left = [...baseline];
  const out = [];
  for (const sig of candidate) {
    const at = left.indexOf(sig);
    if (at >= 0) left.splice(at, 1);
    else out.push(sig);
  }
  return out;
}
const sorted = (xs) => [...xs].sort();
const sameMultiset = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

// ---- the child: run one case against both paths and exit 0 when it holds
async function judgeBoth(c) {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const crypto = await import("node:crypto");
  const realign = await import("./helpers/realign.mjs");
  if (c.mock) {
    const { mock } = await import("node:test");
    const real = await import(CHECK_DELTA);
    mock.module(CHECK_DELTA, { namedExports: { ...real, judgeDelta: () => ({ ok: false, refused: "sentinel" }) } });
  }
  const root = realign.tmpRoot("rt-delta-equivalence-");
  try {
    process.env.REVIEW_TRACKER_NO_STDIO = "1";
    process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
    process.env.REVIEW_TRACKER_JEV_FAKE = "1";
    const { failureEvidence, environmentReceipt } = await import(CHECK_DELTA);
    const base = c.baselineLog, cand = c.candidateLog;

    // host: a build whose Verification command failed on the base, and a merge result row for the candidate
    const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
    setLegacyRules(true);
    const call = (name, args) => tools[name].run(args);
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo, { recursive: true });
    realign.git(repo, "init", "-q", "-b", "main");
    realign.git(repo, "config", "user.email", "fixture@localhost");
    realign.git(repo, "config", "user.name", "fixture");
    realign.write(path.join(repo, "README.md"), "base");
    realign.git(repo, "add", ".");
    realign.git(repo, "commit", "-qm", "base");
    const sha = realign.git(repo, "rev-parse", "HEAD");
    const plan = path.join(root, "fixture.plan.md");
    realign.write(plan, `# fixture\n> Status: APPROVED by user\n\n## Steps\n\n1. **Preserve existing readme.** Files: \`README.md\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- \`${CMD}\`\n`);
    const build = await call("create_impl_run", { plan_path: plan, repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } });
    await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
    await call("route_wave", { run_id: build.run_id, candidates: [] });
    const a = await call("assign_wave_merge", { run_id: build.run_id });
    // The host receipts of the two runs, as the runner computes them (environmentReceipt): the candidate's checkout either
    // is the base's, changed only a tracked lockfile, or runs under another setup command (a toolchain change).
    const shape = c.host ?? {};
    const baseEnvironment = environmentReceipt(repo, process.env.PATH, []);
    if (shape.candidate === "dependencies") realign.write(path.join(repo, "package-lock.json"), "{\"lockfileVersion\": 3}\n");
    const candidateEnvironment = environmentReceipt(repo, process.env.PATH, shape.candidate === "setup" ? ["npm ci"] : []);
    const hostRow = (name, log, environment, extra = () => ({})) => {
      const file = path.join(a.result_path, "..", name);
      fs.writeFileSync(file, log.text);
      const evidence = failureEvidence(file);
      return { cmd: CMD, exit: log.exit, timed_out: false, log: file, sigs: log.exit === 0 ? [] : evidence.sigs, setup_succeeded: true,
        failure_evidence: evidence, environment, ...extra(file) };
    };
    // a baseline row as the runner writes it now (the comparator and the log's digest), or as an older runner wrote it
    const baselineExtra = shape.shape === "older" ? () => ({})
      : (file) => ({ comparator: shape.comparator ?? 1, digest: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") });
    realign.write(a.result_path, { wave: 1, base_sha: sha, head_sha: sha, merged: [], already: [], conflicts: [], errors: [], changed_paths: [],
      baseline: [hostRow("baseline-1.log", base, baseEnvironment, baselineExtra)], verification: [hostRow("candidate-1.log", cand, candidateEnvironment)], merge_checks: [], local_checks: [] });
    const recorded = await call("record_wave_merge", { run_id: build.run_id });
    const state = realign.read(build.state_file);
    const mergeRow = state.waves.at(-1).merge.verification[0];
    const failingRow = recorded.failing.find((f) => f.cmd === CMD) ?? null;
    const preexistingRow = recorded.preexisting.find((p) => p.cmd === CMD) ?? null;
    const host = {
      verdict: recorded.all_checks_passed === true && !failingRow ? "verified" : "not verified",
      new_sigs: preexistingRow || cand.exit === 0 ? [] : (mergeRow.new_sigs ?? null),
      recorded, mergeRow, failingRow, preexistingRow,
      text: JSON.stringify({ recorded, mergeRow }),
    };

    // container: the baseline probed on the base, its record digested as the plan defines, then the candidate checked
    const { deploymentStore } = await import("../server/orbstack.mjs");
    realign.installFakeDocker(root, { exec: [
      { when: "baseline-run", status: base.exit, stdout: base.text },
      { when: "candidate-run", status: cand.exit, stdout: cand.text },
    ] });
    const stateDir = path.join(root, "orb-state");
    const target = realign.makeRepo(root, "candidate", { stateDir });
    const store = deploymentStore(stateDir);
    const deployment = await store.start(RUN, { key: "merge:1", repos: [{ dir: target }] });
    let receipt;
    try {
      const probed = await store.probe(RUN, deployment.deployment_id, { service: "web", argv: ["sh", "-c", "baseline-run"], expected: EXPECTED, observation: "base" }, 600);
      const fields = { claim: "AC-1", base_commit: "a".repeat(40), sigs: probed.sigs, capped: probed.capped, truncated: probed.truncated, environment: probed.environment, comparator: 1, ...(c.record ?? {}) };
      const canonical = JSON.stringify(Object.fromEntries(Object.keys(fields).sort().map((k) => [k, fields[k]])));
      const baseline = { ...fields, digest: crypto.createHash("sha256").update(canonical).digest("hex") };
      receipt = await store.check(RUN, { deployment_id: deployment.deployment_id, claim: "AC-1", service: "web", argv: ["sh", "-c", "candidate-run"],
        expected: EXPECTED, observation: "candidate", lifecycle: true, strategy: "baseline-delta", baseline }, 600);
    } finally { await store.stop(RUN, deployment.deployment_id).catch(() => {}); }
    const container = { verdict: receipt.outcome === "verified" ? "verified" : "not verified", outcome: receipt.outcome, reason: receipt.reason,
      new_sigs: receipt.new_signatures ?? [], text: JSON.stringify(receipt) };
    return { host, container };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function hostRecord(host, want, candidateExit, verdict) {
  const { recorded, mergeRow, failingRow, preexistingRow } = host;
  want(recorded.all_checks_passed === (verdict === "verified"), `recorded all_checks_passed ${recorded.all_checks_passed} for a ${verdict} candidate`);
  want(mergeRow.exit === candidateExit, `stored row exit ${mergeRow.exit} != ${candidateExit}`);
  if (verdict === "verified") {
    want(failingRow === null, `host reported a failing row for a verified candidate: ${JSON.stringify(failingRow)}`);
    want(mergeRow.delta_refused === undefined, `stored row carries delta_refused ${mergeRow.delta_refused}`);
    if (candidateExit === 0) {
      want(preexistingRow === null && mergeRow.preexisting === undefined, "a passing candidate was recorded as pre-existing");
      want(mergeRow.new_sigs === undefined, `a passing candidate stored new_sigs ${JSON.stringify(mergeRow.new_sigs)}`);
    } else {
      want(preexistingRow !== null && mergeRow.preexisting === true, "a candidate with no new failure line was not recorded as pre-existing");
      want(mergeRow.new_sigs === undefined, `a pre-existing row stored new_sigs ${JSON.stringify(mergeRow.new_sigs)}`);
    }
  } else {
    want(failingRow !== null && failingRow.kind === "verification" && failingRow.exit === candidateExit, `no failing verification row for the not verified candidate: ${JSON.stringify(failingRow)}`);
    want(preexistingRow === null && mergeRow.preexisting === undefined, "a failing candidate was recorded as pre-existing");
  }
}

function holds(c, { host, container }) {
  const problems = [];
  const want = (ok, what) => { if (!ok) problems.push(what); };
  if (c.kind === "equivalence") {
    const expectedNew = c.candidateLog.exit === 0 ? [] : multisetMinus(c.candidateLog.sigs, c.baselineLog.sigs);
    const expectedVerdict = c.candidateLog.exit === 0 || expectedNew.length === 0 ? "verified" : "not verified";
    hostRecord(host, want, c.candidateLog.exit, expectedVerdict);
    if (expectedVerdict === "not verified") {
      want(Array.isArray(host.mergeRow.new_sigs) && sameMultiset(host.mergeRow.new_sigs, expectedNew), `stored new_sigs ${JSON.stringify(host.mergeRow.new_sigs)} != independent ${JSON.stringify(expectedNew)}`);
      want(host.mergeRow.delta_refused === undefined, `stored row carries delta_refused ${host.mergeRow.delta_refused}`);
    }
    want(host.verdict === container.verdict, `host ${host.verdict} != container ${container.verdict} (${container.reason})`);
    want(JSON.stringify(host.new_sigs) === JSON.stringify(container.new_sigs), `new_sigs differ: host ${JSON.stringify(host.new_sigs)} container ${JSON.stringify(container.new_sigs)}`);
    want(Array.isArray(container.new_sigs) && sameMultiset(container.new_sigs, expectedNew), `new_sigs ${JSON.stringify(container.new_sigs)} != independent ${JSON.stringify(expectedNew)}`);
    want(container.verdict === expectedVerdict, `verdict ${container.verdict} != independent ${expectedVerdict}`);
  } else if (c.kind === "passing-baseline") {
    const expected = c.candidateLog.exit === 0 ? "verified" : "not verified";
    want(host.recorded.all_checks_passed === (expected === "verified"), `recorded all_checks_passed ${host.recorded.all_checks_passed} != absolute ${expected}`);
    want(host.verdict === expected, `host ${host.verdict} != absolute ${expected}`);
    want(container.verdict === expected, `container ${container.verdict} != absolute ${expected} (${container.reason})`);
  } else if (c.kind === "silent-clean") {
    hostRecord(host, want, 0, "verified");
    want(host.verdict === "verified", `host ${host.verdict}`);
    want(container.outcome === "blocked" && container.reason === "expected assertion output absent", `container ${container.outcome}: ${container.reason}`);
  } else if (c.kind === "refused") {
    want(host.recorded.all_checks_passed === false, `recorded all_checks_passed ${host.recorded.all_checks_passed} after a refused delta`);
    want(host.failingRow !== null && host.failingRow.kind === "verification", `no failing verification row after a refused delta: ${JSON.stringify(host.failingRow)}`);
    want(host.preexistingRow === null && host.mergeRow.preexisting === undefined, "a refused delta was recorded as pre-existing");
    want(host.mergeRow.delta_refused === c.reason, `host delta_refused ${JSON.stringify(host.mergeRow.delta_refused)} != ${JSON.stringify(c.reason)}`);
    want(container.outcome === "blocked" && container.reason === c.reason, `container ${container.outcome}: ${container.reason}`);
    want(JSON.stringify(host.mergeRow.new_sigs ?? []) === JSON.stringify(container.new_sigs), `refused new_sigs differ: host ${JSON.stringify(host.mergeRow.new_sigs)} container ${JSON.stringify(container.new_sigs)}`);
  } else if (c.kind === "older-row") {
    hostRecord(host, want, c.candidateLog.exit, c.verdict);
    if (c.verdict !== "verified") {
      want(host.mergeRow.delta_refused === undefined, `an older row stored delta_refused ${host.mergeRow.delta_refused}`);
      if (c.newSigs) want(Array.isArray(host.mergeRow.new_sigs) && sameMultiset(host.mergeRow.new_sigs, c.newSigs), `an older row stored new_sigs ${JSON.stringify(host.mergeRow.new_sigs)} != ${JSON.stringify(c.newSigs)}`);
      else want(host.mergeRow.new_sigs === undefined, `an older row outside delta stored new_sigs ${JSON.stringify(host.mergeRow.new_sigs)}`);
    }
  } else if (c.kind === "parity") {
    want(host.verdict === container.verdict, `host ${host.verdict} != container ${container.verdict} (${container.reason})`);
    want(container.verdict === c.verdict, `container ${container.verdict} != expected ${c.verdict} (${container.reason})`);
    want(JSON.stringify(host.mergeRow.new_sigs ?? []) === JSON.stringify(container.new_sigs), `new_sigs differ: host ${JSON.stringify(host.mergeRow.new_sigs)} container ${JSON.stringify(container.new_sigs)}`);
    want(host.mergeRow.delta_refused === undefined || host.mergeRow.delta_refused === container.reason, `host refused ${JSON.stringify(host.mergeRow.delta_refused)}, container ${JSON.stringify(container.reason)}`);
  } else if (c.kind === "sentinel") {
    want(host.recorded.all_checks_passed === false, `recorded all_checks_passed ${host.recorded.all_checks_passed} after a refused delta`);
    want(host.verdict === "not verified", `host ${host.verdict} after a refused delta`);
    want(host.failingRow !== null && host.failingRow.kind === "verification", `no failing verification row after a refused delta: ${JSON.stringify(host.failingRow)}`);
    want(host.preexistingRow === null && host.mergeRow.preexisting === undefined, "a refused delta was recorded as pre-existing");
    want(host.mergeRow.delta_refused === "sentinel", `stored delta_refused ${JSON.stringify(host.mergeRow.delta_refused)} != "sentinel"`);
    want(JSON.stringify(host.mergeRow.new_sigs ?? []) === JSON.stringify(container.new_sigs), `refused new_sigs differ: host ${JSON.stringify(host.mergeRow.new_sigs)} container ${JSON.stringify(container.new_sigs)}`);
    want(container.outcome === "blocked" && container.reason === "sentinel", `container ${container.outcome}: ${container.reason}`);
  }
  return problems;
}

const caseAt = process.argv.indexOf("--case");
if (caseAt >= 0) {
  const c = JSON.parse(process.argv[caseAt + 1]);
  let code = 1;
  try {
    const problems = holds(c, await judgeBoth(c));
    if (problems.length) console.error(problems.join("\n"));
    code = problems.length ? 1 : 0;
  } catch (err) { console.error(err?.stack ?? err); }
  process.exit(code);
}

// ---- the parent: the pins
const { default: test } = await import("node:test");
const { default: assert } = await import("node:assert/strict");
const { fc, runProperty } = await import("./helpers/pbt.mjs");

function runCase(c) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const flags = c.mock ? ["--experimental-test-module-mocks", "--no-warnings"] : [];
  return spawnSync(process.execPath, [...flags, SELF, "--case", JSON.stringify(c)], { env, encoding: "utf8", timeout: 120000 });
}
// Unless a case says otherwise, the host rows are those of a current runner and the candidate's checkout changed only a
// tracked lockfile: a dependency change is source, never a reason to refuse delta (spec D21).
const caseOf = (kind, family, basePicks, candPicks, opts = {}) => ({
  kind, family, baselineLog: render(family, basePicks), candidateLog: render(family, candPicks, opts), ...(opts.mock ? { mock: true } : {}),
  host: opts.host ?? { candidate: "dependencies" }, ...(opts.record ? { record: opts.record } : {}),
});

test("P-3.1 host verificationDelta and container check give the same verdict and new_sigs, equal to the independent multiset difference", () => {
  const pairs = fc.oneof(
    fc.tuple(fc.constant("tsc"), fc.array(fc.nat(TSC.length - 1), { minLength: 1, maxLength: 30 }), fc.array(fc.nat(TSC.length - 1), { minLength: 0, maxLength: 30 })),
    fc.tuple(fc.constant("jest"), fc.array(fc.nat(JEST.length - 1), { minLength: 1, maxLength: 30 }), fc.array(fc.nat(JEST.length - 1), { minLength: 0, maxLength: 30 })),
  );
  const holdsInChild = ([family, base, cand]) => {
    const child = runCase(caseOf("equivalence", family, base, cand));
    if (child.status !== 0) console.error(child.stderr);
    return child.status === 0;
  };
  runProperty("P-3.1 delta equivalence", pairs, holdsInChild, { numRuns: 12 });
  // control: a predicate that never ran the case could not tell this one fails (its child exits 1)
  const broken = ([family, base, cand]) => runCase({ ...caseOf("equivalence", family, base, cand), baselineLog: { ...render(family, base), sigs: ["never-a-signature"] } }).status === 0;
  runProperty("P-3.1 delta equivalence (control)", fc.constant(["tsc", [0], [0, 2]]), broken, { expectFailure: true, numRuns: 1 });

  // a passing baseline: only the absolute verdict is asserted, on both paths
  const passing = runCase({ kind: "passing-baseline", family: "tsc", baselineLog: render("tsc", []), candidateLog: render("tsc", [0]) });
  assert.equal(passing.status, 0, passing.stderr);
  // a clean candidate that exits 0 without the expected line: host verified, container blocked
  const silent = runCase(caseOf("silent-clean", "tsc", [0], [], { silent: true }));
  assert.equal(silent.status, 0, silent.stderr);
  // a candidate that is not a plain recognized failure (a non-run, a cut log, an infrastructure error, unrecognized output,
  // a capped list): the same verdict, the same new failure lines and the same refusal on both paths
  const base = render("tsc", [0]);
  const many = Array.from({ length: 205 }, (_, i) => `src/m${i}.ts(1,1): error TS2304: Cannot find name 'n${i}'.`).join("\n");
  const candidates = [
    { text: `${base.text}0 passing\n`, exit: 2 },
    { text: `${base.text}diagnostics truncated\n`, exit: 2 },
    { text: `${base.text}connect ECONNREFUSED 127.0.0.1:5432\n`, exit: 2 },
    { text: "Segmentation fault (core dumped)\n", exit: 139 },
    { text: `${many}\nFound 205 errors.\n`, exit: 2 },
  ];
  for (const candidateLog of candidates) {
    const child = runCase({ kind: "parity", family: "tsc", baselineLog: base, candidateLog, verdict: "not verified", host: { candidate: "dependencies" } });
    assert.equal(child.status, 0, `${JSON.stringify(candidateLog.text.slice(-60))}: ${child.stderr}`);
  }
});

test("P-3.4 a judgeDelta test double's refusal `sentinel` reaches both the host verificationDelta and the container check", () => {
  const child = runCase(caseOf("sentinel", "tsc", [0], [0], { mock: true }));
  assert.equal(child.status, 0, child.stderr);
});

test("P-6.1 a baseline recorded under another comparator gets no delta credit on the host or in the container; an older host row is judged as before", () => {
  const refused = runCase({ ...caseOf("refused", "tsc", [0], [0], { host: { comparator: 0 }, record: { comparator: 0 } }), reason: "comparator changed" });
  assert.equal(refused.status, 0, refused.stderr);
  const olderSame = runCase({ ...caseOf("older-row", "tsc", [0], [0], { host: { shape: "older" } }), verdict: "verified" });
  assert.equal(olderSame.status, 0, olderSame.stderr);
  const olderNew = runCase({ ...caseOf("older-row", "tsc", [0], [0, 2], { host: { shape: "older" } }), verdict: "not verified", newSigs: ["Found <n> errors.", TSC[2].sig] });
  assert.equal(olderNew.status, 0, olderNew.stderr);
  // an older row whose full fingerprint moved (here a lockfile) is outside delta, as it was: no credit, no refusal named
  const olderDrift = runCase({ ...caseOf("older-row", "tsc", [0], [0], { host: { shape: "older", candidate: "dependencies" } }), verdict: "not verified" });
  assert.equal(olderDrift.status, 0, olderDrift.stderr);
});

test("P-6.2 a toolchain change on the host and another approved environment in the container refuse delta with `environment changed`; a lockfile change alone does not", () => {
  const refused = runCase({ ...caseOf("refused", "tsc", [0], [0], { host: { candidate: "setup" }, record: { environment: "f".repeat(64) } }), reason: "environment changed" });
  assert.equal(refused.status, 0, refused.stderr);
  const lockfileOnly = runCase(caseOf("equivalence", "tsc", [0], [0], { host: { candidate: "dependencies" } }));
  assert.equal(lockfileOnly.status, 0, lockfileOnly.stderr);
});

// ---- the build pins (P-6.3, P-6.4): a new-rules build in this process, with the fake docker and a fake host `npm`
const TS2590 = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.";
const RED_TSC = `${TS2590}\nFound 1 error.\n`;
let flow = null;
async function buildFlow() {
  if (flow) return flow;
  const fs = await import("node:fs");
  const realign = await import("./helpers/realign.mjs");
  const root = realign.tmpRoot("rt-delta-equivalence-build-");
  const stateDir = path.join(root, "state");
  fs.mkdirSync(path.join(root, "home"));
  Object.assign(process.env, {
    HOME: path.join(root, "home"), REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: path.join(HERE, "..", "companions"),
  });
  for (const k of ["TYPESAFE_API_KEY", "REVIEW_TRACKER_JEV_FAKE", "SPEC_RALPH_EXECUTOR_CMD"]) delete process.env[k];
  const { tools } = await import("../server/review-tracker.mjs");
  const { commandClaim } = await import("../server/orbstack.mjs");
  const dock = realign.installFakeDocker(root, {});
  const call = (name, args) => tools[name].run(args);
  // a fake `npm` first on PATH: its first run (the merge's baseline, on the base) prints `base`, every later one `merged`
  const fakeNpm = (name, { base, merged = base }) => {
    const dir = path.join(root, `npm-${name}`);
    realign.write(path.join(dir, "base.out"), base);
    realign.write(path.join(dir, "merged.out"), merged);
    realign.write(path.join(dir, "npm"), `#!/bin/sh\necho "$*" >> "${dir}/calls.log"\nif [ "$(wc -l < "${dir}/calls.log")" -le 1 ]; then cat "${dir}/base.out"; else cat "${dir}/merged.out"; fi\nexit 2\n`);
    fs.chmodSync(path.join(dir, "npm"), 0o755);
    process.env.PATH = `${dir}${path.delimiter}${process.env.PATH}`;
  };
  const build = async (name, probe) => {
    const repo = realign.makeRepo(root, name, { stateDir });
    const plan = path.join(root, `${name}.plan.md`);
    realign.write(plan, `# fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n### Step 1. Keep the readme\nDepends on: none\nFiles: \`src/f1.txt\`\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- \`npm run typecheck\`\n`);
    const claim = commandClaim("npm run typecheck");
    const run = await realign.createNewRulesBuild(tools, root, {
      repo, plan, runtime: { checks: Object.fromEntries(["AC-1", claim].map((c) => [c, realign.checkFor(c)])) },
      params: { preflight_verification: true }, probes: { [claim]: probe },
    });
    return { repo, run, claim };
  };
  const firstMerge = async (run) => {
    await call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
    await call("route_wave", { run_id: run.run_id, candidates: [] });
    const assigned = await call("assign_wave_merge", { run_id: run.run_id });
    const ran = spawnSync("/bin/sh", ["-c", assigned.command], { encoding: "utf8", timeout: 120000, env: process.env });
    assert.equal(ran.status, 0, ran.stderr);
    return assigned;
  };
  flow = { fs, realign, tools, call, dock, fakeNpm, build, firstMerge, stateDir };
  return flow;
}

test("P-6.3 a preflight probe whose output says diagnostics were omitted stores a truncated baseline, and the first merge's container check gets no delta credit", async () => {
  const { realign, call, dock, fakeNpm, build, firstMerge, stateDir } = await buildFlow();
  const diagnostics = ["src/a.ts(1,1): error TS2304: Cannot find name 'a'.", "src/a.ts(2,1): error TS2304: Cannot find name 'b'.", "src/a.ts(3,1): error TS2304: Cannot find name 'c'."];
  const visible = `${diagnostics.join("\n")}\nFound 3 errors.\n`;
  fakeNpm("p63", { base: visible });
  const { run, claim } = await build("p63", { exit: 2, output: `${diagnostics.join("\n")}\n... 40 more diagnostics omitted\n` });
  const [record] = realign.read(run.state_file).verification_baseline_container;
  assert.equal(record.claim, claim);
  assert.equal(record.truncated, true);
  dock.setControl({ exec: [{ when: `web echo ${claim}: ok`, status: 2, stdout: visible }, { when: "web echo AC-1: ok", stdout: "AC-1: ok\n" }] });
  await firstMerge(run);
  await assert.rejects(call("record_wave_merge", { run_id: run.run_id }), (err) => err.message.includes(claim));
  const receipt = realign.receiptsOf(stateDir, run.run_id).filter((r) => r.claim === claim).at(-1);
  assert.equal(receipt.outcome, "blocked");
  assert.equal(receipt.reason, "evidence incomplete");
  dock.setControl({});
});

test("P-6.4 a fix task's delta check carries the baseline's toolchain fingerprint, so a lockfile change on the branch keeps its delta credit; an older row keeps its full fingerprint", async () => {
  const { fs, realign, call, dock, fakeNpm, build, firstMerge } = await buildFlow();
  const { environmentReceipt, applyDelta } = await import(CHECK_DELTA);
  const TS2322 = "src/b.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.";
  // a fix task's lane, from a merge whose host typecheck added a failure line; `older` strips the baseline row back to
  // what an older tracker wrote before the lane is assigned
  const fixLane = async (name, { older = false } = {}) => {
    fakeNpm(name, { base: RED_TSC, merged: `${TS2590}\n${TS2322}\nFound 1 error.\n` });
    const { run, claim } = await build(name, { exit: 2, output: RED_TSC });
    dock.setControl({ exec: [{ when: `web echo ${claim}: ok`, status: 2, stdout: RED_TSC }, { when: "web echo AC-1: ok", stdout: "AC-1: ok\n" }] });
    await firstMerge(run);
    let recorded = await call("record_wave_merge", { run_id: run.run_id });
    // a failing merge is verified again (at most twice) before its failure becomes a fix task
    for (let attempt = 0; attempt < 2 && realign.read(run.state_file).waves.at(-1).verification_retry; attempt++) {
      const retry = await call("retry_wave_verification", { run_id: run.run_id });
      const ran = spawnSync("/bin/sh", ["-c", retry.command], { encoding: "utf8", timeout: 120000, env: process.env });
      assert.equal(ran.status, 0, ran.stderr);
      recorded = await call("record_wave_merge", { run_id: run.run_id });
    }
    assert.equal(recorded.all_checks_passed, false);
    const state = realign.read(run.state_file);
    const fix = state.tasks.find((t) => (t.local_checks ?? []).some((c) => c.cmd === "npm run typecheck" && Number.isInteger(c.delta_of)));
    assert.ok(fix, `a fix task holds the typecheck's delta check: ${JSON.stringify(state.tasks.map((t) => t.title))}`);
    const baselineRow = state.verification_baseline.checks[0];
    const environment = state.environments[baselineRow.environment_ref];
    if (older) {
      delete environment.toolchain_fingerprint;
      delete baselineRow.comparator;
      delete baselineRow.digest;
    }
    const w = state.waves.at(-1);
    w.gate = { cycle: w.n, status: "OPEN", no_review: "test fixture" };
    realign.write(run.state_file, state);
    await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: fix.id }] });
    const lane = await call("assign_lane_iteration", { run_id: run.run_id, task_id: fix.id });
    const checksFile = realign.read(run.state_file).lanes.find((l) => l.id === lane.lane_id).checks_file;
    const check = realign.read(checksFile).find((c) => c.cmd === "npm run typecheck" && Number.isInteger(c.delta_of));
    dock.setControl({});
    return { state, environment, check, checkout: checkoutOf(run), pathEnv: state.path_env ?? process.env.PATH };
  };
  const checkoutOf = (run) => {
    const dir = path.join(realign.tmpRoot("rt-p64-checkout-"), "repo");
    spawnSync("git", ["clone", "-q", realign.read(run.state_file).repo, dir], { encoding: "utf8" });
    return dir;
  };
  const candidateRow = (dir, environment) => {
    const log = path.join(realign.tmpRoot("rt-p64-log-"), "candidate.log");
    fs.writeFileSync(log, RED_TSC);
    return { cmd: "npm run typecheck", exit: 2, timed_out: false, log, environment };
  };

  const current = await fixLane("p64");
  assert.equal(current.check.baseline_environment, current.environment.toolchain_fingerprint);
  assert.equal(current.check.baseline_environment_kind, "toolchain");
  // a checkout of the fix task's branch after it changed a tracked lockfile
  const changed = current.checkout;
  realign.write(path.join(changed, "package-lock.json"), "{\"lockfileVersion\": 3, \"packages\": {}}\n");
  realign.git(changed, "config", "user.email", "fixture@localhost");
  realign.git(changed, "config", "user.name", "fixture");
  realign.git(changed, "add", "package-lock.json");
  realign.git(changed, "commit", "-qm", "lock dependencies");
  const changedEnvironment = environmentReceipt(changed, current.pathEnv, []);
  assert.notEqual(changedEnvironment.fingerprint, current.environment.fingerprint, "the lockfile changed the full fingerprint");
  const judged = applyDelta(current.check, candidateRow(changed, changedEnvironment));
  assert.equal(judged.delta_ok, true, JSON.stringify(judged));
  assert.equal(judged.delta_incomplete, undefined);

  const older = await fixLane("p64-older", { older: true });
  assert.equal(older.check.baseline_environment, older.environment.fingerprint);
  assert.equal(older.check.baseline_environment_kind, undefined);
  const unchanged = older.checkout;
  const unchangedEnvironment = environmentReceipt(unchanged, older.pathEnv, []);
  assert.equal(unchangedEnvironment.fingerprint, older.environment.fingerprint, "an unchanged environment has the baseline's full fingerprint");
  const judgedOlder = applyDelta(older.check, candidateRow(unchanged, unchangedEnvironment));
  assert.equal(judgedOlder.delta_ok, true, JSON.stringify(judgedOlder));
  assert.equal(judgedOlder.delta_incomplete, undefined);
});

test("a fix check whose candidate ran no test gets no delta credit, as the host merge and the container refuse it", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { applyDelta, checkPassed, failureSignatures } = await import(CHECK_DELTA);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-fix-non-run-"));
  try {
    const base = render("tsc", [0]);
    const baselineLog = path.join(dir, "baseline.log");
    const candidateLog = path.join(dir, "candidate.log");
    fs.writeFileSync(baselineLog, base.text);
    fs.writeFileSync(candidateLog, `${base.text}0 passing\n`);
    const judged = applyDelta({ cmd: CMD, delta_of: 0, baseline_sigs: failureSignatures(baselineLog), baseline_complete: true, baseline_comparator: 1 }, { exit: 2, log: candidateLog });
    assert.notEqual(judged.delta_ok, true, JSON.stringify(judged));
    assert.equal(checkPassed(judged), false);
    const same = applyDelta({ cmd: CMD, delta_of: 0, baseline_sigs: failureSignatures(baselineLog), baseline_complete: true, baseline_comparator: 1 }, { exit: 2, log: baselineLog });
    assert.equal(same.delta_ok, true, JSON.stringify(same));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
