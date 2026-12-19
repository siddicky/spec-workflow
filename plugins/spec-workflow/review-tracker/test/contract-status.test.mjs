import assert from "node:assert/strict";
import test from "node:test";
import { obligationStatuses } from "../server/obligations.mjs";

const CMD = "node --test t.mjs";

function makeObligation(overrides = {}) {
  return {
    id: "AC-1.E1",
    acceptance_criterion: "AC-1",
    predicate: "no duplicates",
    dependencies: ["src/a.mjs"],
    checker: [CMD],
    assumptions: [],
    verify: "machine",
    pins: ["P-1.1"],
    ...overrides,
  };
}

test("P-5.1 passing merge row at currentHead satisfies a machine obligation", () => {
  const [ob] = obligationStatuses({
    obligations: [makeObligation()],
    merges: [
      {
        wave: 1,
        head_sha: "aaa111",
        rows: [{ cmd: CMD, exit: 0, acceptance_valid: true }],
      },
    ],
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });

  assert.equal(ob.status, "satisfied");
  assert.equal(ob.evidence_class, "machine");
  assert.equal(ob.revision, "aaa111");
  assert.deepEqual(ob.evidence, [{ wave: 1, head_sha: "aaa111", cmd: CMD, exit: 0 }]);
  assert.equal(ob.reason, null);
});

test("P-5.2 failing row yields violated even when another checker entry has no receipt", () => {
  const merges = [
    {
      wave: 1,
      head_sha: "aaa111",
      rows: [{ cmd: CMD, exit: 1, acceptance_valid: true }],
    },
  ];

  const [single] = obligationStatuses({
    obligations: [makeObligation()],
    merges,
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });
  assert.equal(single.status, "violated");

  const [withMissingReceipt] = obligationStatuses({
    obligations: [makeObligation({ checker: [CMD, "receipt:AC-1"] })],
    merges,
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });
  assert.equal(withMissingReceipt.status, "violated");
});

test("P-5.3 infrastructure failures yield inconclusive and failing blocked receipts yield violated", () => {
  const infraMerges = [
    {
      wave: 1,
      head_sha: "aaa111",
      rows: [{ cmd: CMD, exit: 124, execution_status: "infrastructure_failure", acceptance_valid: false }],
    },
  ];

  const [infraSingle] = obligationStatuses({
    obligations: [makeObligation()],
    merges: infraMerges,
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });
  assert.equal(infraSingle.status, "inconclusive");

  const [infraWithMissing] = obligationStatuses({
    obligations: [makeObligation({ checker: [CMD, "receipt:AC-1"] })],
    merges: infraMerges,
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });
  assert.equal(infraWithMissing.status, "inconclusive");

  const receiptOb = makeObligation({ checker: ["receipt:AC-1"] });

  const [recognizedFailure] = obligationStatuses({
    obligations: [receiptOb],
    merges: [],
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {
      "AC-1": {
        evidence_id: "E-1",
        outcome: "blocked",
        observation_class: "recognized-failure",
        reason: "check failed (exit 2)",
        revision: "aaa111",
      },
    },
  });
  assert.equal(recognizedFailure.status, "violated");

  const [absentAssertion] = obligationStatuses({
    obligations: [receiptOb],
    merges: [],
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {
      "AC-1": {
        evidence_id: "E-2",
        outcome: "blocked",
        reason: "expected assertion output absent",
        revision: "aaa111",
      },
    },
  });
  assert.equal(absentAssertion.status, "violated");

  const [executionError] = obligationStatuses({
    obligations: [receiptOb],
    merges: [],
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {
      "AC-1": {
        evidence_id: "E-3",
        outcome: "blocked",
        observation_class: "execution-error",
        reason: "check failed (exit 127)",
        revision: "aaa111",
      },
    },
  });
  assert.equal(executionError.status, "inconclusive");
});

test("P-5.4 empty checker on a machine obligation is blocked even when reviewAccepted", () => {
  const [ob] = obligationStatuses({
    obligations: [makeObligation({ checker: [] })],
    merges: [],
    currentHead: "aaa111",
    reviewAccepted: new Set(["AC-1"]),
    holds: {},
    receipts: {},
  });

  assert.equal(ob.status, "blocked");
  assert.equal(ob.evidence_class, null);
  assert.match(ob.reason, /no tracker-run check/);
});

test("P-5.5 verify:review requires reviewAccepted and passing checks never satisfy it", () => {
  const obligations = [
    makeObligation({ id: "AC-1.E1", verify: "machine", checker: [CMD] }),
    makeObligation({ id: "AC-1.E2", verify: "review", checker: [CMD] }),
  ];
  const merges = [
    {
      wave: 1,
      head_sha: "aaa111",
      rows: [{ cmd: CMD, exit: 0, acceptance_valid: true }],
    },
  ];

  const [machineBefore, reviewBefore] = obligationStatuses({
    obligations,
    merges,
    currentHead: "aaa111",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });
  assert.equal(machineBefore.status, "satisfied");
  assert.equal(machineBefore.evidence_class, "machine");
  assert.equal(reviewBefore.status, "pending");
  assert.equal(reviewBefore.evidence_class, null);
  assert.equal(reviewBefore.reason, "awaiting an accepted attestation");
  assert.deepEqual(reviewBefore.evidence, [{ wave: 1, head_sha: "aaa111", cmd: CMD, exit: 0 }]);

  const [machineAfter, reviewAfter] = obligationStatuses({
    obligations,
    merges,
    currentHead: "aaa111",
    reviewAccepted: new Set(["AC-1"]),
    holds: {},
    receipts: {},
  });
  assert.equal(machineAfter.status, "satisfied");
  assert.equal(machineAfter.evidence_class, "machine");
  assert.equal(reviewAfter.status, "satisfied");
  assert.equal(reviewAfter.evidence_class, "reviewer_judgment");
  assert.deepEqual(reviewAfter.evidence, [{ wave: 1, head_sha: "aaa111", cmd: CMD, exit: 0 }]);
});

test("P-5.6 machine obligation with no merge row is pending regardless of reviewAccepted", () => {
  for (const reviewAccepted of [new Set(), new Set(["AC-1"])]) {
    const [ob] = obligationStatuses({
      obligations: [makeObligation()],
      merges: [],
      currentHead: "aaa111",
      reviewAccepted,
      holds: {},
      receipts: {},
    });
    assert.equal(ob.status, "pending");
    assert.equal(ob.evidence_class, null);
    assert.match(ob.reason, /^no tracker-run result yet/);
  }
});

test("P-5.7 hold blocks obligation with pending_review even when its row passes at currentHead", () => {
  const [ob] = obligationStatuses({
    obligations: [makeObligation()],
    merges: [
      {
        wave: 1,
        head_sha: "aaa111",
        rows: [{ cmd: CMD, exit: 0, acceptance_valid: true }],
      },
    ],
    currentHead: "aaa111",
    reviewAccepted: new Set(["AC-1"]),
    holds: { "AC-1.E1": "J-1 test/a.test.mjs: likely_weakened" },
    receipts: {},
  });

  assert.equal(ob.status, "blocked");
  assert.equal(ob.evidence_class, null);
  assert.ok(ob.reason.startsWith("pending_review:"));
  assert.match(ob.reason, /J-1 test\/a\.test\.mjs: likely_weakened/);
});

test("P-5.8 receipt checker handles verified, missing claim, stale revision, and contradicted", () => {
  const obligation = makeObligation({ checker: ["receipt:AC-1"] });

  const [verified] = obligationStatuses({
    obligations: [obligation],
    merges: [],
    currentHead: "bbb222",
    reviewAccepted: new Set(),
    holds: {},
    receipts: { "AC-1": { evidence_id: "E-1", outcome: "verified", revision: "bbb222" } },
  });
  assert.equal(verified.status, "satisfied");
  assert.equal(verified.evidence_class, "machine");
  assert.equal(verified.revision, "bbb222");
  assert.deepEqual(verified.evidence, [{ evidence_id: "E-1", revision: "bbb222" }]);

  const [wrongClaim] = obligationStatuses({
    obligations: [obligation],
    merges: [],
    currentHead: "bbb222",
    reviewAccepted: new Set(),
    holds: {},
    receipts: { "AC-2": { evidence_id: "E-2", outcome: "verified", revision: "bbb222" } },
  });
  assert.equal(wrongClaim.status, "pending");
  assert.match(wrongClaim.reason, /^no tracker-run result yet/);

  const [stale] = obligationStatuses({
    obligations: [obligation],
    merges: [],
    currentHead: "bbb222",
    reviewAccepted: new Set(),
    holds: {},
    receipts: { "AC-1": { evidence_id: "E-1", outcome: "verified", revision: "aaa111" } },
  });
  assert.equal(stale.status, "stale");
  assert.equal(stale.revision, "aaa111");

  const [contradicted] = obligationStatuses({
    obligations: [obligation],
    merges: [],
    currentHead: "bbb222",
    reviewAccepted: new Set(),
    holds: {},
    receipts: { "AC-1": { evidence_id: "E-3", outcome: "contradicted", revision: "bbb222" } },
  });
  assert.equal(contradicted.status, "violated");
});

test("P-6.1 passing row only at an older head is stale with that older revision", () => {
  const [ob] = obligationStatuses({
    obligations: [makeObligation()],
    merges: [
      {
        wave: 1,
        head_sha: "aaa",
        rows: [{ cmd: CMD, exit: 0, acceptance_valid: true }],
      },
    ],
    currentHead: "bbb",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });

  assert.equal(ob.status, "stale");
  assert.equal(ob.revision, "aaa");
});

test("P-6.2 later merge without the checker stays stale; later merge passing it becomes satisfied", () => {
  const merge1 = {
    wave: 1,
    head_sha: "aaa",
    rows: [{ cmd: CMD, exit: 0, acceptance_valid: true }],
  };
  const merge2Without = {
    wave: 2,
    head_sha: "bbb",
    rows: [{ cmd: "node --test other.mjs", exit: 0, acceptance_valid: true }],
  };
  const merge2With = {
    wave: 2,
    head_sha: "bbb",
    rows: [{ cmd: CMD, exit: 0, acceptance_valid: true }],
  };

  const [stillStale] = obligationStatuses({
    obligations: [makeObligation()],
    merges: [merge1, merge2Without],
    currentHead: "bbb",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });
  assert.equal(stillStale.status, "stale");
  assert.equal(stillStale.revision, "aaa");

  const [refreshed] = obligationStatuses({
    obligations: [makeObligation()],
    merges: [merge1, merge2With],
    currentHead: "bbb",
    reviewAccepted: new Set(),
    holds: {},
    receipts: {},
  });
  assert.equal(refreshed.status, "satisfied");
  assert.equal(refreshed.evidence_class, "machine");
  assert.equal(refreshed.revision, "bbb");
  assert.deepEqual(refreshed.evidence, [{ wave: 2, head_sha: "bbb", cmd: CMD, exit: 0 }]);
});

test("handles multi-entry oldest-head staleness, checkOk rules, failure precedence, and purity", () => {
  const obDef = Object.freeze(makeObligation({ checker: [CMD, "receipt:AC-1"] }));
  const [mixedStale] = obligationStatuses({
    obligations: [obDef],
    merges: [
      { wave: 1, head_sha: "aaa", rows: [{ cmd: CMD, exit: 0, acceptance_valid: true }] },
      { wave: 2, head_sha: "bbb", rows: [{ cmd: "node --test other.mjs", exit: 0 }] },
    ],
    currentHead: "bbb",
    receipts: new Map([["AC-1", { evidence_id: "E-1", outcome: "verified", revision: "bbb" }]]),
  });
  assert.equal(mixedStale.status, "stale");
  assert.equal(mixedStale.revision, "aaa");

  const [nonRun] = obligationStatuses({
    obligations: [makeObligation()],
    merges: [{ wave: 1, head_sha: "aaa", rows: [{ cmd: CMD, exit: 0, non_run: "zero executed tests" }] }],
    currentHead: "aaa",
  });
  assert.equal(nonRun.status, "violated");

  const [deltaPass] = obligationStatuses({
    obligations: [makeObligation()],
    merges: [{ wave: 1, head_sha: "aaa", rows: [{ cmd: CMD, exit: 1, delta_ok: true, acceptance_valid: true }] }],
    currentHead: "aaa",
  });
  assert.equal(deltaPass.status, "satisfied");
  assert.equal(deltaPass.evidence_class, "machine");

  const [failBeatsInfra] = obligationStatuses({
    obligations: [makeObligation({ checker: [CMD, "receipt:AC-1"] })],
    merges: [
      {
        wave: 1,
        head_sha: "aaa",
        rows: [{ cmd: CMD, exit: 124, execution_status: "infrastructure_failure", acceptance_valid: false }],
      },
    ],
    currentHead: "aaa",
    receipts: { "AC-1": { evidence_id: "E-1", outcome: "contradicted", revision: "aaa" } },
  });
  assert.equal(failBeatsInfra.status, "violated");

  const [reviewNoChecker] = obligationStatuses({
    obligations: [makeObligation({ verify: "review", checker: [] })],
    merges: [],
    currentHead: "aaa",
    reviewAccepted: new Set(["AC-1"]),
  });
  assert.equal(reviewNoChecker.status, "satisfied");
  assert.equal(reviewNoChecker.evidence_class, "reviewer_judgment");

  const [holdBeatsReview] = obligationStatuses({
    obligations: [makeObligation({ verify: "review", checker: [] })],
    merges: [],
    currentHead: "aaa",
    reviewAccepted: new Set(["AC-1"]),
    holds: new Map([["AC-1.E1", ["J-1 a.test.mjs: likely_weakened"]]]),
  });
  assert.equal(holdBeatsReview.status, "blocked");
  assert.equal(holdBeatsReview.reason, "pending_review: J-1 a.test.mjs: likely_weakened");
});
