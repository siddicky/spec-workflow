import assert from "node:assert/strict";
import test from "node:test";
import { assumptionStatuses, carries, obligationStatuses } from "../server/obligations.mjs";

const C = "node --test t.mjs";
const PASS = { cmd: C, exit: 0, acceptance_valid: true };

function machineDef(overrides = {}) {
  return {
    id: "AC-1.E1",
    acceptance_criterion: "AC-1",
    predicate: "no duplicates",
    dependencies: [],
    checker: [C],
    assumptions: [],
    verify: "machine",
    pins: ["P-1.1"],
    ...overrides,
  };
}

function reviewDef(overrides = {}) {
  return machineDef({ checker: [], verify: "review", ...overrides });
}

function twoMerges(second = { changed_paths: ["src/other.mjs"] }) {
  return [
    { wave: 1, head_sha: "h1", rows: [PASS] },
    { wave: 2, head_sha: "h2", rows: [], ...second },
  ];
}

function statusOf(def, inputs) {
  const [ob] = obligationStatuses({ obligations: [def], currentHead: "h2", ...inputs });
  return ob;
}

test("P-5.1 passing evidence carries past a merge that did not touch the dependency set", () => {
  const carried = statusOf(machineDef({ dependency_set: ["src/a.mjs"] }), { merges: twoMerges() });
  assert.equal(carried.status, "satisfied");
  assert.equal(carried.evidence_class, "machine");
  assert.equal(carried.revision, "h1");
  assert.equal(carried.carried, true);

  const underDir = statusOf(machineDef({ dependency_set: ["src/"] }), { merges: twoMerges() });
  assert.equal(underDir.status, "stale");
  assert.deepEqual(underDir.invalidated_by, [{ wave: 2, paths: ["src/other.mjs"] }]);
  assert.equal(Object.hasOwn(underDir, "carried"), false);
});

test("P-5.2 a merge touching the dependency set invalidates evidence and a rerun refreshes it", () => {
  const def = machineDef({ dependency_set: ["src/a.mjs"] });
  const merges = twoMerges({ changed_paths: ["src/a.mjs", "docs/x.md"] });

  const stale = statusOf(def, { merges });
  assert.equal(stale.status, "stale");
  assert.equal(stale.revision, "h1");
  assert.deepEqual(stale.invalidated_by, [{ wave: 2, paths: ["src/a.mjs"] }]);
  assert.match(stale.reason, /src\/a\.mjs/);
  assert.match(stale.reason, /wave 2/);

  const third = statusOf(def, {
    merges: [...merges, { wave: 3, head_sha: "h3", rows: [], changed_paths: ["src/a.mjs"] }],
    currentHead: "h3",
  });
  assert.equal(third.status, "stale");
  assert.deepEqual(third.invalidated_by, [
    { wave: 2, paths: ["src/a.mjs"] },
    { wave: 3, paths: ["src/a.mjs"] },
  ]);

  const rerun = statusOf(def, {
    merges: [...merges, { wave: 3, head_sha: "h3", rows: [PASS], changed_paths: ["src/a.mjs"] }],
    currentHead: "h3",
  });
  assert.equal(rerun.status, "satisfied");
  assert.equal(rerun.revision, "h3");
  assert.equal(Object.hasOwn(rerun, "carried"), false);
});

test("P-5.3 without usable dependency facts S1's head rule applies with a separate head_rule", () => {
  const def = machineDef({ dependency_set: ["src/a.mjs"] });

  const unrecorded = statusOf(def, { merges: twoMerges({}) });
  assert.equal(unrecorded.status, "stale");
  assert.equal(unrecorded.revision, "h1");
  assert.equal(unrecorded.reason, "last verified at h1, current head is h2");
  assert.match(unrecorded.head_rule, /recorded no changed paths/);

  const emptySet = statusOf(machineDef({ dependency_set: [] }), { merges: twoMerges() });
  assert.equal(emptySet.status, "stale");
  assert.equal(emptySet.reason, "last verified at h1, current head is h2");
  assert.match(emptySet.head_rule, /no dependency set/);

  const movedHead = statusOf(def, { merges: twoMerges(), currentHead: "h9" });
  assert.equal(movedHead.status, "stale");
  assert.equal(movedHead.reason, "last verified at h1, current head is h9");
  assert.match(movedHead.head_rule, /current head is not the last merge head/);

  const fromDependencies = machineDef({ dependencies: ["src/a.mjs"] });
  const viaDeps = statusOf(fromDependencies, { merges: twoMerges({ changed_paths: ["src/a.mjs"] }) });
  assert.equal(viaDeps.status, "stale");
  assert.deepEqual(viaDeps.invalidated_by, [{ wave: 2, paths: ["src/a.mjs"] }]);
  const carriedViaDeps = statusOf(fromDependencies, { merges: twoMerges({ changed_paths: ["docs/x.md"] }) });
  assert.equal(carriedViaDeps.status, "satisfied");
  assert.equal(carriedViaDeps.carried, true);
});

test("P-5.5 a violated assumption blocks machine and review obligations that assume it", () => {
  const merges = [{ wave: 1, head_sha: "h2", rows: [PASS] }];
  const def = machineDef({ assumptions: ["A-1"] });

  const blocked = statusOf(def, { merges, assumptionStatus: { "A-1": "violated" } });
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.evidence_class, null);
  assert.equal(blocked.reason, "assumption A-1 violated");

  for (const other of ["unverified", "undefined"]) {
    const ob = statusOf(def, { merges, assumptionStatus: { "A-1": other } });
    assert.equal(ob.status, "satisfied", other);
  }

  const review = statusOf(reviewDef({ assumptions: ["A-1"] }), {
    merges,
    reviewAccepted: new Set(["AC-1"]),
    reviewHeads: { "AC-1": "h2" },
    assumptionStatus: { "A-1": "violated" },
  });
  assert.equal(review.status, "blocked");
  assert.equal(review.reason, "assumption A-1 violated");

  const several = statusOf(machineDef({ assumptions: ["A-10", "A-2", "A-3"] }), {
    merges,
    assumptionStatus: { "A-2": "violated", "A-3": "validated", "A-10": "violated" },
  });
  assert.equal(several.reason, "assumption A-2 violated, assumption A-10 violated");
});

test("P-5.9 a receipt counts only at the head it was taken at and never carries", () => {
  const def = machineDef({ checker: [C, "receipt:AC-1"], dependency_set: ["src/a.mjs"] });
  const merges = [
    { wave: 1, head_sha: "h1", rows: [] },
    { wave: 2, head_sha: "h2", rows: [PASS], changed_paths: ["docs/x.md"] },
  ];

  const older = statusOf(def, { merges, receipts: { "AC-1": { outcome: "verified", evidence_id: "ev-1", revision: "h1" } } });
  assert.equal(older.status, "stale");
  assert.equal(older.revision, "h1");
  assert.equal(older.carried, undefined);

  const atHead = statusOf(def, { merges, receipts: { "AC-1": { outcome: "verified", evidence_id: "ev-2", revision: "h2" } } });
  assert.equal(atHead.status, "satisfied");
  assert.equal(atHead.evidence_class, "machine");
  assert.equal(atHead.revision, "h2");
});

test("P-5.6 assumption statuses come only from rows of the entry's current check command", () => {
  const registry = { "A-1": { claim: "db has snapshot isolation", check: "c1" }, "A-2": { claim: "api keeps order" } };
  const referenced = ["A-1", "A-2", "A-3"];
  const obligations = [
    machineDef({ id: "AC-1.E1", assumptions: ["A-1"] }),
    machineDef({ id: "AC-2.E1", assumptions: ["A-1", "A-3"] }),
  ];
  const withRow = (row) => [{ wave: 1, head_sha: "h1", rows: [], assumption_checks: [{ assumption: "A-1", cmd: "c1", ...row }] }];
  const run = (row, currentHead, reg = registry) =>
    assumptionStatuses({ registry: reg, referenced, merges: withRow(row), currentHead, obligations });

  const all = run({ exit: 0 }, "h1");
  assert.deepEqual(
    all.map((a) => a.id),
    ["A-1", "A-2", "A-3"],
  );
  assert.deepEqual(all[0], {
    id: "A-1",
    claim: "db has snapshot isolation",
    check: "c1",
    status: "validated",
    reason: null,
    evidence: [{ wave: 1, head_sha: "h1", cmd: "c1", exit: 0 }],
    affects: ["AC-1.E1", "AC-2.E1"],
  });
  assert.equal(all[1].status, "unverified");
  assert.equal(all[1].reason, "no check");
  assert.deepEqual(all[1].affects, []);
  assert.equal(all[2].status, "undefined");
  assert.equal(all[2].claim, null);
  assert.deepEqual(all[2].affects, ["AC-2.E1"]);

  assert.equal(run({ exit: 1 }, "h1")[0].status, "violated");

  const infra = run({ exit: 124, execution_status: "infrastructure_failure", acceptance_valid: false }, "h1")[0];
  assert.equal(infra.status, "unverified");
  assert.match(infra.reason, /^infrastructure error/);

  const older = run({ exit: 0 }, "h2")[0];
  assert.equal(older.status, "unverified");
  assert.equal(older.reason, "last validated at h1");

  const changedCheck = run({ exit: 0 }, "h1", { ...registry, "A-1": { claim: "db has snapshot isolation", check: "c2" } })[0];
  assert.equal(changedCheck.status, "unverified");
  assert.equal(changedCheck.reason, "no tracker-run result yet");
  assert.deepEqual(changedCheck.evidence, []);
});

test("P-6.1 a review judgment takes the landing merge's head and follows the dependency rule", () => {
  const accepted = { reviewAccepted: new Set(["AC-1"]) };
  const def = reviewDef({ dependency_set: ["src/a.mjs"] });

  const stale = statusOf(def, { ...accepted, reviewHeads: { "AC-1": "h1" }, merges: twoMerges({ changed_paths: ["src/a.mjs"] }) });
  assert.equal(stale.status, "stale");
  assert.equal(stale.evidence_class, "reviewer_judgment");
  assert.equal(stale.revision, "h1");
  assert.deepEqual(stale.invalidated_by, [{ wave: 2, paths: ["src/a.mjs"] }]);
  assert.match(stale.reason, /route a new task for AC-1/);

  const carried = statusOf(def, { ...accepted, reviewHeads: { "AC-1": "h1" }, merges: twoMerges({ changed_paths: ["docs/x.md"] }) });
  assert.equal(carried.status, "satisfied");
  assert.equal(carried.evidence_class, "reviewer_judgment");
  assert.equal(carried.revision, "h1");
  assert.equal(carried.carried, true);

  const unlanded = statusOf(def, { ...accepted, reviewHeads: { "AC-1": null }, merges: twoMerges() });
  assert.equal(unlanded.status, "pending");
  assert.equal(unlanded.reason, "awaiting the merge that lands the attested lane");

  const unrecorded = statusOf(def, { ...accepted, reviewHeads: { "AC-1": "h1" }, merges: twoMerges({}) });
  assert.equal(unrecorded.status, "stale");
  assert.equal(unrecorded.evidence_class, "reviewer_judgment");
  assert.equal(unrecorded.revision, "h1");
  assert.equal(unrecorded.reason, "judged at h1, current head is h2");
  assert.match(unrecorded.head_rule, /recorded no changed paths/);

  const noDeps = statusOf(reviewDef({ dependency_set: [] }), {
    ...accepted,
    reviewHeads: { "AC-1": "h1" },
    merges: twoMerges({ changed_paths: ["docs/x.md"] }),
  });
  assert.equal(noDeps.status, "stale");
  assert.match(noDeps.head_rule, /no dependency set/);

  const atHead = statusOf(def, { ...accepted, reviewHeads: { "AC-1": "h2" }, merges: twoMerges({ changed_paths: ["src/a.mjs"] }) });
  assert.equal(atHead.status, "satisfied");
  assert.equal(atHead.revision, "h2");
  assert.equal(Object.hasOwn(atHead, "carried"), false);

  const s1 = statusOf(def, { ...accepted, merges: twoMerges({ changed_paths: ["src/a.mjs"] }) });
  assert.equal(s1.status, "satisfied");
  assert.equal(s1.evidence_class, "reviewer_judgment");
  assert.equal(s1.revision, "h2");

  const notAccepted = statusOf(def, { reviewHeads: { "AC-1": "h1" }, merges: twoMerges() });
  assert.equal(notAccepted.status, "pending");
  assert.equal(notAccepted.reason, "awaiting an accepted attestation");
});

test("carries reports touching merges in merge order before any fallback", () => {
  const merges = [
    { wave: 1, head_sha: "h1" },
    { wave: 2, head_sha: "h2" },
    { wave: 3, head_sha: "h3", changed_paths: ["src/b.mjs", "src/a.mjs", "src/a.mjs"] },
  ];
  assert.deepEqual(carries("h1", ["src/"], merges, "h9"), {
    ok: false,
    invalidated_by: [{ wave: 3, paths: ["src/a.mjs", "src/b.mjs"] }],
  });
  assert.deepEqual(carries("h1", ["src/a.mjs"], merges, "h3"), {
    ok: false,
    invalidated_by: [{ wave: 3, paths: ["src/a.mjs"] }],
  });
  assert.deepEqual(carries("h1", ["lib/"], merges, "h3"), {
    ok: false,
    fallback: "merge at wave 2 recorded no changed paths",
  });
  assert.deepEqual(carries("hx", ["src/a.mjs"], merges, "h3"), {
    ok: false,
    fallback: "revision hx is not a recorded merge head",
  });
  assert.deepEqual(carries("h2", ["src"], merges, "h3"), { ok: true });
});

test("stale results without any new input keep S1's shape and gain head_rule with any one of them", () => {
  const legacyDef = machineDef({ dependencies: ["src/a.mjs"] });
  const legacyMerges = twoMerges({});
  const legacy = statusOf(legacyDef, { merges: legacyMerges });
  assert.deepEqual(legacy, {
    ...legacyDef,
    status: "stale",
    evidence_class: "machine",
    revision: "h1",
    evidence: [{ wave: 1, head_sha: "h1", cmd: C, exit: 0 }],
    reason: "last verified at h1, current head is h2",
  });

  const withNewInput = [
    ["dependency_set", { def: machineDef({ dependency_set: ["src/a.mjs"] }) }],
    ["changed_paths", { merges: [{ ...legacyMerges[0], changed_paths: [] }, legacyMerges[1]] }],
    ["reviewHeads", { reviewHeads: {} }],
    ["assumptionStatus", { assumptionStatus: {} }],
  ];
  for (const [name, { def = legacyDef, merges = legacyMerges, ...inputs }] of withNewInput) {
    const ob = statusOf(def, { merges, ...inputs });
    assert.equal(ob.status, "stale", name);
    assert.equal(ob.reason, "last verified at h1, current head is h2", name);
    assert.match(ob.head_rule, /recorded no changed paths/, name);
  }
});

test("an integrity hold comes first and the violated assumption still shows in the reason", () => {
  const merges = [{ wave: 1, head_sha: "h2", rows: [PASS] }];
  const inputs = { merges, holds: { "AC-1.E1": "integrity flag on t.mjs" }, assumptionStatus: { "A-1": "violated" } };
  for (const def of [machineDef({ assumptions: ["A-1"] }), reviewDef({ assumptions: ["A-1"] })]) {
    const ob = statusOf(def, inputs);
    assert.equal(ob.status, "blocked");
    assert.equal(ob.reason, "pending_review: integrity flag on t.mjs; assumption A-1 violated");
  }
});
