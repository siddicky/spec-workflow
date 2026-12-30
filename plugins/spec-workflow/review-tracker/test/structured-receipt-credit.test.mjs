import assert from "node:assert/strict";
import path from "node:path";
import { after, test } from "node:test";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  createNewRulesBuild,
  drivers,
  execRules,
  git,
  installFakeDocker,
  makeRepo,
  read,
  receiptsOf,
  runtimeFor,
  write,
} from "./helpers/realign.mjs";

// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
// The hook comes first, or `node --test` reports none of this file's tests.
let env;
after(() => env.cleanup());
env = setupTestEnv("rt-structured-receipt-");

const { tools } = await import("../server/review-tracker.mjs");
const { synthesizeCheckArgv } = await import("../server/runtime-proof-batch.mjs");
const D = drivers(tools);

const EXPECTED = "AC-1 passed";
const PHP = { service: "web", runner: "php-assert", files: ["a_test.php"], expected: EXPECTED, observation: "AC-1 holds" };
const VITEST = { service: "web", runner: "vitest", files: ["a.test.mjs"], pins: ["P-1.1"], expected: EXPECTED, observation: "AC-1 holds" };
const OWN_ARGV = { service: "web", argv: ["echo", EXPECTED], expected: EXPECTED, observation: "AC-1 holds" };

const SHARED = (id) => ({ service: "web", argv: ["run-suite"], expected: `${id} passed`, observation: `${id} holds` });
const control = {
  exec: [
    { when: "run-suite", stdout: "AC-1 passed\nP-1.1 passed\n" },
    { when: "php 'a_test.php'", stdout: `3 assertions, 0 failures\n${EXPECTED}\n` },
    { when: "npx vitest run 'a.test.mjs'", stdout: `${EXPECTED}\n` },
    { when: `echo ${EXPECTED}`, stdout: `${EXPECTED}\n` },
    ...execRules(["P-1.1", "T-1"]),
  ],
};
const docker = installFakeDocker(env.root, control);

const PLAN = `# fixture plan
> Status: APPROVED by user on 2026-12-27

## Steps

### Step 1. Add the file
Depends on: none
Files: \`src/f1.txt\`

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [new] \`test -f src/f1.txt\` |

## Pins

- P-1.1 [AC-1.E1] the file is there
`;
const SPEC = `# fixture spec

## Acceptance criteria

- AC-1 the file is there.

\`\`\`contract
ac: AC-1
ensures:
  E1: "the file is there"
\`\`\`
`;

async function startBuild(name, checks) {
  const dir = path.join(env.root, name);
  const repo = makeRepo(dir, "repo", { stateDir: env.stateDir });
  const plan = path.join(dir, "build.plan.md");
  write(plan, PLAN);
  write(path.join(dir, "build.md"), SPEC);
  const runtime = runtimeFor(["P-1.1"]);
  Object.assign(runtime.checks, checks);
  const run = await createNewRulesBuild(tools, dir, { repo, plan, runtime });
  await D.call("route_wave", { run_id: run.run_id, candidates: ["T-1"] });
  return { run, ...await D.iterate(run, "T-1", "mkdir -p src && echo ok > src/f1.txt") };
}

async function mergedBuild(name, check) {
  const { run, lane, rec } = await startBuild(name, { "AC-1": check });
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  await D.attest(run, lane.lane_id, "T-1", "FIXED");
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  const head = git(path.join(path.dirname(run.state_file), "worktrees", "_merge"), "rev-parse", "HEAD");
  return { run, head };
}

const builds = new Map();
const buildWith = (name, check) => {
  if (!builds.has(name)) builds.set(name, mergedBuild(name, check));
  return builds.get(name);
};

async function clauseOf(run) {
  const { contract_obligations: obligations } = await D.call("impl_status", { run_id: run.run_id });
  return obligations.find(({ id }) => id === "AC-1.E1");
}

function mergeReceipt(run) {
  const found = receiptsOf(env.stateDir, run.run_id).filter((r) => r.claim === "AC-1" && r.target.startsWith("merge:"));
  assert.equal(found.length, 1);
  assert.equal(found[0].outcome, "verified");
  return found[0];
}

async function clauseWithReceipt(run, change) {
  const receipt = mergeReceipt(run);
  const file = path.join(env.stateDir, "orbstack", run.run_id, `${receipt.evidence_id}.json`);
  write(file, { ...receipt, ...change });
  try {
    return await clauseOf(run);
  } finally {
    write(file, receipt);
  }
}

for (const [name, check] of [["php-assert", PHP], ["vitest", VITEST]]) {
  test(`P-1.1 the merge receipt of a structured ${name} check satisfies its clause at the merged head`, async () => {
    const { run, head } = await buildWith(name, check);
    assert.equal(Object.hasOwn(read(run.state_file).runtime.checks["AC-1"], "argv"), false);
    assert.deepEqual(mergeReceipt(run).argv, synthesizeCheckArgv(check));
    const clause = await clauseOf(run);
    assert.equal(clause.status, "satisfied", JSON.stringify(clause));
    assert.equal(clause.revision, head, JSON.stringify(clause));
  });
}

const DIFFERENCES = [
  ["file list", "php-assert", PHP, { argv: synthesizeCheckArgv({ ...PHP, files: ["a_test.php", "b_test.php"] }) }],
  ["pin", "vitest", VITEST, { argv: synthesizeCheckArgv({ ...VITEST, pins: ["P-1.2"] }) }],
  ["service", "php-assert", PHP, { service: "worker" }],
  ["expected line", "php-assert", PHP, { expected: "AC-1 ok" }],
  ["environment", "php-assert", PHP, { environment_sha256: "0".repeat(64) }],
];

for (const [point, name, check, change] of DIFFERENCES) {
  test(`P-1.2 a verified receipt with another ${point} leaves the clause of a structured check pending`, async () => {
    const { run } = await buildWith(name, check);
    for (const [key, value] of Object.entries(change)) assert.notDeepEqual(mergeReceipt(run)[key], value);
    assert.equal((await clauseOf(run)).status, "satisfied");
    assert.equal((await clauseWithReceipt(run, change)).status, "pending");
  });
}

test("P-1.2 a check that gives no command matches no receipt, also not one without a command", async () => {
  const { run } = await buildWith("php-assert", PHP);
  const state = read(run.state_file);
  const { runner, files, ...withoutCommand } = PHP;
  write(run.state_file, { ...state, runtime: { ...state.runtime, checks: { ...state.runtime.checks, "AC-1": withoutCommand } } });
  try {
    assert.equal((await clauseWithReceipt(run, { argv: undefined })).status, "pending");
  } finally {
    write(run.state_file, state);
  }
});

test("P-1.3 a check with its own argv is credited by a receipt with that argv only", async () => {
  const { run } = await buildWith("own-argv", OWN_ARGV);
  assert.deepEqual(mergeReceipt(run).argv, OWN_ARGV.argv);
  assert.equal((await clauseOf(run)).status, "satisfied");
  assert.equal((await clauseWithReceipt(run, { argv: ["echo", "something else"] })).status, "pending");
});

const suiteRuns = () => docker.calls().filter((call) => JSON.stringify(call).includes("run-suite")).length;

for (const [outcome, answer, laneStatus] of [["verified", {}, "attesting"], ["blocked", { status: 1 }, "checking"]]) {
  test(`claims that name one command share its run and get a ${outcome} receipt each`, async () => {
    docker.setControl({ exec: [{ ...control.exec[0], ...answer }, ...control.exec.slice(1)] });
    const before = suiteRuns();
    const { run, rec } = await startBuild(`shared-${outcome}`, { "AC-1": SHARED("AC-1"), "P-1.1": SHARED("P-1.1") });
    docker.setControl(control);
    assert.equal(rec.lane_status, laneStatus);
    const receipts = receiptsOf(env.stateDir, run.run_id);
    assert.deepEqual(receipts.map((r) => [r.claim, r.outcome]).toSorted(), [["AC-1", outcome], ["P-1.1", outcome]]);
    const [first, second] = receipts.toSorted((a, b) => Boolean(a.reused_from) - Boolean(b.reused_from));
    assert.deepEqual([first.reused_from, second.reused_from], [undefined, first.evidence_id]);
    assert.equal(suiteRuns() - before, 1);
  });
}
