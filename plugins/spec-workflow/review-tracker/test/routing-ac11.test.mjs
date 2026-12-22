// AC-11 (model-routing plan, step 9): the rules-only arm and the report. Every routed or fallback decision carries a rules-only pick
// (a fixed one carries none); the `## Routing` table of a closed build, `impl_status` and the review `status` show the three arms
// with exact counts; `export` writes the stored decisions whole. Run it through `node test/routing-pins.mjs AC-11`. Expected values
// are the plan's `## Pins` P-11.1 to P-11.6, written out here (not read from the code under test).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake } from "./routing-fixtures.mjs";
import { BIN, read, scripted, setup } from "./routing-ac1011-flow.mjs";

const E = await setup("ac11");
const { F, root } = E;
const router = await import("../server/router.mjs");
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

const exportLines = (trackerFile) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [BIN, "export", trackerFile], { encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
};

// the cells of one row of the report's `## Routing` table, keyed by column header
const routingTable = (report) => {
  const at = report.indexOf("\n## Routing\n");
  assert.ok(at >= 0, "the report has a `## Routing` section");
  const section = report.slice(at + 1).split("\n## ")[0];
  const rows = section.split("\n").filter((l) => l.startsWith("|")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
  const [header, , ...body] = rows;
  const table = Object.fromEntries(body.map((cells) => [cells[0], Object.fromEntries(header.slice(1).map((h, i) => [h, cells[i + 1]]))]));
  return { header, table, section };
};

const EXPECTED = {
  executor: { decisions: "3", "fixed arm": "3", "rules-only quick/standard/high/fixed": "1/1/0/1", "routed quick/standard/high": "1/1/0", fallbacks: "low confidence 1", fixed: "0", escalations: "1", floors: "0", requests: "3", "latency median ms": "200", "latency max ms": "300" },
  attester: { decisions: "3", "fixed arm": "3", "rules-only quick/standard/high/fixed": "1/1/0/1", "routed quick/standard/high": "1/0/1", fallbacks: "timeout 1", fixed: "0", escalations: "0", floors: "1", requests: "3", "latency median ms": "150", "latency max ms": "3500" },
  gate: { decisions: "4", "fixed arm": "4", "rules-only quick/standard/high/fixed": "0/2/0/2", "routed quick/standard/high": "0/4/0", fallbacks: "0", fixed: "0", escalations: "0", floors: "4", requests: "4", "latency median ms": "25", "latency max ms": "60" },
};
const EXPECTED_ROW = (e) => ({
  decisions: Number(e.decisions),
  fixed_arm: Number(e["fixed arm"]),
  fixed: Number(e.fixed),
  escalations: Number(e.escalations),
  floors: Number(e.floors),
  requests: Number(e.requests),
  latency_median_ms: Number(e["latency median ms"]),
  latency_max_ms: Number(e["latency max ms"]),
});

test("P-11.1 every routed or fallback decision has rules_only.tier and every fixed one has rules_only null; the attester, executor and equal-facts pins hold", async (t) => {
  const s = await scripted(E);
  const st = read(s.b.run.state_file);
  const gate = read(s.gateFile);
  for (const d of [...st.routing.decisions, ...gate.routing.decisions]) {
    if (d.fixed) assert.equal(d.rules_only, null, `${d.id}: a fixed decision has no rules-only pick`);
    else assert.ok(["quick", "standard", "high", "fixed"].includes(d.rules_only?.tier), `${d.id}: rules_only.tier`);
  }
  const att = st.routing.decisions.filter((d) => d.point === "attester");
  const exe = st.routing.decisions.filter((d) => d.point === "executor");
  // attestations: a tests-only iteration quick, a 40-line source diff standard, a 400-line source diff fixed
  assert.deepEqual(att.map((d) => [d.facts.changed_lines, d.rules_only.tier]), [[40, "standard"], [3, "quick"], [400, "fixed"]]);
  // executor: a first iteration of a step with a source path fixed, of an all-tests step quick; a second iteration after a 40-line source diff standard
  assert.deepEqual(exe.map((d) => [d.iteration, d.rules_only.tier]), [[1, "fixed"], [2, "standard"], [1, "quick"]]);
  // two attestations with identical facts and different fake answers (stakes 0 and 0.4) have the same rules-only tier
  resetRouting();
  const b = await E.build("p111", E.plan({ slug: "equal", steps: [{ files: "src/a.mjs", check: "test -f README.md" }, { files: "src/b.mjs", check: "test -f NOTES.md" }] }), { routing: "live" });
  await F.route(b, ["T-1", "T-2"]);
  const lanes = [];
  for (const id of ["T-1", "T-2"]) {
    setFake({ complexity: 0, capability: 0 });
    const lane = await F.assignIteration(b, id);
    await F.finishIteration(b, lane, `mkdir -p tests && printf 'x\\n' > tests/${id}.test.mjs`);
    lanes.push(lane);
  }
  setFake({ complexity: 0, capability: 0, stakes: 0 });
  await F.assignAttest(b, lanes[0]);
  setFake({ complexity: 0, capability: 0, stakes: 0.4 });
  await F.assignAttest(b, lanes[1]);
  const [x, y] = F.decisionsOf(b, "attester");
  assert.deepEqual(x.facts, y.facts);
  assert.equal(x.answers.touches_stakes.noul, 0);
  assert.equal(y.answers.touches_stakes.noul, 0.4);
  assert.equal(x.rules_only.tier, "quick");
  assert.equal(y.rules_only.tier, x.rules_only.tier);
  pinRan(t, "P-11.1");
});

test("P-11.2 the `## Routing` rows of the closed live build read exactly the plan's numbers, and impl_status routing.summary holds the same", async (t) => {
  const s = await scripted(E);
  assert.equal(s.closed.outcome ?? read(s.b.run.state_file).outcome, "complete");
  const { header, table } = routingTable(fs.readFileSync(s.closed.report, "utf8"));
  assert.deepEqual(header, ["point", "decisions", "fixed arm", "rules-only quick/standard/high/fixed", "routed quick/standard/high", "fallbacks", "fixed", "escalations", "floors", "requests", "latency median ms", "latency max ms"]);
  assert.deepEqual(Object.keys(table), ["executor", "attester", "gate"]);
  for (const point of Object.keys(EXPECTED)) assert.deepEqual(table[point], { ...EXPECTED[point] }, `${point} row`);
  assert.match(fs.readFileSync(s.closed.report, "utf8"), /^Vendor picks: .+$/m);
  const summary = E.call("impl_status", { run_id: s.b.run.run_id }).routing.summary;
  assert.deepEqual(Object.keys(summary), ["executor", "attester", "gate"]);
  for (const point of Object.keys(EXPECTED)) {
    const e = EXPECTED[point];
    const row = summary[point];
    const [rq, rs, rh, rf] = e["rules-only quick/standard/high/fixed"].split("/").map(Number);
    const [oq, os, oh] = e["routed quick/standard/high"].split("/").map(Number);
    assert.deepEqual({ ...row, rules_only: undefined, routed: undefined, fallbacks: undefined }, { ...EXPECTED_ROW(e), rules_only: undefined, routed: undefined, fallbacks: undefined }, `${point} counts`);
    assert.deepEqual(row.rules_only, { quick: rq, standard: rs, high: rh, fixed: rf }, `${point} rules-only`);
    assert.deepEqual(row.routed, { quick: oq, standard: os, high: oh }, `${point} routed`);
    assert.deepEqual(row.fallbacks, e.fallbacks === "0" ? {} : { [e.fallbacks.replace(/ \d+$/, "")]: Number(e.fallbacks.split(" ").at(-1)) }, `${point} fallbacks`);
  }
  pinRan(t, "P-11.2");
});

test("P-11.3 export prints one line per stored decision, deep-equal to routing.decisions in order", async (t) => {
  const s = await scripted(E);
  const stored = read(s.b.run.state_file).routing.decisions;
  assert.equal(stored.length, 6);
  assert.deepEqual(exportLines(s.b.run.state_file), stored);
  pinRan(t, "P-11.3");
});

test("P-11.4 export on the gate run's tracker prints its 4 gate decisions, deep-equal to the stored ones", async (t) => {
  const s = await scripted(E);
  const stored = read(s.gateFile).routing.decisions;
  assert.equal(stored.length, 4);
  assert.deepEqual(exportLines(s.gateFile), stored);
  pinRan(t, "P-11.4");
});

test("P-11.5 a live plan-review run: after cycle 1 and cycle 2 status shows routing.summary for plan_review with the exact counts", async (t) => {
  resetRouting();
  setFake({ complexity: 0, capability: 0, latency_ms: 80 });
  const base = path.join(root, "p115");
  fs.mkdirSync(base, { recursive: true });
  const planFile = path.join(base, "demo.plan.md");
  fs.writeFileSync(planFile, "# plan\n\nline one\n");
  fs.writeFileSync(path.join(base, "demo.md"), "# spec\n\n## Stakes\n\n- Never acceptable:\n  - a verifier is never weakened\n- Routine scale: small\n");
  const lanes = [
    { lane: "codex", role: "verify", lens: "plan lens", model: "gpt-6.2-astra", effort: "medium" },
    { lane: "claude-blind", role: "discover", model: "claude-opus-5-6", effort: "high" },
  ];
  const run = E.call("create_run", { name: "p115", lanes, base_dir: base, review_contract_version: 0, snapshot: sha(planFile), artifact_path: planFile, routing: "live" });
  const cycle = (n) => {
    for (const { lane } of lanes) {
      const prompt = path.join(base, `prompt-${n}-${lane}.md`);
      fs.writeFileSync(prompt, "review\n");
      const a = E.call("assign_task", { run_id: run.run_id, lane, prompt_file: prompt });
      fs.writeFileSync(a.output_file, "ok\nVERDICT: SHIP\n");
      E.call("record_result", { run_id: run.run_id, lane });
    }
  };
  cycle(1);
  fs.appendFileSync(planFile, "edit 1\n");
  E.call("next_cycle", { run_id: run.run_id, snapshot: sha(planFile), artifact_path: planFile, force: true });
  cycle(2);
  const state = read(path.join(base, "review-run", "tracker.json"));
  const ds = state.routing.decisions;
  assert.equal(ds.length, 4);
  assert.deepEqual(ds.map((d) => d.fixed ?? "routed"), ["routed", "routed", "routed", "routed"]);
  const summary = E.call("status", { run_id: run.run_id }).routing.summary;
  assert.deepEqual(Object.keys(summary), ["plan_review"]);
  const row = summary.plan_review;
  assert.equal(row.decisions, 4);
  assert.equal(row.fixed_arm, 4);
  assert.equal(row.requests, 4);
  assert.equal(row.fixed, 0);
  assert.deepEqual(row.fallbacks, {});
  assert.equal(row.latency_median_ms, 80);
  assert.equal(row.latency_max_ms, 80);
  const count = (tiers, pick) => Object.fromEntries(tiers.map((k) => [k, ds.filter((d) => pick(d) === k).length]));
  assert.deepEqual(row.rules_only, count(["quick", "standard", "high", "fixed"], (d) => d.rules_only?.tier));
  assert.deepEqual(row.routed, count(["quick", "standard", "high"], (d) => (d.fixed ? null : d.routed.tier)));
  assert.equal(row.routed.standard, 4, "all four routed lanes ran the review floor");
  pinRan(t, "P-11.5");
});

test("P-11.6 rulesOnlyTier takes the point, the role and the ceiling; the tracker stores the run's ceiling on the decision", async (t) => {
  const f = { protected: true, tests_docs_only: true, changed_lines: null, streak: 0, iteration: 1, replan: false, prev_tier: null, min_tier: null };
  const exec = (ceiling, facts = f) => router.rulesOnlyTier(facts, { point: "executor", role: "executor", ceiling });
  assert.equal(exec("high"), "standard");
  assert.equal(router.rulesOnlyTier(f, { point: "attester", role: "attester", ceiling: "high" }), "high");
  assert.equal(exec("quick"), "standard", "a floor wins over the ceiling");
  const open = { ...f, protected: false };
  assert.equal(exec("high", open), "quick");
  const forty = { ...open, tests_docs_only: false, changed_lines: 40 };
  assert.equal(exec("high", forty), "standard");
  assert.equal(exec("quick", forty), "quick", "the ceiling-only control");
  assert.equal(router.rulesOnlyTier({ ...open, iteration: null }, { point: "plan_review", role: "verify", ceiling: "quick" }), "standard", "the review floor");
  // through the tracker: a live build created with routing_ceiling quick, one unprotected 40-line source diff attested
  resetRouting();
  setFake({ complexity: 4, capability: 4 });
  const b = await E.build("p116", E.plan({ slug: "ceiling", steps: [{ files: "src/a.mjs", check: "test -f README.md" }] }), { routing: "live", routing_ceiling: "quick" });
  await F.route(b, ["T-1"]);
  const lane = await F.assignIteration(b, "T-1");
  await F.finishIteration(b, lane, "mkdir -p src && seq 1 40 > src/a.mjs");
  await F.assignAttest(b, lane);
  const [d] = F.decisionsOf(b, "attester");
  assert.equal(d.facts.changed_lines, 40);
  assert.equal(d.rules_only.tier, "quick", "a caller that passed ceiling high would store standard");
  pinRan(t, "P-11.6");
});
