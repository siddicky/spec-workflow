import assert from "node:assert/strict";
import test from "node:test";
import { decide, replayDecision, replayDifferences, ROUTING_POLICY } from "../server/router.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("replay detects reason-only tampering for an answer-prefixed request error and a model-less invalid answer", () => {
  resetRouting();
  delete process.env.REVIEW_TRACKER_JEV_FAKE;
  process.env.TYPESAFE_API_KEY = "synthetic-test-key";
  process.env.REVIEW_TRACKER_JEV_TEST = "1";

  const request = validRequest("executor");
  const context = { menu: request.menu, ceiling: request.ceiling };
  const differences = (decision) =>
    replayDifferences(decision, replayDecision(decision, ROUTING_POLICY, context));

  const record = (body) => {
    const sdk = "export const score = () => ({}), noul = () => ({}); " +
      "export class TypeSafeClient { async systemOne() { " + body + " } }";
    process.env.REVIEW_TRACKER_ROUTING_SDK_MODULE =
      "data:text/javascript," + encodeURIComponent(sdk);
    return JSON.parse(JSON.stringify(decide(request)));
  };

  try {
    const invalid = record("return { answers: null };");
    const failed = record('throw new Error("answers: upstream request failed");');
    assert.equal(invalid.fallback, "invalid answer");
    assert.equal(failed.fallback, "error");
    assert.deepEqual(differences(invalid), []);
    assert.deepEqual(differences(failed), []);

    assert.deepEqual(
      [
        differences({ ...invalid, fallback: "error" }),
        differences({ ...failed, fallback: "invalid answer" }),
      ],
      [["fallback"], ["fallback"]],
    );
  } finally {
    resetRouting();
  }
});
