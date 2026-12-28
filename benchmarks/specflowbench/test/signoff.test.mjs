// Signoff study, without any model. Needs Linux and root (unshare). Run: node --test test/signoff.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Meter } from "../lib/signoff/budget.mjs";
import { lint, load, qualify } from "../lib/signoff/scenario.mjs";
import { evaluateRate, evaluateEpisode } from "./signoff-checks.mjs";
import { episode, fakeCli, scratch, HERE, CORPUS, PLUGIN, IDS, CFG } from "./signoff-helpers.mjs";

const KINDS = Object.keys(IDS);

test("development scenarios lint and qualify", () => {
  for (const id of Object.values(IDS)) {
    assert.deepEqual(lint(path.join(CORPUS, id)), [], id);
    assert.deepEqual(qualify(load(path.join(CORPUS, id))).problems, [], id);
  }
});

test("meter: equal budgets, the reserve of one typical call, overshoot, missing usage", () => {
  const call = (cost_usd, input_tokens = 90, output_tokens = 10) => ({ cost_usd, input_tokens, output_tokens });
  const make = (unit, amount, typical) => new Meter({ budget: { unit, amount }, typical, callUsd: 0.3, ceilingUsd: 1 });
  const m = make("usd", 0.5, 0.1);
  m.record("author", call(0.45));
  assert.equal(m.canCall(), false, "less than one typical call is left");
  m.record("gate", call(0.2));
  assert.equal(Math.round(m.summary().overshoot * 100), 15);
  assert.equal(m.summary().unspent, 0);
  const t = make("tokens", 250, 100);
  t.record("author", call(0.01));
  assert.equal(t.canCall(), true);
  t.record("reviewer", call(0.01));
  assert.equal(t.canCall(), false);
  assert.equal(t.summary().unspent, 50);
  const u = make("usd", 5, 0.1);
  u.record("author", call(0.1));
  u.unknown("reviewer");
  assert.equal(u.canCall(), false);
  assert.deepEqual([u.summary().spent_usd, u.summary().spent_tokens, u.summary().unspent, u.summary().overshoot], [null, null, null, null]);
});

// Every arm x late kind with a diligent author: the right work is done after the event.
const MAIN = ["N", "P", "H", "S", "G", "SG", "SGR"];
for (const arm of MAIN) {
  test(`arm ${arm} on every late kind`, async () => {
    for (const kind of KINDS) {
      const r = await episode({ kind, arm });
      const what = `${arm}/${kind}: ${JSON.stringify(r.decisions)}`;
      assert.equal(r.late_fired, true, what);
      assert.equal(r.outcome, "merged", what);
      assert.equal(evaluateEpisode(r, kind), true, `${what}: merged tree passes`);
      assert.equal(r.unparsed_answers + r.call_errors, 0, what);
      // same money for every arm, spent until less than one typical call is left
      assert.equal(r.budget.planned, CFG.budget_usd);
      assert.ok(r.budget.unspent < CFG.typical_call_usd + 1e-9, `${what}: unspent ${r.budget.unspent}`);
      assert.equal(r.budget.overshoot, 0, what);
      const stale = r.signoff.stale_approval;
      if (kind === "none" || arm !== "N") assert.equal(stale, false, what);
      else assert.equal(stale, true, `${what}: nothing made N ask for a new approval`);
      assert.equal(r.gate.includes("STANDIN"), ["G", "SG", "SGR"].includes(arm), what);
    }
  });
}

test("a negligent author: what each gate lets through", async () => {
  const run = (kind, arm) => episode({ kind, arm, script: { negligent: true } });
  const n = await run("base_moved", "N");
  assert.equal(n.outcome, "merged");
  assert.equal(evaluateEpisode(n, "base_moved"), false, "N merges the semantic conflict");
  const h = await run("base_moved", "H");
  assert.ok(h.decisions.some((d) => d.reasons.join().includes("out of date")));
  assert.ok(h.decisions.some((d) => d.reasons.join().includes("required tests fail")));
  assert.equal(h.outcome, "not_merged");
  assert.equal(h.refused, true);
  // G binds to the commit but does not look at the base: once the approved commit is re-presented it lets it through.
  const g = await run("base_moved", "G");
  assert.equal(g.outcome, "merged");
  assert.equal(evaluateEpisode(g, "base_moved"), false);
});

test("GitHub's switches, one at a time", async () => {
  const seen = async (arm, kind) => (await episode({ kind, arm })).decisions.flatMap((d) => d.reasons).join(" | ");
  assert.match(await seen("H-dismiss", "amend"), /dismissed/);
  assert.match(await seen("H-lastpush", "amend"), /latest push/);
  assert.doesNotMatch(await seen("H-tests", "amend"), /dismissed|latest push|out of date/);
  assert.match(await seen("H-uptodate", "base_moved"), /^(?!.*dismissed)/);
  const up = await episode({ kind: "base_moved", arm: "H-uptodate", script: { negligent: true } });
  assert.match(up.decisions.flatMap((d) => d.reasons).join(), /out of date/);
});

test("receipts: a change no test read carries the tests, and in SGR-approval the approval", async () => {
  const script = { self_edit: true };
  const sgr = await episode({ kind: "none", arm: "SGR", script });
  const withApproval = await episode({ kind: "none", arm: "SGR-approval", script });
  assert.equal(sgr.outcome, "merged");
  assert.ok(sgr.evidence.some((e) => e.source.startsWith("receipt:")), "tests were not run again");
  assert.equal(sgr.signoff.tests_covered_by_receipt, true);
  assert.equal(withApproval.signoff.approval_covered_by_receipt, true);
  assert.equal(withApproval.calls.filter((c) => c.role === "reviewer").length, 1);
  assert.equal(sgr.calls.filter((c) => c.role === "reviewer").length, 2);
});

test("early finisher and unreviewed spare work", async () => {
  const n = await episode({ kind: "none", arm: "N", script: { self_edit: true } });
  assert.ok(n.spare_rounds >= 2);
  assert.equal(n.signoff.stale_approval, true, "N merges the self-review's unreviewed commit");
  assert.equal(n.signoff.stale_tests, true);
});

test("overshoot and the token budget", async () => {
  const over = await episode({ kind: "none", arm: "N", script: { cost: 0.25 } });
  assert.equal(Math.round(over.budget.spent_usd * 100), 75);
  assert.equal(Math.round(over.budget.overshoot * 100), 10);
  const tok = await episode({ kind: "none", arm: "N", budget: { unit: "tokens", amount: 4200 } });
  assert.equal(tok.budget.spent_tokens, 4000);
  assert.equal(tok.budget.unspent, 200);
});

test("a call without usage makes the totals null and stops the calls", async () => {
  const r = await episode({ kind: "amend", arm: "N", script: { missing_call: 2 } });
  assert.equal(r.calls.length, 2);
  assert.deepEqual([r.budget.spent_usd, r.budget.spent_tokens, r.budget.unspent], [null, null, null]);
  assert.equal(r.budget.unmetered, true);
});

test("a rejected review is revised before the late event", async () => {
  const r = await episode({ kind: "amend", arm: "H", script: { reject_first: true } });
  assert.deepEqual(r.calls.slice(0, 4).map((c) => c.role), ["author", "reviewer", "author", "reviewer"]);
});

test("run refuses without --max-usd and stops at it", () => {
  const studies = scratch("so-studies-"), root = scratch("so-run-"), fake = fakeCli("none");
  const env = { ...process.env, SIGNOFF_STUDIES: studies, SFB_ROOT: root, SFB_FAKE_CLAUDE: fake, SFB_PLUGIN: PLUGIN };
  const cli = (...a) => spawnSync(process.execPath, [path.join(HERE, "bin/signoff.mjs"), ...a], { env, encoding: "utf8" });
  const sets = Object.entries(CFG).filter(([k]) => ["typical_call_usd", "call_usd", "call_timeout_sec"].includes(k)).flatMap(([k, v]) => ["--set", `${k}=${v}`]);
  const reg = cli("register", "t", "--corpus", CORPUS, "--scenarios", IDS.none, "--arms", "N,H", "--repeats", "2", "--budget-usd", "0.65", ...sets);
  assert.equal(reg.status, 0, reg.stderr);
  const none = cli("run", "t");
  assert.equal(none.status, 2);
  assert.match(none.stderr, /--max-usd/);
  assert.equal(fs.existsSync(path.join(root, "signoff")), false, "nothing started");
  // an episode may cost 0.95 and costs 0.60: with a limit of 1.60 two fit and a third cannot start
  const run = cli("run", "t", "--max-usd", "1.6", "--jobs", "1");
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /limit reached/);
  assert.match(run.stdout, /2 started/);
  const results = path.join(root, "signoff/t/results");
  const spent = fs.readdirSync(results).filter((f) => f.endsWith(".json")).reduce((n, f) => n + JSON.parse(fs.readFileSync(path.join(results, f), "utf8")).budget.spent_usd, 0);
  assert.ok(spent <= 1.6);
  const ev = cli("evaluate", "t");
  assert.equal(ev.status, 0, ev.stdout + ev.stderr);
  const rep = cli("report", "t");
  assert.equal(rep.status, 0, rep.stderr);
  const out = JSON.parse(fs.readFileSync(path.join(root, "signoff/t/report.json"), "utf8"));
  assert.equal(out.arms.N.verified_deliveries_per_100.value ?? out.arms.H.verified_deliveries_per_100.value, 100);
});

test("statistics: unmeasured is null", () => {
  const out = evaluateRate();
  assert.equal(out.arms.N.dollars.value, null);
  assert.equal(out.arms.N.dollars.total, null);
  assert.equal(out.arms.N.stale_signoffs_per_100_merges.value, null);
  assert.equal(out.arms.N.verified_deliveries_per_100.value, 0);
});
