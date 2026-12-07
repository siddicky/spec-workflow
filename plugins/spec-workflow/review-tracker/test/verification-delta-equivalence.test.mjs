// One delta rule for host and container (AC-3): the host `verificationDelta` (judged through record_wave_merge on a
// synthetic run state) and the container `check` (the deployment store against the fake docker) judge the same
// baseline/candidate pair the same way, with the same new failure lines, and neither keeps a private comparator.
//
// Every case that calls the tracker or the deployment store runs in a child process of this file (`--case <json>`),
// handled here before any test registers: the child exits 0 when the case holds, 1 when it does not.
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
    const { failureEvidence } = await import(CHECK_DELTA);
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
    const environment = { fingerprint: "fp-equivalence", dependencies: { traversal_complete: true } };
    const hostRow = (name, log) => {
      const file = path.join(a.result_path, "..", name);
      fs.writeFileSync(file, log.text);
      const evidence = failureEvidence(file);
      return { cmd: CMD, exit: log.exit, timed_out: false, log: file, sigs: log.exit === 0 ? [] : evidence.sigs, setup_succeeded: true,
        failure_evidence: evidence, environment };
    };
    realign.write(a.result_path, { wave: 1, base_sha: sha, head_sha: sha, merged: [], already: [], conflicts: [], errors: [],
      baseline: [hostRow("baseline-1.log", base)], verification: [hostRow("candidate-1.log", cand)], merge_checks: [], local_checks: [] });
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
      const fields = { claim: "AC-1", base_commit: "a".repeat(40), sigs: probed.sigs, capped: probed.capped, truncated: probed.truncated, environment: probed.environment, comparator: 1 };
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
  } else if (c.kind === "sentinel") {
    want(host.recorded.all_checks_passed === false, `recorded all_checks_passed ${host.recorded.all_checks_passed} after a refused delta`);
    want(host.verdict === "not verified", `host ${host.verdict} after a refused delta`);
    want(host.failingRow !== null && host.failingRow.kind === "verification", `no failing verification row after a refused delta: ${JSON.stringify(host.failingRow)}`);
    want(host.preexistingRow === null && host.mergeRow.preexisting === undefined, "a refused delta was recorded as pre-existing");
    want(host.mergeRow.delta_refused === "sentinel", `stored delta_refused ${JSON.stringify(host.mergeRow.delta_refused)} != "sentinel"`);
    want(Array.isArray(host.mergeRow.new_sigs) && host.mergeRow.new_sigs.length > 0, "a refused delta gave the host no credit-free failure lines");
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
const caseOf = (kind, family, basePicks, candPicks, opts = {}) => ({
  kind, family, baselineLog: render(family, basePicks), candidateLog: render(family, candPicks, opts), ...(opts.mock ? { mock: true } : {}),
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
});

test("P-3.4 a judgeDelta test double's refusal `sentinel` reaches both the host verificationDelta and the container check", () => {
  const child = runCase(caseOf("sentinel", "tsc", [0], [0], { mock: true }));
  assert.equal(child.status, 0, child.stderr);
});
