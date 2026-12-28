// Attacks on the gate, each against the real attested runner and a real repository, with a fake AIGov service. Each is
// refused with the requirements on; "off" shows the same state accepted without them, so the setting is what refuses.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { startFakeAigov, envFor } from "./helpers/aigov.mjs";
import { makeFixture, keyPair, git, ON, COMMAND } from "./helpers/aigov-attest.mjs";
import * as AG from "../server/aigov.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rt-attest-test-"));
let fake, f, off, on;
before(async () => {
  fake = await startFakeAigov();
  f = makeFixture(dir);
  off = envFor(fake.url);
  on = { ...off, ...f.settings, ...ON };
});
after(async () => {
  await fake?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const ask = (s, commit, env) => AG.askPromotion(structuredClone(s), { taskId: "T-1", commit, laneId: "L-1" }, env);
const name = (runId, taskId, commit) => path.join(f.receipts, `${runId}.${taskId}.${commit}.json`);
// refused with the requirements on (for `why`), accepted with them off
const attack = async (s, commit, why) => {
  const refused = await ask(s, commit, on);
  assert.equal(refused.allowed, false, JSON.stringify(refused));
  assert.match(refused.refusal, why);
  assert.equal(refused.promotion, undefined, "no promotion is posted");
  assert.equal((await ask(s, commit, off)).allowed, true, "accepted with the requirements off");
};
const tamper = (file, change) => {
  const envelope = JSON.parse(fs.readFileSync(file, "utf8"));
  const receipt = JSON.parse(envelope.payload);
  change(receipt);
  fs.writeFileSync(file, JSON.stringify({ ...envelope, payload: JSON.stringify(receipt) }));
};

describe("attested receipts and base binding", () => {
  test("honest: an attested pass on the current target is VALID, and AIGov is told the tree and the target", async () => {
    assert.equal(f.attest(f.a, { runId: "i-ok" }).status, 0);
    const answer = await ask(f.state("i-ok", f.a, on), f.a, on);
    assert.equal(answer.allowed, true, JSON.stringify(answer));
    const sent = fake.runs.get(AG.aigovRunId("i-ok", "T-1", f.a)).find((e) => e.event_type === "evaluation_reported");
    assert.equal(sent.payload.tree, git(f.repo, "rev-parse", `${f.a}^{tree}`));
    assert.equal(sent.payload.target_commit, f.base);
    assert.match(sent.payload.attested_receipt_sha256, /^[0-9a-f]{64}$/);
  });

  test("receipt for A relabelled B", async () => {
    const made = f.attest(f.a, { runId: "i-relabel" });
    fs.copyFileSync(made.file, name("i-relabel", "T-1", f.b));
    const s = f.state("i-relabel", f.b, on);
    assert.match((await ask(s, f.b, on)).refusal, /something else \(commit, tree differ\)/);
    tamper(name("i-relabel", "T-1", f.b), (r) => Object.assign(r, { commit: f.b, tree: git(f.repo, "rev-parse", `${f.b}^{tree}`) }));
    await attack(s, f.b, /signature does not verify/);
  });

  test("edited exit code", async () => {
    const made = f.attest(f.b, { runId: "i-exit" });
    assert.equal(made.status, 1);
    const s = f.state("i-exit", f.b, on);
    assert.match((await ask(s, f.b, on)).refusal, /exited 1/);
    tamper(made.file, (r) => { r.exit_code = 0; });
    await attack(s, f.b, /signature does not verify/);
  });

  test("receipt signed by another key", async () => {
    assert.equal(f.attest(f.a, { runId: "i-key", key: keyPair(dir, "other").key }).status, 0);
    await attack(f.state("i-key", f.a, on), f.a, /signature does not verify/);
  });

  test("an old receipt replayed for a different task, run or command", async () => {
    const old = f.attest(f.a, { runId: "i-replay", taskId: "T-0" });
    fs.copyFileSync(old.file, name("i-replay", "T-1", f.a));
    await attack(f.state("i-replay", f.a, on), f.a, /something else \(task_id differ\)/);
    fs.copyFileSync(old.file, name("i-replay2", "T-1", f.a));
    await attack(f.state("i-replay2", f.a, on), f.a, /something else \(run_id, task_id differ\)/);
    // a real receipt for a command that proves nothing
    assert.equal(f.attest(f.b, { runId: "i-weak", command: "true" }).status, 0);
    await attack(f.state("i-weak", f.b, on), f.b, /something else \(command_sha256 differ\)/);
  });

  test("tests run in a dirty tree", async () => {
    git(f.repo, "checkout", "-q", "b");
    fs.writeFileSync(path.join(f.repo, "value"), "good\n"); // the fix that was never committed
    try {
      assert.equal(spawnSync("sh", ["-c", COMMAND], { cwd: f.repo }).status, 0, "B passes in the dirty tree");
      assert.equal(f.attest(f.b, { runId: "i-dirty" }).status, 1, "B fails in the runner's own checkout");
      await attack(f.state("i-dirty", f.b, on), f.b, /exited 1/);
    } finally {
      git(f.repo, "checkout", "-q", "--", "value");
    }
  });

  test("the target branch moved after approval", async () => {
    assert.equal(f.attest(f.a, { runId: "i-moved" }).status, 0);
    const s = f.state("i-moved", f.a, on);
    assert.equal((await ask(s, f.a, on)).allowed, true, "allowed before the move");
    git(f.repo, "checkout", "-q", "integ");
    const moved = f.commit("someone else's change", { other: "x\n" });
    try {
      await attack(s, f.a, new RegExp(`target branch integ moved.*${f.base}.*${moved}`));
      // noted only after the move: the record matches, the tested commit does not hold it
      await attack(f.state("i-moved", f.a, on), f.a, /does not contain the target branch/);
    } finally {
      git(f.repo, "reset", "-q", "--hard", f.base);
    }
  });

  test("the target that cannot be read, or was never noted, refuses", async () => {
    assert.equal(f.attest(f.a, { runId: "i-closed" }).status, 0);
    const s = f.state("i-closed", f.a, on);
    assert.match((await ask(s, f.a, { ...on, REVIEW_TRACKER_AIGOV_TARGET_BRANCH: "gone" })).refusal, /gone cannot be read/);
    assert.match((await ask(f.state("i-closed", f.a), f.a, on)).refusal, /is not recorded/);
  });

  test("a required receipt with no public key or command set refuses", async () => {
    const s = f.state("i-unset", f.a, on);
    assert.match((await ask(s, f.a, { ...on, REVIEW_TRACKER_AIGOV_ATTEST_PUBLIC_KEY: "" })).refusal, /is not set/);
    assert.match((await ask(s, f.a, { ...on, REVIEW_TRACKER_AIGOV_TEST_COMMAND: "" })).refusal, /is not set/);
  });

  test("the requirements are fixed at creation and the environment cannot drop them", () => {
    assert.deepEqual(AG.runFields({ aigov: "enforce" }, {}).aigov.require, undefined);
    assert.deepEqual(AG.runFields({ aigov: "enforce" }, ON).aigov.require, { attested: true, base: true });
    assert.deepEqual(AG.runFields({}, ON), {}, "off stays off");
    assert.throws(() => AG.runFields({ aigov: "enforce" }, { REVIEW_TRACKER_AIGOV_REQUIRE_ATTESTED: "yes" }), /must be 0 or 1/);
  });

  test("the runner: no key in the test's environment, no key inside the repository, full commit ids only", () => {
    const probe = 'test -z "$REVIEW_TRACKER_AIGOV_ATTEST_KEY$SOME_SECRET" && test "$PWD" != "$ORIGIN"';
    assert.equal(f.attest(f.a, { runId: "i-env", command: probe, extraEnv: { SOME_SECRET: "s", ORIGIN: f.repo } }).status, 0);
    const inside = keyPair(f.repo, "inside");
    try {
      assert.match(f.attest(f.a, { runId: "i-inside", key: inside.key }).err, /outside the repository/);
    } finally {
      fs.rmSync(inside.key);
      fs.rmSync(inside.pub);
    }
    const short = f.attest(f.a.slice(0, 12), { runId: "i-short" });
    assert.equal(short.status, 2);
    assert.match(short.err, /full commit id/);
  });
});
