// AC-5 (model-routing plan, step 2): the router core falls back to the fixed settings on every failure, validates every input
// once against its IC schema, maps typed answers to a tier by the documented policy, and the pin runner credits only a pin
// whose own test ran and passed. Run it through `node test/routing-pins.mjs AC-5`. Expected values come from the plan's `## Pins`.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pinRan } from "./routing-pins.mjs";
import { answersAt, noKeyChild, resetRouting, setFake, startHttpServer, startLog, useHttp, validAnswers, validRequest } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const router = await import(path.join(SERVER, "router.mjs"));
const schema = await import(path.join(SERVER, "router-schema.mjs"));
const { decide, tierFromAnswers, applyGuards, validateMenu, defaultMenu, questions, buildLaneState, buildReviewState, ROUTING_POLICY } = router;
const { effortError } = await import(path.join(SERVER, "prompts.mjs"));

// Node 24 runs the pin runner (KI-8); the ordinary suite also runs on 22 and 23, where only the runner pins are skipped.
const SKIP = Number(process.versions.node.split(".")[0]) < 24 ? "pin runner needs Node 24 (KI-8)" : false;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "routing-ac05-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const FIXED = { vendor: "claude", model: null, effort: "xhigh", tier: null };
const near = (a, b) => Math.abs(a - b) < 1e-9;
// every decision the P-5.12 and P-5.13 runs produced, for P-5.15
const produced = [];
const run = (point, over) => runRaw(validRequest(point, over));
const runRaw = (req) => {
  const d = decide(req);
  produced.push(d);
  return d;
};

test("P-5.1 decide times out at 3500 ms into the fixed settings", (t) => {
  resetRouting();
  setFake({ delay_ms: 10000 });
  const t0 = performance.now();
  const d = run("executor");
  const ms = performance.now() - t0;
  assert.ok(ms < 4500, `returned after ${ms} ms`);
  assert.equal(d.fallback, "timeout");
  assert.deepEqual(d.routed, FIXED);
  assert.deepEqual(d.ran, FIXED);
  assert.equal(d.answers, null);
  assert.equal(d.latency_ms, 3500);
  resetRouting();
  pinRan(t, "P-5.1");
});

test("P-5.2 decide survives a throwing request and a missing key", (t) => {
  resetRouting();
  setFake({ throw: true });
  const d = run("executor");
  assert.match(d.fallback, /error/);
  assert.deepEqual(d.ran, FIXED);
  resetRouting();
  const script = `import { decide } from ${JSON.stringify(path.join(SERVER, "router.mjs"))};
    process.stdout.write(JSON.stringify(decide(${JSON.stringify(validRequest("executor"))})));`;
  const nokey = noKeyChild(script);
  assert.equal(nokey.fallback, "missing key");
  assert.deepEqual(nokey.ran, FIXED);
  assert.equal(nokey.answers, null);
  pinRan(t, "P-5.2");
});

test("P-5.3 low confidence falls back and keeps the answers it received", (t) => {
  resetRouting();
  setFake({ confidence_complexity: 0.2, confidence_capability: 0.9 });
  let d = run("executor");
  assert.equal(d.fallback, "low confidence");
  assert.equal(d.answers.complexity.confidence, 0.2);
  assert.equal(d.answers.capability_deserved.confidence, 0.9);
  assert.deepEqual(d.ran, FIXED);
  setFake({ confidence_capability: 0.2, confidence_complexity: 0.9 });
  d = run("executor");
  assert.equal(d.fallback, "low confidence");
  assert.equal(d.answers.capability_deserved.confidence, 0.2);
  assert.equal(d.answers.complexity.confidence, 0.9);
  setFake({ confidence_capability: 0.34, confidence_complexity: 0.34 });
  d = run("executor");
  assert.equal(d.fallback, undefined);
  assert.equal(d.routed.tier, "standard");
  resetRouting();
  pinRan(t, "P-5.3");
});

test("P-5.4 tierFromAnswers maps Scores and the reasoning nudge onto the cuts", (t) => {
  const cases = [
    [0, 0, 0.1, 0, "quick"],
    [2, 2, 0.1, 0.5, "standard"],
    [2, 2, 0.7, 0.6, "standard"],
    [3, 2, 0.7, 0.7375, "high"],
    [4, 4, 0.1, 1.0, "high"],
    [1, 1, 0.1, 0.25, "quick"],
    [1, 2, 0.1, 0.3625, "standard"],
  ];
  for (const [c, k, deep, demand, tier] of cases) {
    const r = tierFromAnswers(answersAt(c, k, deep));
    assert.ok(near(r.demand, demand), `(${c}, ${k}, ${deep}): demand ${r.demand}, expected ${demand}`);
    assert.equal(r.tier, tier, `(${c}, ${k}, ${deep})`);
  }
  assert.deepEqual(tierFromAnswers(validAnswers({ complexity: { confidence: 0.1 } })), { fallback: "low confidence" });
  pinRan(t, "P-5.4");
});

const FACTS = { protected: false, streak: 0, iteration: 1, replan: false, prev_tier: null, min_tier: null, fixed_reason: null, locked_vendor: null, tests_docs_only: false, changed_lines: null };
const facts = (over = {}) => ({ ...FACTS, ...over });
const names = (r) => r.guards.map((g) => g.guard);

test("P-5.5 applyGuards runs the ceiling, then escalation and monotonicity, then the floors", (t) => {
  let r = applyGuards({ point: "plan_review", role: "verify", tier: "high", ceiling: "quick", facts: facts({ iteration: null }), answers: null });
  assert.equal(r.tier, "standard");
  assert.deepEqual(names(r), ["ceiling", "review floor"]);
  r = applyGuards({ point: "attester", role: "attester", tier: "quick", ceiling: "standard", facts: facts({ protected: true }), answers: null });
  assert.equal(r.tier, "high");
  r = applyGuards({ point: "executor", role: "executor", tier: "high", ceiling: "standard", facts: facts(), answers: null });
  assert.equal(r.tier, "standard");
  assert.deepEqual(names(r), ["ceiling"]);
  r = applyGuards({ point: "executor", role: "executor", tier: "quick", ceiling: "standard", facts: facts({ iteration: 3 }), answers: null });
  assert.equal(r.tier, "high");
  assert.deepEqual(names(r), ["escalation"]);
  assert.match(r.guards[0].why, /iteration 3/);
  r = applyGuards({ point: "attester", role: "attester", tier: "quick", ceiling: "standard", facts: facts({ min_tier: "high" }), answers: null });
  assert.equal(r.tier, "high");
  assert.deepEqual(names(r), ["monotonic"]);
  // the stakes answer raises a floor, never lowers one
  r = applyGuards({ point: "executor", role: "executor", tier: "quick", facts: facts(), answers: validAnswers({ touches_stakes: { noul: 0.4 } }) });
  assert.equal(r.tier, "standard");
  assert.match(r.guards[0].why, /touches_stakes/);
  r = applyGuards({ point: "executor", role: "executor", tier: "quick", facts: facts(), answers: validAnswers({ touches_stakes: { noul: 0.1 } }) });
  assert.deepEqual(r, { tier: "quick", guards: [] });
  assert.deepEqual(schema.TIERS, ["quick", "standard", "high"]);
  assert.equal(ROUTING_POLICY.version, "routing-policy-v1");
  pinRan(t, "P-5.5");
});

test("P-5.6 shadow runs the fixed settings, live the routed ones, and the kill switch makes no request", (t) => {
  resetRouting();
  const log = startLog(tmp);
  const menu = defaultMenu();
  const std = menu.claude.find((e) => e.tier === "standard");
  const shadow = run("executor", { mode: "shadow" });
  assert.equal(shadow.mode, "shadow");
  assert.deepEqual(shadow.routed, { vendor: "claude", model: null, effort: std.effort, tier: "standard" });
  assert.equal(shadow.trace.vendor_reason, "configured provider");
  assert.deepEqual(shadow.ran, shadow.fixed_choice);
  assert.deepEqual(shadow.ran, FIXED);
  const live = run("executor", { mode: "live" });
  assert.deepEqual(live.ran, live.routed);
  assert.equal(log.count(), 2);
  process.env.SPEC_ROUTING = "off";
  assert.equal(decide(validRequest("executor", { mode: "shadow" })), null);
  assert.equal(decide(validRequest("executor", { mode: "live" })), null);
  assert.equal(log.count(), 2, "the kill switch made a request");
  resetRouting();
  pinRan(t, "P-5.6");
});

// ---- the pin runner (step 1 delivers it, so these pins test it) ----

const RUNNER = path.join(HERE, "routing-pins.mjs");
const FX = path.join(HERE, "fixtures", "routing-pins");
const IDS = Array.from({ length: 18 }, (_, i) => `P-5.${i + 1}`);
// NODE_TEST_CONTEXT is set on purpose: the runner must still run its child as a standalone run (the nested-context case)
function runPins(file) {
  const env = { ...process.env, NODE_TEST_CONTEXT: "child-v8" };
  delete env.ROUTING_PIN_LOG;
  const r = spawnSync(process.execPath, [RUNNER, "AC-5", "--file", file], { encoding: "utf8", env, cwd: tmp });
  return { status: r.status, out: r.stdout, all: r.stdout + r.stderr };
}
const failedIds = (out) => [...out.matchAll(/^(P-\d+\.\d+) FAILED/gm)].map((m) => m[1]);
const creditedIds = (out) => [...out.matchAll(/^(P-\d+\.\d+) credited/gm)].map((m) => m[1]);
const pinTest = (id, opts = "") => `test(${JSON.stringify(`${id} x`)}, ${opts}(t) => { pinRan(t, ${JSON.stringify(id)}); });`;
function fixture(name, body) {
  const file = path.join(tmp, name);
  fs.writeFileSync(file, `import { test, describe } from "node:test";\nimport { pinRan } from ${JSON.stringify(RUNNER)};\n${body}\n`);
  return file;
}

test("P-5.7 a pin inside a describe is not credited, skipped or not", { skip: SKIP }, (t) => {
  const rest = IDS.slice(1).map((id) => pinTest(id)).join("\n");
  const skipped = runPins(fixture("p57-skipped.test.mjs", `${rest}\ndescribe("wrapper", { skip: true }, () => { test("P-5.1 x", (t) => { pinRan(t, "P-5.1"); }); });`));
  assert.equal(skipped.status, 1, skipped.all);
  assert.deepEqual(failedIds(skipped.out), ["P-5.1"], skipped.all);
  const live = runPins(fixture("p57-live.test.mjs", `${rest}\ndescribe("wrapper", () => { test("P-5.1 x", (t) => { pinRan(t, "P-5.1"); }); });`));
  assert.equal(live.status, 1, live.all);
  assert.deepEqual(failedIds(live.out), ["P-5.1"], live.all);
  pinRan(t, "P-5.7");
});

test("P-5.8 a missing, todo or skipped pin fails the run", { skip: SKIP }, (t) => {
  const missing = runPins(path.join(FX, "ac5-missing.mjs"));
  assert.equal(missing.status, 1, missing.all);
  assert.deepEqual(failedIds(missing.out), ["P-5.3"], missing.all);
  for (const f of ["ac5-todo.mjs", "ac5-skipped.mjs"]) {
    const r = runPins(path.join(FX, f));
    assert.equal(r.status, 1, `${f}: ${r.all}`);
    assert.deepEqual(creditedIds(r.out), [], `${f}: nothing is credited`);
  }
  pinRan(t, "P-5.8");
});

test("P-5.9 a run with every pin passing exits 0, a failing extra test makes it exit 1", { skip: SKIP }, (t) => {
  const ok = runPins(path.join(FX, "ac5-conforming.mjs"));
  assert.equal(ok.status, 0, ok.all);
  assert.deepEqual(creditedIds(ok.out), IDS);
  const bad = runPins(fixture("p59-bad.test.mjs", `${IDS.map((id) => pinTest(id)).join("\n")}\ntest("extra", () => { throw new Error("no"); });`));
  assert.equal(bad.status, 1, bad.all);
  assert.deepEqual(creditedIds(bad.out), []);
  pinRan(t, "P-5.9");
});

test("P-5.10 decide returns a plain object and the request child answers the four questions", (t) => {
  resetRouting();
  setFake({ complexity: 1, capability: 3 });
  for (const mode of ["shadow", "live"]) {
    const d = decide(validRequest("executor", { mode }));
    assert.equal(typeof d.then, "undefined");
    assert.equal(Object.getPrototypeOf(d), Object.prototype);
  }
  const state = validRequest("executor").state;
  const child = spawnSync(process.execPath, [path.join(SERVER, "router-request.mjs")], { input: JSON.stringify({ state, questions: questions(), timeout_ms: 3500 }), encoding: "utf8", env: process.env });
  assert.equal(child.status, 0, child.stderr);
  const out = JSON.parse(child.stdout);
  assert.equal(out.ok, true);
  assert.deepEqual(Object.keys(out.answers).sort(), ["capability_deserved", "complexity", "needs_deep_reasoning", "touches_stakes"]);
  assert.equal(out.answers.complexity.score, 1);
  assert.equal(out.answers.capability_deserved.score, 3);
  resetRouting();
  pinRan(t, "P-5.10");
});

test("P-5.11 the runner credits nothing for each IC-6 rule, and still credits the conforming file", { skip: SKIP }, (t) => {
  for (const f of ["ac5-exit-nonzero.mjs", "ac5-failing.mjs", "ac5-skipped.mjs", "ac5-todo.mjs", "ac5-duplicate.mjs", "ac5-no-marker.mjs"]) {
    const r = runPins(path.join(FX, f));
    assert.equal(r.status, 1, `${f}: ${r.all}`);
    assert.deepEqual(creditedIds(r.out), [], `${f}: nothing is credited`);
  }
  const ok = runPins(path.join(FX, "ac5-conforming.mjs"));
  assert.equal(ok.status, 0, ok.all);
  pinRan(t, "P-5.11");
});

// ---- P-5.12: IC-4 ----

const SCORE_KEYS = ["complexity", "capability_deserved"];
const LEGEND = (name) => Object.fromEntries(questions()[name].criteria.map((c, i) => [String(i), c]));
const PROBS = (v) => Object.fromEntries([0, 1, 2, 3, 4].map((i) => [String(i), typeof v === "function" ? v(i) : v]));
const violations = [
  ["Score without type", validAnswers({ complexity: { type: undefined } })],
  ["Score with type noul", validAnswers({ complexity: { type: "noul" } })],
  ["Score without legend", validAnswers({ complexity: { legend: undefined } })],
  ["legend keys 0..3", validAnswers({ complexity: { legend: Object.fromEntries(Object.entries(LEGEND("complexity")).slice(0, 4)) } })],
  ["legend values differ", validAnswers({ capability_deserved: { legend: { ...LEGEND("capability_deserved"), 2: "Some other description." } } })],
  ["Score without probabilities", validAnswers({ complexity: { probabilities: undefined } })],
  ["a probability of 1.2", validAnswers({ complexity: { probabilities: { ...PROBS(0), 0: 1.2 } } })],
  ["probabilities summing to 0.9", validAnswers({ complexity: { probabilities: PROBS(0.18) } })],
  ["score 5", validAnswers({ complexity: { score: 5 } })],
  ["confidence null", validAnswers({ complexity: { confidence: null } })],
  ["confidence the string NaN", validAnswers({ capability_deserved: { confidence: "NaN" } })],
  ["Noul without type", validAnswers({ touches_stakes: { type: undefined } })],
  ["noul 1.5", validAnswers({ needs_deep_reasoning: { noul: 1.5 } })],
  ["a missing question", validAnswers({ touches_stakes: undefined })],
  ["an extra question", validAnswers({ extra_question: { type: "noul", noul: 0.5 } })],
];

test("P-5.12 every IC-4 violation is an invalid answer, from the fake and from HTTP; a 0.98 sum is accepted", async (t) => {
  resetRouting();
  const wire = (answers) => JSON.parse(JSON.stringify(answers));
  for (const [label, sent] of violations) {
    setFake({ raw_answers: sent });
    const d = run("executor");
    assert.equal(d.fallback, "invalid answer", `fake: ${label}`);
    assert.deepEqual(d.routed, FIXED, label);
    assert.deepEqual(d.ran, FIXED, label);
    assert.equal(d.answers, null, label);
    assert.deepEqual(d.answers_received, wire(sent), label);
  }
  const server = await startHttpServer(tmp);
  try {
    resetRouting();
    useHttp(server.baseUrl);
    for (const [label, sent] of violations) {
      server.respond({ model: "local-test", usage: { input_tokens: 1, output_tokens: 1 }, answers: sent });
      const d = run("executor");
      assert.equal(d.fallback, "invalid answer", `http: ${label}`);
      assert.deepEqual(d.ran, FIXED, label);
      assert.equal(d.answers, null, label);
      assert.deepEqual(d.answers_received, wire(sent), label);
    }
    server.respond({ model: "local-test", usage: { input_tokens: 1, output_tokens: 1 }, answers: validAnswers({ complexity: { probabilities: { 0: 0.02, 1: 0.02, 2: 0.9, 3: 0.02, 4: 0.02 } } }) });
    const ok = run("executor");
    assert.equal(ok.fallback, undefined, "a sum of 0.98 is accepted");
    assert.equal(ok.routed.tier, "standard");
  } finally {
    server.stop();
    resetRouting();
  }
  pinRan(t, "P-5.12");
});

// ---- P-5.13: the hand-written table of IC-1, IC-2 and IC-3 ----

// Legal IC-3 values: effort-only menus. Each provider has three entries (quick, standard, high, in any order) with {tier, effort};
// `effort` is one the vendor's CLI accepts (claude: low..max; codex: none..max; agy: none..max; muse: none..ultra; grok: low..xhigh).
// Optional `models` maps valid model family ids (not `default`) to three effort-only tier entries validated for that model family.
const entryOf = (tier, effort) => ({ tier, effort });
const LONGEST_MODEL = "A" + "b0._:/-".repeat(14) + "z"; // 100 characters, the longest the pattern allows
const LEGAL_CLAUDE = [
  [entryOf("quick", "low"), entryOf("standard", "xhigh"), entryOf("high", "max")],
  [entryOf("high", "high"), entryOf("standard", "medium"), entryOf("quick", "low")],
];
const LEGAL_CODEX = [
  [entryOf("quick", "none"), entryOf("standard", "minimal"), entryOf("high", "max")],
  [entryOf("high", "xhigh"), entryOf("quick", "low"), entryOf("standard", "medium")],
];
const LEGAL_AGY = [
  [entryOf("quick", "none"), entryOf("standard", "medium"), entryOf("high", "max")],
  [entryOf("high", "xhigh"), entryOf("quick", "low"), entryOf("standard", "high")],
];
const LEGAL_MUSE = [
  [entryOf("quick", "none"), entryOf("standard", "minimal"), entryOf("high", "ultra")],
  [entryOf("high", "max"), entryOf("quick", "low"), entryOf("standard", "xhigh")],
];
const LEGAL_GROK = [
  [entryOf("quick", "low"), entryOf("standard", "medium"), entryOf("high", "xhigh")],
  [entryOf("high", "high"), entryOf("quick", "low"), entryOf("standard", "medium")],
];
const LEGAL_MODELS_MAP = [
  {},
  { "claude-sonnet-5-5": [entryOf("quick", "medium"), entryOf("standard", "high"), entryOf("high", "xhigh")] },
  { "gemini-4-carbon": [entryOf("quick", "low"), entryOf("standard", "medium"), entryOf("high", "high")], [LONGEST_MODEL]: [entryOf("quick", "low"), entryOf("standard", "medium"), entryOf("high", "high")] },
];

// section, key, nullable (true, false, "review": only on review points, "optional": missing ok but null refused, "safety"), legal values, and values outside the contract.
const TABLE = [
  ["facts", "protected", "safety", [true, false], []],
  ["facts", "streak", false, [0, 3], ["x", 1.5, -1]],
  ["facts", "iteration", "review", [1, 7], ["x", 1.5, 0, -1]],
  ["facts", "replan", false, [true, false], ["yes", 1, 0]],
  ["facts", "prev_tier", true, ["quick", "standard", "high", null], ["top", 1, ""]],
  ["facts", "min_tier", true, ["quick", "standard", "high", null], ["top", 1, ""]],
  ["facts", "fixed_reason", true, [null], [5, true, {}]],
  ["facts", "locked_vendor", true, ["claude", "codex", "agy", null], ["grok", 1, ""]],
  ["facts", "tests_docs_only", true, [true, false, null], ["yes", 1, 0]],
  ["facts", "changed_lines", true, [0, 400, null], ["x", 1.5, -1]],
  ["fixed", "vendor", false, ["claude"], ["gemini", 1, ""]],
  ["fixed", "model", true, ["claude-sonnet-5-5", null], [5, "", "bad model", "-bad", "default-but-" + "x".repeat(120)]],
  ["fixed", "effort", "review", ["high", "max"], [5, "", "ultra"]],
  ["fixed", "tier", true, [null], ["standard", 1]],
  ["routing_menu", "claude", false, LEGAL_CLAUDE, [{}, [], "x", 5]],
  ["routing_menu", "codex", false, LEGAL_CODEX, [{}, [], "x", 5]],
  ["routing_menu", "agy", false, LEGAL_AGY, [{}, [], "x", 5]],
  ["routing_menu", "muse", false, LEGAL_MUSE, [{}, [], "x", 5]],
  ["routing_menu", "grok", false, LEGAL_GROK, [{}, [], "x", 5]],
  ["routing_menu", "models", "optional", LEGAL_MODELS_MAP, [[], "x", 5, { default: LEGAL_CLAUDE[0] }, { "bad model": LEGAL_CLAUDE[0] }, { "gemini-4-carbon": [entryOf("quick", "xhigh"), entryOf("standard", "medium"), entryOf("high", "high")] }]],
  ["routing_menu.entry", "tier", false, ["quick", "standard", "high"], ["top", 1]],
  ["routing_menu.entry", "effort", false, ["low", "medium", "high", "xhigh", "max"], ["ultra", "", 5]],
];

// How a (section, key, value) lands in a request; `value` undefined means missing.
function requestWith(point, section, key, value) {
  if (section === "facts" || section === "fixed") return validRequest(point, { [section]: { [key]: value } });
  const menu = defaultMenu();
  if (section === "routing_menu") {
    if (value === undefined) delete menu[key];
    else menu[key] = value;
    if (key === "agy") return validRequest(point, { menu, fixed: { vendor: "agy", model: "gemini-4-neon", effort: "high", tier: null } });
    if (key === "muse") return validRequest(point, { menu, fixed: { vendor: "muse", model: null, effort: "high", tier: null } });
    if (key === "grok") return validRequest(point, { menu, fixed: { vendor: "grok", model: null, effort: "high", tier: null } });
  } else if (section === "routing_menu.entry") {
    if (value === undefined) delete menu.claude[0][key];
    else menu.claude[0][key] = value;
    // a legal tier on entry 0 keeps the list valid and nondecreasing: the other two entries take the two tiers left
    if (key === "tier" && ["quick", "standard", "high"].includes(value)) {
      const rest = ["quick", "standard", "high"].filter((x) => x !== value);
      const effByTier = { quick: "low", standard: "medium", high: "high" };
      menu.claude[0].effort = effByTier[value];
      menu.claude[1].tier = rest[0];
      menu.claude[1].effort = effByTier[rest[0]];
      menu.claude[2].tier = rest[1];
      menu.claude[2].effort = effByTier[rest[1]];
    } else if (key === "effort" && ["low", "medium", "high", "xhigh", "max"].includes(value)) {
      menu.claude[1].effort = value;
      menu.claude[2].effort = value;
    }
  }
  return validRequest(point, { menu });
}
const expectedField = (section, key) => {
  if (section === "routing_menu.entry") return new RegExp(`^routing_menu\\.claude(\\[0\\]|\\.quick)\\.${key}$`);
  return new RegExp(`^${section.replaceAll(".", "\\.")}\\.${key}(?![A-Za-z_])`);
};

test("P-5.13 every IC-1, IC-2 and IC-3 field: missing, wrong type and out of range give invalid input and no request", (t) => {
  resetRouting();
  const log = startLog(tmp);
  const fieldsOf = (s) => Object.keys(s.fields);
  // the table and the exported schemas list the same fields
  const listed = new Set([
    ...fieldsOf(schema.FACTS_SCHEMA).map((k) => `facts.${k}`),
    ...fieldsOf(schema.FIXED_SCHEMA).map((k) => `fixed.${k}`),
    ...fieldsOf(schema.MENU_SCHEMA).map((k) => `routing_menu.${k}`),
    ...fieldsOf(schema.MENU_ENTRY_SCHEMA).map((k) => `routing_menu.entry.${k}`),
  ]);
  const tabled = new Set(TABLE.map(([s, k]) => `${s}.${k}`));
  assert.deepEqual([...listed].filter((x) => !tabled.has(x)), [], "a schema field is missing from the table");
  assert.deepEqual([...tabled].filter((x) => !listed.has(x)), [], "a table field is not in the schema");

  // a request is counted from the call that produced the decision under test
  let lastBefore = 0;
  const counted = (req) => {
    lastBefore = log.count();
    return runRaw(req);
  };
  const invalid = (d, section, key, what) => {
    assert.equal(log.count(), lastBefore, `${what}: an invalid input made a request`);
    assert.equal(d.fallback, "invalid input", what);
    assert.match(d.invalid_field, expectedField(section, key), what);
    assert.equal(d.answers, null, what);
    assert.ok(d.rules_only?.tier === "fixed" && d.rules_only.label === "invalid input", what);
  };
  const accepted = (d, what) => assert.notEqual(d.fallback, "invalid input", `${what}: ${d.invalid_field}`);
  for (const [section, key, nullable, good, bad] of TABLE) {
    // each vendor tier list is required only when that vendor is the lane's configured provider
    const points = section === "routing_menu"
      ? (key === "claude" || key === "agy" ? ["executor"] : key === "muse" || key === "grok" ? ["plan_review"] : key === "models" ? ["executor", "attester", "plan_review"] : ["attester", "plan_review"])
      : section === "routing_menu.entry" ? ["executor", "attester", "plan_review"] : ["attester", "plan_review"];
    for (const point of points) {
      const review = point === "plan_review";
      const where = `${section}.${key} @ ${point}`;
      if (nullable === "safety") {
        for (const v of [undefined, null, "no", 0, 1]) {
          const d = counted(requestWith(point, section, key, v));
          accepted(d, `${where} = ${String(v)}`);
          assert.equal(d.facts.protected, true, `${where}: ${String(v)} counts as protected`);
          if (!review) assert.equal(d.routed.tier, "high", `${where}: the attester routes at high`);
        }
        continue;
      }
      const dm = counted(requestWith(point, section, key, undefined));
      if (nullable === "optional") accepted(dm, `${where} missing`);
      else invalid(dm, section, key, `${where} missing`);
      for (const v of bad) invalid(counted(requestWith(point, section, key, v)), section, key, `${where} = ${JSON.stringify(v)}`);
      const nullOk = nullable === true || (nullable === "review" && review);
      const dn = counted(requestWith(point, section, key, null));
      if (nullOk) accepted(dn, `${where} null`);
      else invalid(dn, section, key, `${where} null`);
      for (const v of good) accepted(counted(requestWith(point, section, key, v)), `${where} = ${JSON.stringify(v)}`);
    }
  }
  // legacy menu keys (`executor_vendor` and per-tier `model`) are refused with no request
  const withExecVendor = { ...defaultMenu(), executor_vendor: { quick: "run", standard: "run", high: "run" } };
  const dEv = counted(validRequest("executor", { menu: withExecVendor }));
  assert.equal(log.count(), lastBefore);
  assert.equal(dEv.fallback, "invalid input");
  assert.equal(dEv.invalid_field, "routing_menu.executor_vendor");
  const withTierModel = defaultMenu();
  withTierModel.claude[0] = { tier: "quick", model: "claude-haiku-5-5", effort: "low" };
  const dTm = counted(validRequest("executor", { menu: withTierModel }));
  assert.equal(log.count(), lastBefore);
  assert.equal(dTm.fallback, "invalid input");
  assert.equal(dTm.invalid_field, "routing_menu.claude[0].model");

  // effort-only routing never switches vendor or model family; only effort (and synchronized agy family suffix) changes by tier
  const demand = { quick: [0, 0], standard: [2, 2], high: [4, 4] };
  const menu = defaultMenu();
  const modelCases = [
    ["claude", null, { quick: [null, "low"], standard: [null, "medium"], high: [null, "high"] }],
    ["claude", "claude-sonnet-5-5", { quick: ["claude-sonnet-5-5", "medium"], standard: ["claude-sonnet-5-5", "high"], high: ["claude-sonnet-5-5", "xhigh"] }],
    ["codex", "gpt-6-luna", { quick: ["gpt-6-luna", "medium"], standard: ["gpt-6-luna", "high"], high: ["gpt-6-luna", "xhigh"] }],
    ["agy", "gemini-4-neon", { quick: ["gemini-4-neon-medium", "medium"], standard: ["gemini-4-neon-high", "high"], high: ["gemini-4-neon-xhigh", "xhigh"] }],
  ];
  for (const [vendor, model, expectedByTier] of modelCases) {
    for (const tier of ["quick", "standard", "high"]) {
      setFake({ complexity: demand[tier][0], capability: demand[tier][1] });
      const d = counted(validRequest("executor", { menu, fixed: { vendor, model, effort: "high", tier: null } }));
      const where = `${vendor}/${model ?? "null"} @ ${tier}`;
      accepted(d, where);
      assert.equal(d.fallback, undefined, where);
      assert.equal(d.routed.tier, tier, where);
      assert.equal(d.routed.vendor, vendor, where);
      assert.equal(d.trace.vendor_reason, "configured provider", where);
      assert.deepEqual([d.routed.model, d.routed.effort], expectedByTier[tier], where);
    }
  }
  setFake(null);
  // review lanes may carry muse and grok; build points may not
  accepted(run("plan_review", { fixed: { vendor: "muse", effort: "ultra", model: null }, menu: validRequest("plan_review").menu, facts: { fixed_reason: "no menu for muse" } }), "muse with its fixed reason");
  assert.equal(run("attester", { fixed: { vendor: "muse" } }).invalid_field, "fixed.vendor");
  // a valid fixed_reason is a fixed decision even when another fact is invalid
  const fixedDecision = run("attester", { facts: { fixed_reason: "closing gate", streak: "x", changed_lines: -3 } });
  assert.equal(fixedDecision.fixed, "closing gate");
  assert.equal(fixedDecision.fallback, undefined);
  assert.equal(fixedDecision.rules_only, null);
  // the state: a value outside IC-5a is invalid input naming the field
  const before = log.count();
  const badState = [
    ["state.step_text", run("executor", { state: { step_text: 5 } })],
    ["state.reviews", run("executor", { state: { reviews: -1 } })],
    ["state.gate_scope", run("gate", { state: { gate_scope: "partial" } })],
    ["state.open_findings.major", run("gate", { state: { open_findings: { critical: 0, major: -2, minor: 0, note: 0 } } })],
    ["state.diffstat[0].added", run("attester", { state: { diffstat: [{ path: "a", added: "3", removed: 0 }] } })],
  ];
  for (const [field, d] of badState) {
    assert.equal(d.fallback, "invalid input", field);
    assert.equal(d.invalid_field, field);
  }
  assert.equal(log.count(), before, "an invalid state made a request");
  resetRouting();
  pinRan(t, "P-5.13");
});

// ---- P-5.14: the tracker's own builders ----

test("P-5.14 states built by the tracker's builders validate and give a routed or fixed decision, never invalid input", (t) => {
  resetRouting();
  const files = ["src/a.mjs"];
  const lane = { task_id: "T-1", title: "Add a thing", step_text: "Add the thing.", files, stakes: "never break X", role: "executor", iteration: 1, reviews: 0, streak: 0, integrity_flags: 0 };
  const cases = [];
  // 1 executor, first iteration
  cases.push({
    point: "executor",
    state: buildLaneState({ ...lane, diff_hunks: "SENTINEL" }, "executor"),
    expect: { point: "executor", task_id: "T-1", title: "Add a thing", step_text: "Add the thing.", files, stakes: "never break X", role: "executor", iteration: 1, reviews: 0, streak: 0, integrity_flags: 0 },
  });
  // 2 executor after two PARTIALs
  cases.push({
    point: "executor",
    state: buildLaneState({ ...lane, iteration: 3, reviews: 2, streak: 2, integrity_flags: 1 }, "executor"),
    expect: { point: "executor", task_id: "T-1", title: "Add a thing", step_text: "Add the thing.", files, stakes: "never break X", role: "executor", iteration: 3, reviews: 2, streak: 2, integrity_flags: 1 },
  });
  // 3 attester on a diff that includes a binary file (git numstat prints "-" for it; the tracker passes null)
  cases.push({
    point: "attester",
    role: "attester",
    fixed: { vendor: "codex", model: null, effort: "low", tier: null },
    state: buildLaneState({ ...lane, role: "attester", diffstat: [{ path: "src/a.mjs", added: 3, removed: 1, hunk: "x" }, { path: "img/logo.png", added: null, removed: null }], tests_docs_only: false }, "attester"),
    expect: { point: "attester", task_id: "T-1", title: "Add a thing", step_text: "Add the thing.", files, stakes: "never break X", role: "attester", iteration: 1, reviews: 0, streak: 0, integrity_flags: 0, diffstat: [{ path: "src/a.mjs", added: 3, removed: 1 }, { path: "img/logo.png", added: null, removed: null }], tests_docs_only: false },
  });
  // 4 plan review, cycle 2, a bare codex lane (no effort)
  cases.push({
    point: "plan_review",
    role: "verify",
    fixed: { vendor: "codex", model: "gpt-6.2-astra", effort: null, tier: null },
    state: buildReviewState({ role: "verify", cycle: 2, diffstat: [{ path: "plan.md", added: 5, removed: 0 }], open_findings: { critical: 0, major: 1, minor: 0, note: 0 }, awaiting_attestation: 0, stakes: "never break X", landed_tasks: [{ id: "x", title: "y" }], gate_scope: "full" }, "plan_review"),
    expect: { point: "plan_review", role: "verify", lens: null, cycle: 2, diffstat: [{ path: "plan.md", added: 5, removed: 0 }], open_findings: { critical: 0, major: 1, minor: 0, note: 0 }, awaiting_attestation: 0, stakes: "never break X" },
  });
  // 5 light gate: the tracker's gateScope() is {scope, why, sat_out}
  cases.push({
    point: "gate",
    role: "verify",
    fixed: { vendor: "codex", model: null, effort: "low", tier: null },
    state: buildReviewState({ role: "verify", lens: "plan ACs vs merged diff", cycle: 1, diffstat: [{ path: "src/a.mjs", added: 2, removed: 0 }], landed_tasks: [{ id: "T-1", title: "Add a thing", output: "SENTINEL" }], gate_scope: { scope: "light", why: "small diff", sat_out: ["claude-blind"] }, open_findings: { critical: 0, major: 0, minor: 1, note: 0 }, awaiting_attestation: 0, stakes: "never break X" }, "gate"),
    expect: { point: "gate", role: "verify", lens: "plan ACs vs merged diff", cycle: 1, diffstat: [{ path: "src/a.mjs", added: 2, removed: 0 }], landed_tasks: [{ id: "T-1", title: "Add a thing" }], gate_scope: "light", open_findings: { critical: 0, major: 0, minor: 1, note: 0 }, awaiting_attestation: 0, stakes: "never break X" },
  });
  // 6 full gate, null finding counts, no landed_tasks
  cases.push({
    point: "gate",
    role: "discover",
    fixed: { vendor: "claude", model: null, effort: "xhigh", tier: null },
    state: buildReviewState({ role: "discover", cycle: 1, diffstat: null, gate_scope: { scope: "full", why: "light gate disabled", sat_out: [] }, open_findings: { critical: null, major: null, minor: null, note: null }, awaiting_attestation: null, stakes: null }, "gate"),
    expect: { point: "gate", role: "discover", lens: null, cycle: 1, diffstat: [], landed_tasks: [], gate_scope: "full", open_findings: { critical: 0, major: 0, minor: 0, note: 0 }, awaiting_attestation: 0, stakes: "" },
  });
  // 7 closing gate: the caller marks it fixed
  cases.push({
    point: "gate",
    role: "verify",
    fixed: { vendor: "codex", model: null, effort: "low", tier: null },
    facts: { fixed_reason: "closing gate" },
    state: buildReviewState({ role: "verify", cycle: 2, diffstat: [{ path: "src/a.mjs", added: 2, removed: 0 }], landed_tasks: [{ id: "T-2", title: "Last" }], gate_scope: "full", stakes: "never break X" }, "gate"),
    expect: { point: "gate", role: "verify", lens: null, cycle: 2, diffstat: [{ path: "src/a.mjs", added: 2, removed: 0 }], landed_tasks: [{ id: "T-2", title: "Last" }], gate_scope: "full", open_findings: { critical: 0, major: 0, minor: 0, note: 0 }, awaiting_attestation: 0, stakes: "never break X" },
  });
  for (const [i, c] of cases.entries()) {
    assert.deepEqual(c.state, c.expect, `case ${i + 1}: built state`);
    assert.equal(schema.validate(schema.STATE_SCHEMAS[c.point], c.state, { point: c.point }).ok, true, `case ${i + 1}: validates`);
    const over = { state: c.state };
    if (c.role) over.role = c.role;
    if (c.fixed) over.fixed = c.fixed;
    if (c.facts) over.facts = c.facts;
    const d = run(c.point, over);
    assert.notEqual(d.fallback, "invalid input", `case ${i + 1}: ${d.invalid_field}`);
    assert.ok(d.fixed !== undefined || d.routed.tier !== null, `case ${i + 1}: a routed or an explicitly fixed decision`);
  }
  pinRan(t, "P-5.14");
});

test("P-5.15 every decision that is not fixed carries a rules-only pick, and an invalid input one is the fixed settings", (t) => {
  assert.ok(produced.length > 50, `${produced.length} decisions were produced by the earlier pins`);
  let invalidInput = 0;
  for (const d of produced) {
    if (d.fixed !== undefined) {
      assert.equal(d.rules_only, null);
      continue;
    }
    assert.ok(d.rules_only && typeof d.rules_only.tier === "string", `decision ${d.id} has a rules_only pick`);
    if (d.fallback === "invalid input") {
      invalidInput++;
      assert.equal(d.rules_only.tier, "fixed");
      assert.equal(d.rules_only.label, "invalid input");
    }
  }
  assert.ok(invalidInput > 20);
  pinRan(t, "P-5.15");
});

// ---- P-5.16, P-5.17: the menu ----

test("P-5.16 a null menu, a null entry and a duplicate tier are invalid input with no request", (t) => {
  resetRouting();
  const log = startLog(tmp);
  const dup = defaultMenu();
  dup.claude[1] = { ...dup.claude[1], tier: "quick" };
  const nullEntry = defaultMenu();
  nullEntry.claude[2] = null;
  for (const [label, menu] of [["null menu", null], ["null entry", nullEntry], ["duplicate tier", dup]]) {
    const d = run("executor", { menu });
    assert.equal(d.fallback, "invalid input", label);
    assert.match(d.invalid_field, /^routing_menu/, label);
    assert.deepEqual(d.ran, FIXED, label);
    assert.equal(validateMenu(menu, { effortError }).ok, false, `${label}: refused at creation`);
  }
  assert.equal(log.count(), 0);
  assert.equal(run("executor", { menu: null }).routed.tier, null, "a null menu never yields a pick from the default menu");
  resetRouting();
  pinRan(t, "P-5.16");
});

test("P-5.17 a reachable vendor with an incomplete tier list is refused naming the vendor and the missing tier", (t) => {
  resetRouting();
  const log = startLog(tmp);
  const short = (tiers) => {
    const m = defaultMenu();
    m.claude = m.claude.filter((e) => tiers.includes(e.tier));
    return m;
  };
  for (const [tiers, missing] of [[["quick"], "standard"], [["quick", "standard"], "high"]]) {
    const r = validateMenu(short(tiers), { effortError });
    assert.equal(r.ok, false);
    assert.match(r.error, /claude/);
    assert.ok(r.error.includes(`"${missing}"`), r.error);
    const d = run("executor", { menu: short(tiers) });
    assert.equal(d.fallback, "invalid input");
    assert.match(d.invalid_field, /^routing_menu\.claude/);
  }
  assert.equal(log.count(), 0);
  resetRouting();
  pinRan(t, "P-5.17");
});

test("P-5.18 a plan-review lane with no effort is routed; a lane with no menu is fixed with its reason", (t) => {
  resetRouting();
  const log = startLog(tmp);
  const bare = run("plan_review", { fixed: { vendor: "codex", model: "gpt-6.2-astra", effort: null, tier: null } });
  assert.equal(bare.fallback, undefined);
  assert.notEqual(bare.fallback, "invalid input");
  assert.equal(bare.routed.vendor, "codex");
  assert.equal(bare.routed.tier, "standard");
  assert.equal(log.count(), 1);
  const muse = run("plan_review", { fixed: { vendor: "muse", model: null, effort: null, tier: null }, facts: { fixed_reason: "no menu for muse" } });
  assert.equal(muse.fixed, "no menu for muse");
  assert.equal(muse.fallback, undefined);
  assert.equal(log.count(), 1, "the muse lane made no request");
  resetRouting();
  pinRan(t, "P-5.18");
});

// ---- the rest of the router core (no pin id of their own: the pin runner ignores them) ----

const { effectiveMode, resolveMode, rulesOnlyTier, replayDecision, replayDifferences, attestsReason, stateSha256 } = router;
const mutate = (fn) => {
  const m = defaultMenu();
  fn(m);
  return m;
};
const D7 = { facts: { min_tier: "high" } };
const HIGH = (vendor, model = null) => {
  const e = router.effortOf(defaultMenu(), vendor, model, "high");
  return { vendor, model: e.model, effort: e.effort, tier: "high" };
};

test("core validateMenu accepts the shipped menu and refuses by entry", () => {
  const ok = validateMenu(defaultMenu(), { effortError });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.menu, defaultMenu());
  const refused = (menu, quoted, opts = {}) => {
    const r = validateMenu(menu, { effortError, ...opts });
    assert.equal(r.ok, false, quoted);
    assert.ok(r.error.includes(quoted), `${r.error} does not contain ${quoted}`);
  };
  assert.equal(validateMenu(mutate((m) => (m.codex[2].effort = "max")), { effortError }).ok, true, "codex accepts max effort");
  refused(mutate((m) => (m.codex[2].effort = "ultra")), '"ultra"');
  refused(mutate((m) => (m.claude = {})), "{}");
  refused(mutate((m) => (m.claude = [])), "claude");
  refused(mutate((m) => (m.claude[0].model = "claude-haiku-5-5")), "is not allowed here");
  refused(mutate((m) => (m.executor_vendor = { quick: "run", standard: "run", high: "run" })), "is not allowed here");
  refused(mutate((m) => (m.models.default = m.claude)), "default");
  refused(mutate((m) => (m.models["bad model"] = m.claude)), "bad model");
  refused(mutate((m) => (m.models["gemini-4-carbon"][2].effort = "xhigh")), '"xhigh"');
  refused(defaultMenu(), '"top"', { ceiling: "top" });
  refused(mutate((m) => delete m.codex), "codex", { vendors: ["codex"] });
  refused(mutate((m) => m.claude.pop()), '"high"');
  assert.equal(validateMenu(defaultMenu(), { effortError, ceiling: "standard" }).ok, true);
  assert.equal(validateMenu(mutate((m) => delete m.codex), { effortError }).ok, true, "an unreachable vendor needs no tier list");
  assert.equal(validateMenu("nope", { effortError }).ok, false);
  assert.equal(validateMenu(null, { effortError }).ok, false);
});

test("core effectiveMode and resolveMode follow PD-12 and the creation rule", () => {
  resetRouting();
  assert.deepEqual(effectiveMode("live"), { mode: "live", mode_reason: null });
  assert.deepEqual(effectiveMode({ mode: "off", mode_reason: "light path" }), { mode: "off", mode_reason: "light path" });
  process.env.SPEC_ROUTING = "off";
  assert.deepEqual(effectiveMode("live"), { mode: "off", mode_reason: "kill switch" });
  delete process.env.SPEC_ROUTING;
  assert.equal(effectiveMode("bogus").mode, "off");
  assert.deepEqual(resolveMode({ requested: "live", light: true }), { mode: "off", mode_reason: "light path" });
  assert.equal(resolveMode({ requested: "live" }).mode, "live");
  assert.equal(resolveMode({}).mode, "shadow", "the fake is available");
  assert.throws(() => resolveMode({ requested: "loud" }), /off\|shadow\|live/);
  resetRouting();
});

test("core rulesOnlyTier reads only facts and the guards that need no answer", () => {
  const args = (point, ceiling = "high", role = point) => ({ point, role, ceiling });
  assert.equal(rulesOnlyTier(facts({ protected: true, tests_docs_only: true }), args("executor")), "standard");
  assert.equal(rulesOnlyTier(facts({ protected: true, tests_docs_only: true }), args("attester")), "high");
  assert.equal(rulesOnlyTier(facts({ protected: true, tests_docs_only: true }), args("executor", "quick")), "standard", "a floor wins over the ceiling");
  assert.equal(rulesOnlyTier(facts({ tests_docs_only: true }), args("executor")), "quick");
  assert.equal(rulesOnlyTier(facts({ changed_lines: 40 }), args("executor")), "standard");
  assert.equal(rulesOnlyTier(facts({ changed_lines: 40 }), args("executor", "quick")), "quick");
  assert.equal(rulesOnlyTier(facts({ tests_docs_only: true, iteration: null }), args("plan_review", "quick", "verify")), "standard");
  assert.equal(rulesOnlyTier(facts({ changed_lines: 50 }), args("executor")), "standard");
  assert.equal(rulesOnlyTier(facts({ changed_lines: 51 }), args("executor")), "fixed");
  assert.equal(rulesOnlyTier(facts(), args("executor")), "fixed");
  assert.equal(rulesOnlyTier(facts({ protected: true, iteration: 3 }), args("executor")), "fixed", "a guard never changes fixed");
  assert.equal(rulesOnlyTier(facts({ tests_docs_only: true, min_tier: "high" }), args("attester")), "high");
  assert.equal(rulesOnlyTier(facts({ tests_docs_only: true, streak: 2 }), args("executor")), "high");
});

test("core a live attester or plan-review fallback runs the minimum tier (D7), whatever the reason", () => {
  resetRouting();
  const reasons = [
    ["timeout", { delay_ms: 10000 }, {}],
    ["error", { throw: true }, {}],
    ["low confidence", { confidence_capability: 0.2 }, {}],
    ["invalid answer", { raw_answers: validAnswers({ touches_stakes: undefined }) }, {}],
    ["invalid input", null, null],
  ];
  for (const [reason, fake] of reasons) {
    for (const point of ["attester", "plan_review"]) {
      setFake(fake);
      const bad = point === "attester" ? { state: { reviews: -1 } } : { state: { cycle: 0 } };
      const d = decide(validRequest(point, { ...D7, ...(reason === "invalid input" ? bad : {}), facts: D7.facts, ceiling: "quick" }));
      assert.equal(d.fallback, reason, `${point} ${reason}`);
      assert.deepEqual(d.ran, HIGH("codex", d.fixed_choice.model), `${point} ${reason}: ran the minimum tier, above the ceiling`);
      assert.equal(d.trace.guards.at(-1).guard, "monotonic", `${point} ${reason}`);
      assert.deepEqual(d.routed, { vendor: "codex", model: d.fixed_choice.model, effort: d.fixed_choice.effort, tier: null }, "routed stays the fixed settings");
      const r = replayDecision(d, ROUTING_POLICY, { menu: defaultMenu(), ceiling: "quick" });
      assert.deepEqual(router.replayDifferences(d, r), [], `${point} ${reason}: replay agrees`);
    }
  }
  // the exception is for live attester and plan-review lanes with a valid menu and vendor only
  setFake({ throw: true });
  assert.deepEqual(decide(validRequest("attester", { ...D7, mode: "shadow" })).ran.tier, null, "shadow keeps the fixed settings");
  assert.equal(decide(validRequest("executor", { facts: { min_tier: "high" } })).ran.tier, null);
  assert.equal(decide(validRequest("gate", { facts: { min_tier: "high" } })).ran.tier, null);
  assert.equal(decide(validRequest("attester", { ...D7, menu: null })).ran.tier, null, "an invalid menu: the fixed settings");
  assert.equal(decide(validRequest("attester", { facts: { min_tier: "top" } })).ran.tier, null, "an invalid min_tier is no minimum");
  resetRouting();
});

test("core a decision replays offline: it agrees, a tamper differs, a no-answer decision is its fixed choice", () => {
  resetRouting();
  const log = startLog(tmp);
  const opts = { menu: defaultMenu(), ceiling: null };
  setFake({ complexity: 4, capability: 4 });
  const d = decide(validRequest("executor"));
  assert.equal(log.count(), 1);
  assert.equal(d.routed.tier, "high");
  assert.deepEqual(Object.keys(d.facts).sort(), Object.keys(FACTS).sort());
  assert.match(d.state_sha256, /^[0-9a-f]{64}$/);
  assert.equal(d.state_sha256, stateSha256(d.state));
  setFake(null);
  const same = replayDecision(d, ROUTING_POLICY, opts);
  assert.deepEqual(same.routed, d.routed);
  assert.deepEqual(same.ran, d.ran);
  assert.deepEqual(same.trace, d.trace);
  assert.deepEqual(replayDifferences(d, same), []);
  assert.equal(log.count(), 1, "a replay makes no request");
  assert.equal(replayDecision(d, { ...ROUTING_POLICY, cut_high: 1.5 }, opts).routed.tier, "standard", "a counterfactual policy moves the cut");
  assert.deepEqual(replayDifferences({ ...d, routed: { ...d.routed, tier: "quick" } }, same), ["routed"]);
  // a decision that fell back for a reason replay cannot recompute is its fixed choice
  setFake({ throw: true });
  const failed = decide(validRequest("executor"));
  setFake(null);
  assert.deepEqual(replayDecision(failed, ROUTING_POLICY, opts).routed, failed.fixed_choice);
  assert.deepEqual(replayDifferences({ ...failed, ran: { ...failed.ran, tier: "high" } }, replayDecision(failed, ROUTING_POLICY, opts)), ["ran"]);
  // a fixed decision is its fixed choice, never a D7 minimum tier
  const fixed = decide(validRequest("attester", { facts: { fixed_reason: "attests F-001", min_tier: "high" } }));
  assert.equal(fixed.fixed, "attests F-001");
  assert.deepEqual(replayDecision(fixed, ROUTING_POLICY, opts).ran, fixed.fixed_choice);
  assert.deepEqual(replayDifferences({ ...fixed, ran: HIGH("codex", fixed.fixed_choice.model) }, replayDecision(fixed, ROUTING_POLICY, opts)), ["ran"]);
  // an invalid answer is re-validated from answers_received
  setFake({ raw_answers: validAnswers({ complexity: { legend: undefined } }) });
  const bad = decide(validRequest("executor"));
  assert.equal(bad.fallback, "invalid answer");
  assert.deepEqual(replayDifferences(bad, replayDecision(bad, ROUTING_POLICY, opts)), []);
  const swapped = { ...bad, answers_received: validAnswers() };
  assert.equal(replayDecision(swapped, ROUTING_POLICY, opts).fallback, null, "a valid answer is no longer an invalid one");
  assert.deepEqual(replayDifferences(swapped, replayDecision(swapped, ROUTING_POLICY, opts)).includes("fallback"), true);
  resetRouting();
});

test("core attestsReason sorts ids, numbers inside an id compared as numbers", () => {
  assert.equal(attestsReason(["F-010", "F-002", "F-009"]), "attests F-002, F-009, F-010");
  assert.equal(attestsReason(["F-2"]), "attests F-2");
  assert.equal(attestsReason(["F-10", "F-9"]), "attests F-9, F-10");
});

test("core decide never throws, and the rules-only pick ignores what Jev answered", () => {
  resetRouting();
  for (const bad of [undefined, null, 5, "x", [], {}, { mode: "live" }, { mode: "live", point: "gate", state: 5 }, { mode: "shadow", facts: { fixed_reason: "closing gate" } }]) {
    assert.doesNotThrow(() => decide(bad));
  }
  const picks = [0, 0.4].map((stakes) => {
    setFake({ stakes });
    return decide(validRequest("attester", { facts: { changed_lines: 30, tests_docs_only: false } })).rules_only;
  });
  assert.deepEqual(picks[0], picks[1], "touches_stakes never reaches the rules-only arm");
  assert.equal(picks[0].tier, "standard");
  const q = questions();
  assert.deepEqual(Object.keys(q), ["complexity", "capability_deserved", "needs_deep_reasoning", "touches_stakes"]);
  for (const k of ["complexity", "capability_deserved"]) assert.equal(q[k].criteria.length, 5);
  for (const v of Object.values(q)) assert.ok(v.instructions.length > 40);
  assert.equal(router.ROUTING_QSET, "routing-v1");
  resetRouting();
});

test("core the shell drivers default SPEC_ROUTING to off", () => {
  const drivers = ["node-tests.sh", "run-all.sh", "test-v13.sh", "test-v19.sh", "test-dispatch.sh", "test-gate-model.sh", "test-v15.sh", "test-close-run.sh", "test-v16.sh", "test-pr-stage.sh", "state-dir.sh", "test-rex.sh", "test-ready-time.sh", "test-workflow-preflight.sh"];
  for (const f of drivers) {
    const text = fs.readFileSync(path.join(HERE, f), "utf8");
    assert.ok(text.includes("export SPEC_ROUTING=${SPEC_ROUTING:-off}"), f);
  }
});
