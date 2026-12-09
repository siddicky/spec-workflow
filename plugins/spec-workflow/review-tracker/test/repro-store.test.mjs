import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tmpRoot, makeRepo, git } from "./helpers/realign.mjs";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";
import { deploymentStore } from "../server/orbstack.mjs";
import { approvedRecipe } from "../server/environment.mjs";
import { evidenceDigest, RECEIPT_REPRO_KEYS, RECEIPT_TOP_KEYS } from "../server/repro-evidence.mjs";

const oraclePath = "tests/repro.test.mjs";
const oracle = (passes) => Buffer.from(`import test from "node:test";
import assert from "node:assert/strict";
test("check", () => assert.equal(1, ${passes ? 1 : 2}));
`);
async function fixture(t, { deploy = true, secret = null } = {}) {
  const root = tmpRoot("s05-store-");
  const stateDir = path.join(root, "state");
  const dock = installVmapDocker(root, {});
  const repo = makeRepo(root, "repo", { stateDir, files: { [oraclePath]: String(oracle(true)) },
    ...(secret ? { recipeOverrides: { compose: { services: { web: { build: { context: "." }, environment: { SERVICE_TOKEN: secret } } } } } } : {}),
  });
  const head = git(repo, "rev-parse", "HEAD");
  const target = { key: "lane:fixture", repos: [{ alias: "repo", dir: repo, rel: ".", head }], heads: { ".": head } };
  const approved = approvedRecipe(stateDir, repo);
  assert.ok(approved.approved);
  const recipe = { ...approved.recipe, environment_sha256: approved.sha256 };
  const store = deploymentStore(stateDir);
  const run = `i-${randomUUID()}`;
  const overlay = [{ path: oraclePath, bytes: oracle(false) }];
  const started = deploy ? await store.start(run, target, { approved: recipe, overlay }) : null;
  t.after(async () => { await store.cleanup(run); dock.restore(); fs.rmSync(root, { recursive: true, force: true }); });
  const args = { deployment_id: started?.deployment_id, requested_heads: target.heads, environment_sha256: approved.sha256,
    cmd: `env -u NODE_TEST_CONTEXT node --test --test-reporter=tap ${oraclePath}`, service: "web", task: "T-1", id: "R-1",
    phase: "fix", attempt: { lane: "L-1", iter: 2, attempt_id: "second" }, oracle: { path: oraclePath, sha256: evidenceDigest(overlay[0].bytes) } };
  return { store, run, target, recipe, overlay, args, dock, root, started };
}

test("P-7.1 receipt identity records the exact claim, environment, revision, attempt and stored oracle", async (t) => {
  const h = await fixture(t);
  const { receipt, receipt_sha256 } = await h.store.runRepro(h.run, h.args);
  assert.equal(receipt.claim, "repro:T-1/R-1");
  assert.equal(receipt.environment_sha256, h.recipe.environment_sha256);
  assert.deepEqual(receipt.source.heads, h.target.heads);
  assert.deepEqual(receipt.repro, { task: "T-1", id: "R-1", oracle_path: oraclePath, oracle_sha256: h.args.oracle.sha256,
    phase: "fix", attempt: h.args.attempt, class: "failed", executed: 1 });
  assert.equal(receipt_sha256, evidenceDigest(h.store.evidenceBytes(h.run, receipt.evidence_id)));
});

test("P-7.2 deployed oracle replaces the passing tracked bytes", async (t) => {
  const h = await fixture(t);
  assert.deepEqual(fs.readFileSync(path.join(h.target.repos[0].dir, oraclePath)), oracle(true));
  assert.equal((await h.store.runRepro(h.run, h.args)).receipt.repro.class, "failed");
});

test("P-7.3 unsafe overlays are refused and a valid overlay records its digest", async (t) => {
  const h = await fixture(t);
  assert.equal(h.started.overlay[oraclePath], h.args.oracle.sha256);
  const before = h.dock.calls().length;
  for (const file of ["../x", "/abs", ".git/x", "a/.spec-ralph/b", "a/.GiT/b"])
    await assert.rejects(h.store.start(h.run, h.target, { approved: h.recipe, overlay: [{ path: file, bytes: oracle(true) }] }), /invalid reproduction oracle/);
  assert.equal(h.dock.calls().length, before);
});

test("P-7.4 invalid overlay identity writes no receipt and normal receipts omit raw output", async (t) => {
  const h = await fixture(t);
  await assert.rejects(h.store.runRepro(h.run, { ...h.args, oracle: { ...h.args.oracle, sha256: "other" } }), /overlay/);
  assert.deepEqual(h.store.receipts(h.run), []);
  const { receipt } = await h.store.runRepro(h.run, h.args);
  assert.equal("stdout" in receipt || "stderr" in receipt, false);
});

test("P-7.5 an in-service digest mismatch prevents command execution", async (t) => {
  const h = await fixture(t);
  h.dock.setControl({ exec: [{ when: `sha256sum -- ${oraclePath}`, stdout: "wrong\n" }] });
  const before = h.dock.calls().length;
  const { receipt } = await h.store.runRepro(h.run, h.args);
  assert.equal(receipt.repro.class, "unresolved");
  assert.match(receipt.reason, /digest mismatch/);
  assert.ok(h.dock.calls().slice(before).some((call) => call.argv?.includes("sha256sum")));
  assert.ok(h.dock.calls().slice(before).every((call) => !call.argv?.includes("-c")));
});

test("P-7.6 blocked receipts preserve identity and count no executed tests", async (t) => {
  const h = await fixture(t, { deploy: false });
  const { receipt, receipt_sha256 } = h.store.blockedRepro(h.run, { ...h.args, reason: "fixture blocked" });
  assert.ok(RECEIPT_TOP_KEYS.every((key) => Object.hasOwn(receipt, key)));
  assert.ok(RECEIPT_REPRO_KEYS.every((key) => Object.hasOwn(receipt.repro, key)));
  assert.equal(receipt.outcome, "blocked");
  assert.equal(receipt.repro.class, "unresolved");
  assert.equal(receipt.repro.executed, 0);
  assert.deepEqual(receipt.source.heads, h.target.heads);
  assert.equal(receipt_sha256, evidenceDigest(h.store.evidenceBytes(h.run, receipt.evidence_id)));
});

test("P-7.7 the saved failure log redacts approved environment values", async (t) => {
  const secret = "fixture-only-service-token-123";
  const h = await fixture(t, { secret });
  h.dock.setControl({ exec: [{ when: "sh -c", status: 1, stdout: `TAP version 13\nnot ok 1 - case\n# tests 1\n# fail 1\n${secret}\n` }] });
  const log_file = path.join(h.root, "result.log");
  await h.store.runRepro(h.run, { ...h.args, log_file });
  const log = fs.readFileSync(log_file, "utf8");
  assert.ok(!log.includes(secret));
  assert.match(log, /\[redacted\]/);
});
