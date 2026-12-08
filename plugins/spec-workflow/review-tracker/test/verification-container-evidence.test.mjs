// Container observations and delta in the deployment store (plan step 3): `probe` and `check` build the comparator's
// observation, a `lifecycle` check records it on its receipt, and a `baseline-delta` check judges a non-zero exit with
// the shared comparator. Without `lifecycle` a check records exactly what it always did.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deploymentStore } from "../server/orbstack.mjs";
import { installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

const TS2590 = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.";
const RED_ON_BASE = `${TS2590}\nFound 1 error.\n`;
// the plan's independent literal for the red-on-base tsc log's signatures
const S0 = ["Found <n> error.", "compiler:src/a.ts:TS2590:Expression produces a union type that is too complex to represent."];
const SIG_TS2590 = S0[1];
const RUN = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
// the receipt keys a check recorded before lifecycle observations existed (no level, warnings or artifact here)
const TODAY_KEYS = ["evidence_id", "run_id", "deployment_id", "target", "source", "recipe_digest", "images", "claim", "service",
  "argv", "expected", "observation", "outcome", "exit_code", "reason", "finished_at"];
const LIFECYCLE_KEYS = ["strategy", "observation_class", "failure_signatures", "new_signatures", "signatures_capped",
  "comparator_version", "dependency_changes"];

// The baseline record the plan defines, with its digest computed here from the definition (sha256 of the canonical,
// sorted-key JSON of the seven other fields), not by the code under test.
function baselineRecord(overrides = {}) {
  const fields = { claim: "AC-1", base_commit: "a".repeat(40), sigs: S0, capped: false, truncated: false, environment: null, comparator: 1, ...overrides };
  const canonical = JSON.stringify(Object.fromEntries(Object.keys(fields).sort().map((k) => [k, fields[k]])));
  return { ...fields, digest: crypto.createHash("sha256").update(canonical).digest("hex") };
}

async function deployed(t, control) {
  const root = tmpRoot("rt-container-evidence-");
  const pathBefore = process.env.PATH;
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, control);
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const deployment = await store.start(RUN, { key: "merge:1", repos: [{ dir: repo }] });
  t.after(async () => {
    await store.stop(RUN, deployment.deployment_id).catch(() => {});
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const check = (when, extra = {}) => store.check(RUN, {
    deployment_id: deployment.deployment_id, claim: "AC-1", service: "web", argv: ["sh", "-c", when],
    expected: "AC-1: holds", observation: "tsc on the candidate", ...extra,
  }, 600);
  return { store, deployment, dock, check };
}

test("P-3.3 check without lifecycle keeps today's outcome, reason and receipt keys; lifecycle adds only the observation", async (t) => {
  const { check } = await deployed(t, { exec: [
    { when: "tsc-red", status: 2, stdout: RED_ON_BASE },
    { when: "git-diff", status: 128, stderr: "fatal: not a git repository (or any of the parent directories): .git\n" },
    { when: "green-but-failing", status: 0, stdout: "# tests 1\n# pass 0\n# fail 1\nAC-1: holds\n" },
  ] });

  const plain = await check("tsc-red");
  assert.equal(plain.outcome, "blocked");
  assert.equal(plain.reason, "check failed (exit 2)");
  assert.deepEqual(Object.keys(plain).sort(), [...TODAY_KEYS].sort());

  const noGit = await check("git-diff");
  assert.equal(noGit.outcome, "blocked");
  assert.equal(noGit.reason, "check failed (exit 128)");
  assert.deepEqual(Object.keys(noGit).sort(), [...TODAY_KEYS].sort());

  // a baseline handed to a check without lifecycle changes nothing
  const ignored = await check("tsc-red", { strategy: "baseline-delta", baseline: baselineRecord() });
  assert.equal(ignored.outcome, "blocked");
  assert.equal(ignored.reason, "check failed (exit 2)");
  assert.deepEqual(Object.keys(ignored).sort(), [...TODAY_KEYS].sort());

  const observed = await check("tsc-red", { lifecycle: true });
  assert.equal(observed.outcome, "blocked");
  assert.equal(observed.reason, "check failed (exit 2)");
  assert.deepEqual(Object.keys(observed).sort(), [...TODAY_KEYS, ...LIFECYCLE_KEYS].sort());
  assert.equal(observed.strategy, null);
  assert.equal(observed.observation_class, "recognized-failure");
  assert.deepEqual(observed.failure_signatures, S0);
  assert.deepEqual(observed.new_signatures, []);
  assert.equal(observed.signatures_capped, false);
  assert.equal(observed.comparator_version, 1);
  assert.deepEqual(observed.dependency_changes, []);
  assert.equal(Object.hasOwn(observed, "baseline_digest"), false);

  const failing = await check("green-but-failing", { lifecycle: true });
  assert.equal(failing.outcome, "blocked");
  assert.equal(failing.reason, "runner reported a test failure");
});

test("a red-on-base log judged by baseline-delta is verified as pre-existing failures only", async (t) => {
  const { check } = await deployed(t, { exec: [{ when: "tsc-red", status: 2, stdout: RED_ON_BASE }] });
  const baseline = baselineRecord();
  const receipt = await check("tsc-red", { lifecycle: true, strategy: "baseline-delta", baseline });
  assert.equal(receipt.outcome, "verified");
  assert.equal(receipt.reason, "pre-existing failures only");
  assert.equal(receipt.exit_code, 2);
  assert.equal(receipt.strategy, "baseline-delta");
  assert.equal(receipt.baseline_digest, baseline.digest);
  assert.deepEqual(receipt.failure_signatures, S0);
  assert.deepEqual(receipt.new_signatures, []);
});

test("one extra identical TS2590 is a new failure, never a verified container receipt", async (t) => {
  const { check } = await deployed(t, { exec: [
    { when: "tsc-repeat", status: 2, stdout: `${TS2590}\n${TS2590}\nFound 1 error.\n` },
    { when: "tsc-two", status: 2, stdout: `${TS2590}\n${TS2590}\nFound 2 errors.\n` },
  ] });
  const baseline = baselineRecord();

  const repeat = await check("tsc-repeat", { lifecycle: true, strategy: "baseline-delta", baseline });
  assert.equal(repeat.outcome, "blocked");
  assert.equal(repeat.reason, "new failures: 1");
  assert.deepEqual(repeat.new_signatures, [SIG_TS2590]);
  assert.equal(repeat.baseline_digest, baseline.digest);

  // "Found 2 errors." masks to "Found <n> errors.", a different line from the baseline's "Found <n> error."
  const two = await check("tsc-two", { lifecycle: true, strategy: "baseline-delta", baseline });
  assert.equal(two.outcome, "blocked");
  assert.equal(two.reason, "new failures: 2");
  assert.deepEqual([...two.new_signatures].sort(), ["Found <n> errors.", SIG_TS2590].sort());
});

test("a tampered, foreign or other-environment baseline is refused with the comparator's reason", async (t) => {
  const { check } = await deployed(t, { exec: [{ when: "tsc-red", status: 2, stdout: RED_ON_BASE }] });
  const tampered = { ...baselineRecord(), sigs: [...S0, SIG_TS2590] };
  const a = await check("tsc-red", { lifecycle: true, strategy: "baseline-delta", baseline: tampered });
  assert.equal(a.outcome, "blocked");
  assert.match(a.reason, /baseline changed/);

  const foreign = await check("tsc-red", { lifecycle: true, strategy: "baseline-delta", baseline: baselineRecord({ claim: "AC-2" }) });
  assert.equal(foreign.outcome, "blocked");
  assert.match(foreign.reason, /baseline changed/);

  const env = await check("tsc-red", { lifecycle: true, strategy: "baseline-delta", baseline: baselineRecord({ environment: "f".repeat(64) }) });
  assert.equal(env.outcome, "blocked");
  assert.match(env.reason, /environment changed/);

  // absolute strategy, or no baseline: today's verdict
  const absolute = await check("tsc-red", { lifecycle: true, strategy: "absolute", baseline: baselineRecord() });
  assert.equal(absolute.outcome, "blocked");
  assert.equal(absolute.reason, "check failed (exit 2)");
  assert.equal(Object.hasOwn(absolute, "baseline_digest"), false);
});

test("P-3.2 a container receipt holds no raw output line beyond the failure signatures, redacted as deployment logs are", async (t) => {
  const secret = "hunter2zz";
  // a value the signature masking would alter (its port becomes ":<n>") must still be redacted whole
  const url = "postgres://u:pw@db:5432/app";
  const output = `compiling module alpha\nPRIVATE-NOTE kept out of receipts\nError: login refused for ${secret}\nError: connect failed ${url}\n`;
  const { store, deployment, check } = await deployed(t, {
    model: { services: { web: { build: { context: "." }, environment: { API_TOKEN: secret, DATABASE_URL: url } } } },
    logs: `Error: login refused for ${secret}\n`,
    exec: [{ when: "login-check", status: 1, stdout: output }],
  });
  const receipt = await check("login-check", { lifecycle: true });
  const { logs } = await store.status(RUN, deployment.deployment_id, "web");
  const redactedLine = logs.trim();
  assert.equal(redactedLine.includes(secret), false, "the logs path redacts the secret");
  assert.deepEqual(receipt.failure_signatures, ["Error: connect failed [redacted]", redactedLine]);
  const stored = JSON.stringify(receipt);
  assert.equal(stored.includes(secret), false);
  assert.equal(stored.includes("u:pw"), false);
  assert.equal(stored.includes("compiling module alpha"), false);
  assert.equal(stored.includes("PRIVATE-NOTE"), false);
});

test("probe classifies the base run: red on base is a captured baseline, a missing tool is blocked", async (t) => {
  const { store, deployment } = await deployed(t, { exec: [
    { when: "tsc-red", status: 2, stdout: RED_ON_BASE },
    { when: "green", status: 0, stdout: "# tests 1\n# pass 1\n# fail 0\n" },
    { when: "missing-tool", status: 127, stderr: "sh: tsc: not found\n" },
  ] });
  const probe = (when) => store.probe(RUN, deployment.deployment_id, { service: "web", argv: ["sh", "-c", when], expected: "x", observation: "y" }, 600);

  const red = await probe("tsc-red");
  assert.equal(red.ok, true);
  assert.equal(red.disposition, "baseline-captured");
  assert.equal(red.observation_class, "recognized-failure");
  assert.deepEqual(red.sigs, S0);
  assert.equal(red.capped, false);
  assert.equal(red.truncated, false);
  assert.equal(red.environment, null);
  assert.equal(red.exit, 2);
  assert.ok(Number.isInteger(red.duration_ms));
  assert.match(red.detail, /baseline-captured/);

  const green = await probe("green");
  assert.equal(green.ok, true);
  assert.equal(green.disposition, "ready");
  assert.equal(green.observation_class, "passed");

  const missing = await probe("missing-tool");
  assert.equal(missing.ok, false);
  assert.equal(missing.disposition, "blocked");
  assert.equal(missing.exit, 127);
  assert.match(missing.detail, /tool or script cannot run/);
});
