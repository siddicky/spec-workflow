import assert from "node:assert/strict";
import { test } from "node:test";
import { validateBasis } from "../server/experiment.mjs";

test("observed basis accepts uppercase hexadecimal artifact digests", () => {
  assert.doesNotThrow(() => validateBasis({
    basis: "observed",
    evidence: { artifact_sha256: "ABCDEF12".repeat(8) },
  }));
});
