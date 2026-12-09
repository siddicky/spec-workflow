import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { block, reproBuild } from "./helpers/repro-build.mjs";
import { receiptsOf, write } from "./helpers/realign.mjs";

const BLOCKED = "worktree not clean at the requested head";
const ups = (h) => h.dock.calls().filter((c) => c.sub === "up").length;
const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

// Prepares the lane worktree with `setup`, attests R-1 once and returns the build with its only receipt.
async function attested(t, setup) {
  const h = await reproBuild(t);
  const worktree = h.state().lanes[0].worktree;
  setup(worktree);
  const before = ups(h);
  await h.attest(block("R-1"));
  const started = ups(h) - before;
  const rep = h.reps()[0];
  const receipts = receiptsOf(h.stateDir, h.build.run_id).filter((r) => r.evidence_id === rep.runs?.[0]?.evidence_id);
  return { h, rep, receipts, worktree, started };
}
function assertBlocked({ rep, receipts, started }) {
  assert.equal(rep.runs.length, 1);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].outcome, "blocked");
  assert.equal(receipts[0].reason, BLOCKED);
  assert.equal(started, 0, "no deployment was started");
  assert.notEqual(rep.status, "verified");
}

test("P-3.1 an untracked, non-ignored file blocks validation and starts no deployment", async (t) => {
  assertBlocked(await attested(t, (wt) => write(path.join(wt, "oracle-input.json"), { x: 1 })));
});

test("P-3.2 status.showUntrackedFiles=no does not hide the untracked file", async (t) => {
  assertBlocked(await attested(t, (wt) => {
    git(wt, "config", "status.showUntrackedFiles", "no");
    write(path.join(wt, "oracle-input.json"), { x: 1 });
  }));
});

test("P-3.3 the reproduction is not verified after an untracked file blocked it", async (t) => {
  const { rep } = await attested(t, (wt) => write(path.join(wt, "oracle-input.json"), { x: 1 }));
  assert.notEqual(rep.status, "verified");
  assert.equal(rep.verified_on, undefined);
});

test("P-3.4 an untracked cache folder blocks validation too", async (t) => {
  assertBlocked(await attested(t, (wt) => {
    fs.mkdirSync(path.join(wt, "__pycache__"), { recursive: true });
    fs.writeFileSync(path.join(wt, "__pycache__/x.pyc"), "x");
  }));
  assertBlocked(await attested(t, (wt) => {
    fs.mkdirSync(path.join(wt, "node_modules/a"), { recursive: true });
    fs.writeFileSync(path.join(wt, "node_modules/a/index.js"), "x");
  }));
});

test("P-3.5 a modified tracked file under node_modules blocks validation", async (t) => {
  assertBlocked(await attested(t, (wt) => {
    fs.mkdirSync(path.join(wt, "node_modules/a"), { recursive: true });
    fs.writeFileSync(path.join(wt, "node_modules/a/index.js"), "one\n");
    git(wt, "add", "-f", "node_modules/a/index.js");
    git(wt, "-c", "user.name=t", "-c", "user.email=t@example.test", "commit", "-m", "track node_modules file");
    // the requested head is the lane's current head, so only the edit below makes the tree dirty
    fs.writeFileSync(path.join(wt, "node_modules/a/index.js"), "two\n");
  }));
});

test("P-4.1 the same file listed in .gitignore does not block validation", async (t) => {
  const { rep, receipts, started } = await attested(t, (wt) => {
    write(path.join(wt, "oracle-input.json"), { x: 1 });
    // no commit: a commit would move the head off the requested one, so the .gitignore lists itself as well
    fs.writeFileSync(path.join(wt, ".gitignore"), ".gitignore\noracle-input.json\n");
  });
  assert.equal(rep.runs[0].class, "confirmed", String(rep.unresolved_reason ?? receipts[0]?.reason));
  assert.equal(receipts[0].reason ?? null, null);
  assert.equal(started, 1, "one deployment was started");
});
