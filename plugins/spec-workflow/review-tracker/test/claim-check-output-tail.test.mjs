// run_claim_check answers a check that did not verify with the end of the command's output, redacted, and never stores it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { deploymentStore, registerDeploymentTools, outputTail, OUTPUT_TAIL_CHARS } from "../server/orbstack.mjs";
import { installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

test("a blocked run_claim_check answers with a redacted output tail that the receipt does not keep", async (t) => {
  const root = tmpRoot("orb-tail-");
  const pathBefore = process.env.PATH;
  t.after(() => { process.env.PATH = pathBefore; fs.rmSync(root, { recursive: true, force: true }); });
  const state = path.join(root, "state");
  installFakeDocker(root, {
    model: { services: { web: { build: { context: "." } } } },
    exec: [
      { when: "run-missing", stdout: "collected 0 items\nno tests ran in 0.01s\n", stderr: "warning: db password=hunter2\nERROR: fixture not found\n", status: 0 },
      { when: "run-crash", stdout: "x".repeat(OUTPUT_TAIL_CHARS + 50) + "\nlast line\n", stderr: "Segmentation fault\n", status: 3 },
      { when: "run-ok", stdout: "1 passed\nAC-1 ok\n" },
    ],
  });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const tools = {};
  registerDeploymentTools(tools, { store, startDeployment: async () => ({}), ToolError: Error });
  const run = "i-11111111-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const call = (claim, word, expected) => tools.run_claim_check.run({ run_id: run, deployment_id: dep.deployment_id, claim, service: "web", argv: ["sh", "-c", word], expected, observation: "observed" });

    const missing = await call("AC-1", "run-missing", "AC-1 ok");
    assert.equal(missing.outcome, "blocked");
    assert.match(missing.output_tail.stdout, /no tests ran/);
    assert.match(missing.output_tail.stderr, /ERROR: fixture not found/);
    assert.doesNotMatch(missing.output_tail.stderr, /hunter2/, "a credential line is redacted");
    assert.equal(missing.output_tail.truncated, false);
    const stored = JSON.parse(fs.readFileSync(path.join(state, "orbstack", run, `${missing.evidence_id}.json`), "utf8"));
    assert.equal(stored.output_tail, undefined, "the receipt never stores program output");

    const crash = await call("AC-2", "run-crash", "AC-2 ok");
    assert.equal(crash.outcome, "blocked");
    assert.equal(crash.exit_code, 3);
    assert.equal(crash.output_tail.truncated, true);
    assert.ok(crash.output_tail.stdout.length <= OUTPUT_TAIL_CHARS);
    assert.match(crash.output_tail.stdout, /last line\n$/);
    assert.match(crash.output_tail.stderr, /Segmentation fault/);

    const ok = await call("AC-3", "run-ok", "AC-1 ok");
    assert.equal(ok.outcome, "verified");
    assert.equal(ok.output_tail, undefined, "a verified check answers as before");

    // internal callers (no return_output) get the receipt alone
    const internal = await store.check(run, { deployment_id: dep.deployment_id, claim: "AC-4", service: "web", argv: ["sh", "-c", "run-missing"], expected: "AC-1 ok", observation: "observed" });
    assert.equal(internal.outcome, "blocked");
    assert.equal(internal.output_tail, undefined);
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});

test("outputTail keeps the last characters of each stream and applies the scrubber", () => {
  const tail = outputTail({ stdout: "a".repeat(OUTPUT_TAIL_CHARS) + "END", stderr: "short" }, (v) => v.toUpperCase());
  assert.equal(tail.stdout.length, OUTPUT_TAIL_CHARS);
  assert.ok(tail.stdout.endsWith("END"));
  assert.equal(tail.stderr, "SHORT");
  assert.equal(tail.truncated, true);
  // a credential line that straddles the cut is redacted before the cut, so no part of it survives
  const secret = "password=" + "s".repeat(50);
  const leaked = outputTail({ stdout: secret + "\n" + "b".repeat(OUTPUT_TAIL_CHARS - 20) }, (v) => v.split("\n").map((l) => /password/.test(l) ? "[redacted line]" : l).join("\n"));
  assert.doesNotMatch(leaked.stdout, /s{10}/);
  // a DSN's password is masked even when no recipe value or credential word names it
  const dsn = outputTail({ stderr: "connect ECONNREFUSED mysql://app:Hu7-q@db:3306/main\npostgresql://encore:pg%40x@127.0.0.1:5432/t ok\nhttps://host/path@v2" });
  assert.equal(dsn.stderr, "connect ECONNREFUSED mysql://app:[redacted]@db:3306/main\npostgresql://encore:[redacted]@127.0.0.1:5432/t ok\nhttps://host/path@v2");
});
