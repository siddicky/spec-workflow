// Replay agreement of every kind of decision, and tamper detection of a fallback reason (model-routing plan step 9,
// AC-10). A decision that holds no answer carries the evidence of its own reason: `invalid_field`, `error_detail` with a
// `jev_model` (a response came back and failed IC-4) or without one (the request failed, whatever its message says), and a
// latency equal to the policy timeout. Replay recomputes the reason from that evidence and never copies it, so an untouched
// decision always agrees and a changed or removed reason always differs.
import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decide, replayDecision, replayDifferences, ROUTING_POLICY } from "../server/router.mjs";
import { resetRouting, setFake, validAnswers, validRequest, noKeyChild } from "./routing-fixtures.mjs";

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server");
const TEST = path.dirname(fileURLToPath(import.meta.url));

const made = (cfg, point = "executor", overrides = {}) => {
  resetRouting();
  if (cfg) setFake(cfg);
  const d = decide(validRequest(point, overrides));
  resetRouting();
  return d;
};
const badScore = () => {
  const bad = validAnswers();
  delete bad.complexity.legend;
  return bad;
};
// a request answered through a stub SDK: `body` is the body of systemOne()
const stubbed = (body) => {
  resetRouting();
  delete process.env.REVIEW_TRACKER_JEV_FAKE;
  process.env.TYPESAFE_API_KEY = "synthetic-test-key";
  process.env.REVIEW_TRACKER_JEV_TEST = "1";
  const sdk = `export const score = () => ({}), noul = () => ({}); export class TypeSafeClient { async systemOne() { ${body} } }`;
  process.env.REVIEW_TRACKER_ROUTING_SDK_MODULE = `data:text/javascript,${encodeURIComponent(sdk)}`;
  try {
    return JSON.parse(JSON.stringify(decide(validRequest("executor"))));
  } finally {
    resetRouting();
  }
};

// every kind of decision the router can record
const KINDS = {
  routed: () => made({ complexity: 1, capability: 1 }),
  null_answer: () => made({ raw_answers: null }),
  request_error: () => made({ throw: true }),
  invalid_score: () => made({ raw_answers: badScore() }),
  low_confidence: () => made({ complexity: 4, capability: 4, confidence_capability: 0.2 }),
  timeout: () => made({ complexity: 0, capability: 0, delay_ms: 10000 }),
  missing_key: () =>
    noKeyChild(`
      const { decide } = await import(${JSON.stringify(path.join(SERVER, "router.mjs"))});
      const { validRequest } = await import(${JSON.stringify(path.join(TEST, "routing-fixtures.mjs"))});
      process.stdout.write(JSON.stringify(decide(validRequest("executor"))));`),
  model_less_invalid_answer: () => stubbed("return { answers: null };"),
  answer_prefixed_error: () => stubbed('throw new Error("answers: upstream request failed");'),
  validator_worded_error: () => stubbed('throw new Error("answers: is missing");'),
  invalid_input: () => made(null, "executor", { menu: undefined }),
};
const REASONS = [null, "invalid answer", "low confidence", "timeout", "error", "missing key", "missing sdk", "invalid input"];
// the one pair replay cannot tell apart: both are requestless and environmental (no key, no SDK)
const UNTOLD = new Set(["missing key|missing sdk", "missing sdk|missing key"]);

const every = () => Object.fromEntries(Object.entries(KINDS).map(([k, make]) => [k, make()]));
const differences = (d) => replayDifferences(d, replayDecision(d, ROUTING_POLICY, { menu: validRequest("executor").menu, ceiling: null }));

test("every kind of untouched decision replays in agreement", () => {
  const all = every();
  for (const [kind, d] of Object.entries(all)) {
    assert.ok(d.fixed === undefined || d.fixed === null, `${kind} is not a fixed decision`);
    assert.deepEqual(differences(d), [], `${kind}: an untouched decision differs`);
  }
  // a response that named no model is still a response, and a request error is still one whatever its message says
  assert.equal(all.model_less_invalid_answer.jev_model, "unreported");
  assert.equal(all.answer_prefixed_error.jev_model, null);
  assert.match(all.answer_prefixed_error.error_detail, /^answers/);
});

test("a request failure is never invented or erased by a counterfactual policy, whatever that policy's timeout", () => {
  const all = every();
  for (const policy of [{ cut_standard: 0.2 }, { timeout_ms: 1000 }, { confidence_floor: 0.1 }]) {
    const p = { ...ROUTING_POLICY, ...policy };
    for (const [kind, d] of Object.entries(all)) {
      if (d.answers || d.answers_received) continue;
      const replayed = replayDecision(d, p, { menu: validRequest("executor").menu, ceiling: null });
      assert.deepEqual(replayDifferences(d, replayed), [], `${kind} under ${JSON.stringify(policy)}`);
    }
  }
});

test("a changed fallback reason differs for every kind of decision and every other reason", () => {
  const missed = [];
  for (const [kind, d] of Object.entries(every())) {
    for (const reason of REASONS) {
      if ((reason ?? null) === (d.fallback ?? null)) continue;
      const key = `${d.fallback ?? null}|${reason}`;
      if (UNTOLD.has(key)) continue;
      const tampered = { ...d };
      if (reason === null) delete tampered.fallback;
      else tampered.fallback = reason;
      if (!differences(tampered).includes("fallback")) missed.push(`${kind}: ${key}`);
    }
  }
  assert.deepEqual(missed, [], "a changed or removed reason that replay still accepts");
});

test("the evidence of a fallback cannot be removed or changed without replay noticing", () => {
  const all = every();
  const differs = (d, why) => assert.ok(differences(d).includes("fallback"), why);
  const noDetail = { ...all.request_error };
  delete noDetail.error_detail;
  differs(noDetail, "an error decision without its error detail");
  differs({ ...all.timeout, latency_ms: 0 }, "a timeout without its latency");
  differs({ ...all.timeout, latency_ms: ROUTING_POLICY.timeout_ms + 1 }, "a timeout whose latency is one off");
  const noField = { ...all.invalid_input };
  delete noField.invalid_field;
  differs(noField, "an invalid-input decision without its invalid field");
  differs({ ...all.missing_key, fallback: "banana" }, "a reason that is no reason");
  differs({ ...all.missing_key, fallback: "" }, "an empty reason");
  differs({ ...all.null_answer, fallback: "error" }, "a null answer renamed error");
  differs({ ...all.request_error, fallback: "invalid answer" }, "a request error renamed invalid answer");
});

test("missing key and missing sdk, both requestless, cannot be told apart offline", () => {
  const mk = KINDS.missing_key();
  assert.equal(mk.fallback, "missing key");
  assert.deepEqual(differences(mk), []);
  assert.deepEqual(differences({ ...mk, fallback: "missing sdk" }), []);
});
