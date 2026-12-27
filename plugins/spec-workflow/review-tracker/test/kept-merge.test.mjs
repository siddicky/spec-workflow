// Merge behaviours kept from the former suite: conflicts, checks on the merged head, verification retries.
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTestEnv } from "./helpers/env.mjs";
import { builds, git } from "./helpers/kept.mjs";

const env = setupTestEnv("rt-kept-merge-");
after(env.cleanup);
const { tools } = await import("../server/review-tracker.mjs");
const B = builds(env, tools);
const own = (f, shared) => `mkdir -p src && echo x > src/${f}.txt && printf '${shared}\\n' > src/shared.txt`;

describe("a conflict between two lanes", () => {
  let b;
  before(async () => {
    b = await B.build({ steps: [{ files: ["src/a.txt"] }, { files: ["src/b.txt"] }, { files: ["src/c.txt"], depends: "step 2" }] });
    await b.route("T-1", "T-2", "T-3");
    await b.land("T-1", own("a", "one"));
    await b.land("T-2", own("b", "two"));
  });

  test("the first branch lands, the second becomes a repair task, and the criterion of the branch that did not land waits", async () => {
    assert.match(await b.refused("open_wave_gate"), /record_wave_merge first/);
    assert.match(await b.refused("route_wave", { candidates: ["T-3"] }), /not finished \(merge pending/);
    const { branch, last_head_sha } = b.lane("L-1");
    git(b.lane("L-1").worktree, "commit", "-q", "--allow-empty", "-m", "nobody reviewed this");
    assert.match(await b.refused("assign_wave_merge"), new RegExp(`moved since their recorded head: L-1 branch ${branch}`));
    git(b.lane("L-1").worktree, "reset", "-q", "--hard", last_head_sha);
    const m = await b.merge();
    assert.deepEqual([m.merged, m.new_tasks, m.conflicts[0].files], [["L-1"], ["T-4"], ["src/shared.txt"]]);
    assert.deepEqual(m.deferred_merge_checks.map((c) => [c.ac, c.waiting_on]), [["AC-2", ["T-2"]]]);
    assert.equal(b.task("T-4").source, "merge-conflict");
    assert.match(await b.refused("record_wave_merge"), /already recorded/);
    assert.match(await b.refused("assign_wave_merge"), /already recorded/);
    assert.match(await b.refused("route_wave", { candidates: ["T-4"] }), /gate pending/);
  });

  test("the repair goes first, dependents of the unmerged branch wait for it, and its lane starts inside the conflict", async () => {
    b.gateOpen();
    const r = await b.route("T-3", "T-4");
    assert.deepEqual(r.picked, ["T-4"]);
    assert.match(r.reasons["T-3"], /T-2 is done but its branch has not merged: waits on T-4/);
    const bad = await b.iterate("T-4", "true");
    assert.equal(bad.rec.all_passed, false, "conflict markers left in place are no resolution");
    const good = await b.iterate("T-4", "printf 'one\\ntwo\\n' > src/shared.txt");
    assert.equal(good.rec.lane_status, "attesting", JSON.stringify(good.rec));
    await b.answer(good.lane.lane_id, "ATTEST T-4: FIXED — both lines kept\n");
    const m = await b.merge();
    assert.equal(m.all_checks_passed, true, JSON.stringify(m.failing));
    assert.equal(git(b.repo, "show", `${b.state().integration_branch}:src/b.txt`), "x");
    b.gateOpen();
    assert.deepEqual((await b.route("T-3")).picked, ["T-3"]);
  });
});

describe("a Verification command that fails on the merged head", () => {
  test("gets one retry at the same revision; the same failure lines again make one repair task and no further retry", async () => {
    const check = "sh tools/check.sh";
    const b = await B.build({ steps: [{}], verification: [check], files: { "src/base.txt": "b\n", "tools/check.sh": "if grep -rq zz src; then echo 'FAILED zz found'; exit 1; fi\n" } });
    await b.route("T-1");
    await b.land("T-1", "echo zz > src/f1.txt");
    const m = await b.merge();
    assert.deepEqual([m.all_checks_passed, m.new_tasks, m.failing.map((f) => f.cmd)], [false, [], [check]]);
    assert.match((await b.status()).next[0], /^retry_wave_verification/);
    assert.match(await b.refused("close_impl_run", { outcome: "complete" }), /complete refused/);
    const retry = await b.call("retry_wave_verification");
    assert.match(retry.result_path, /verification-2/);
    const again = await b.runAndRecordMerge(retry);
    assert.equal(again.new_tasks.length, 1, JSON.stringify(again));
    assert.ok(b.task(again.new_tasks[0]).local_checks.some((c) => c.cmd === check));
    assert.match(await b.refused("retry_wave_verification"), /a rerun cannot change it/);
  });
});
