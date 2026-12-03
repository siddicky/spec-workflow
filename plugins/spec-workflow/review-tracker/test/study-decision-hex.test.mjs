import assert from "node:assert/strict";
import { test } from "node:test";
import { validateBasis } from "../server/experiment.mjs";

test("observed basis accepts uppercase hexadecimal artifact digests", () => {
  assert.doesNotThrow(() => validateBasis({
    basis: "observed",
    evidence: { artifact_sha256: "ABCDEF12".repeat(8) },
  }));
});

test("observed basis refuses a 64-character digest with a non-hex character and a 63-character digest", () => {
  const check = (artifact_sha256) => validateBasis({ basis: "observed", evidence: { artifact_sha256 } });
  for (const bad of ["g" + "a".repeat(63), "a".repeat(63) + "z", "a".repeat(63), "A".repeat(63), "a".repeat(65)]) {
    assert.throws(() => check(bad), /observed evidence needs command and integer exit_code, or a 64-hex artifact_sha256/, bad);
  }
  assert.doesNotThrow(() => check("a".repeat(64)));
  assert.doesNotThrow(() => check("aB".repeat(32)));
});
