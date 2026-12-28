// Signoff study: calibrate, register, run, evaluate, report, with fake models and the real gates.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fakeCli, scratch, HERE, CORPUS, PLUGIN, IDS, CFG } from "./signoff-helpers.mjs";

function world(script) {
  const studies = scratch("so-studies-"), root = scratch("so-run-");
  const env = { ...process.env, SIGNOFF_STUDIES: studies, SFB_ROOT: root, SFB_FAKE_CLAUDE: fakeCli("none", script), SFB_PLUGIN: PLUGIN };
  const cli = (args, extra = {}) => spawnSync(process.execPath, [path.join(HERE, "bin/signoff.mjs"), ...args], { env: { ...env, ...extra }, encoding: "utf8" });
  return { studies, root, cli };
}
const sets = ["typical_call_usd", "call_usd", "call_timeout_sec"].flatMap((k) => ["--set", `${k}=${CFG[k]}`]);
const reg = (name, arms, ...more) => ["register", name, "--corpus", CORPUS, "--scenarios", IDS.none, "--arms", arms, "--repeats", "2", "--budget-usd", "0.65", ...sets, ...more];

test("register and run refuse a stand-in gate", () => {
  const { cli, studies } = world();
  const standin = path.join(scratch("so-standin-"), "standin.mjs");
  fs.writeFileSync(standin, 'export const createClient = () => ({ name: "x" });\nexport const createReceipts = () => ({ name: "x" });\n');
  for (const [name, env] of [["SIGNOFF_AIGOV_CLIENT", "G"], ["SIGNOFF_RECEIPTS", "SGR"]]) {
    const r = cli(reg("t", `H,${env}`), { [name]: standin });
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, /stand-in/);
  }
  assert.equal(fs.readdirSync(studies).length, 0);
  assert.equal(cli(reg("ok", "H,G")).status, 0);
  const run = cli(["run", "ok", "--max-usd", "5"], { SIGNOFF_AIGOV_CLIENT: standin });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /stand-in/);
});

test("run refuses without --max-usd, stops at it, then evaluate and report", () => {
  const { cli, root } = world();
  assert.equal(cli(reg("t", "H,G")).status, 0);
  const none = cli(["run", "t"]);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /--max-usd/);
  assert.equal(fs.existsSync(path.join(root, "signoff")), false, "nothing started");
  // an episode may cost 0.95 and costs 0.60: with a limit of 1.60 two fit and a third cannot start
  const run = cli(["run", "t", "--max-usd", "1.6", "--jobs", "1"]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /limit reached/);
  assert.match(run.stdout, /2 started/);
  const results = path.join(root, "signoff/t/results");
  const spent = fs.readdirSync(results).filter((f) => f.endsWith(".json")).reduce((n, f) => n + JSON.parse(fs.readFileSync(path.join(results, f), "utf8")).budget.spent_usd, 0);
  assert.ok(spent <= 1.6);
  const ev = cli(["evaluate", "t"]);
  assert.equal(ev.status, 0, ev.stdout + ev.stderr);
  const rep = cli(["report", "t"]);
  assert.equal(rep.status, 0, rep.stderr);
  const out = JSON.parse(fs.readFileSync(path.join(root, "signoff/t/report.json"), "utf8"));
  const some = out.arms.H.verified_deliveries_per_100.value === null ? out.arms.G : out.arms.H;
  assert.equal(some.verified_deliveries_per_100.value, 100);
  assert.equal(some.at_first_decision.verified_deliveries_per_100.value, 100);
});

test("calibrate measures the typical call and the base rate; register takes them, or refuses a low rate", () => {
  const { cli, studies } = world();
  assert.equal(cli(["calibrate"]).status, 2);
  const run = cli(["calibrate", "--max-usd", "20", "--repeats", "1"]);
  assert.equal(run.status, 0, run.stderr);
  const c = JSON.parse(fs.readFileSync(path.join(studies, "calibration.json"), "utf8"));
  assert.equal(c.complete, true);
  assert.equal(c.episodes, 8);
  assert.deepEqual([c.set.typical_call_usd, c.set.budget_usd, c.set.typical_call_tokens, c.set.budget_tokens], [0.1, 0.75, 1000, 7500]);
  // the fake author only knows one scenario's answer, so the other three are bad or unmerged work
  assert.equal(typeof c.base_rate.H.bad_per_100, "number");
  const args = ["register", "t", "--corpus", CORPUS, "--arms", "N,H", "--calibration", path.join(studies, "calibration.json")];
  const bad = path.join(studies, "low.json");
  fs.writeFileSync(bad, JSON.stringify({ ...c, under_floor: true }));
  assert.match(cli([...args.slice(0, -1), bad]).stderr, /under 8 per 100/);
  fs.writeFileSync(path.join(studies, "calibration.json"), JSON.stringify({ ...c, under_floor: false }));
  const ok = cli(args);
  assert.equal(ok.status, 0, ok.stderr);
  const registered = JSON.parse(fs.readFileSync(path.join(studies, "t.json"), "utf8"));
  assert.deepEqual([registered.budget.amount, registered.config.typical_call_usd], [0.75, 0.1]);
  assert.match(cli(["register", "u", "--corpus", CORPUS]).stderr, /--calibration/);
});
