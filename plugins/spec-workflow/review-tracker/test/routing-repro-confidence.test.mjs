// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes: none. `tierFromAnswers` now takes IC-4-valid answers, so the answers are validAnswers(...) (Scores with a
// legend and probabilities, Noul objects) instead of the old bare numbers; the confidence floor outcome
// {fallback: "low confidence"} is unchanged (IC-8 lists "low confidence" as a fallback reason).
import test from "node:test";
import assert from "node:assert/strict";
import { tierFromAnswers } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { validAnswers } from "./routing-fixtures.mjs";

test("a Score just below the confidence floor falls back", (t) => {
  const answers = validAnswers({
    complexity: { score: 4, confidence: 0.3399 },
    capability_deserved: { score: 4, confidence: 0.9 },
    needs_deep_reasoning: { noul: 0 },
    touches_stakes: { noul: 0 },
  });
  assert.deepEqual(tierFromAnswers(answers), { fallback: "low confidence" });
  pinRan(t, "R:routing-repro-confidence");
});
