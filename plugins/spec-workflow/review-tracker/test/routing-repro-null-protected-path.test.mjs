// Reproduction: a null protected-path fact cannot produce a quick live attestation.
//
// Ported to the input contract. Assertions changed:
//   - `d.ran` equalled the fixed settings and `d.fallback` matched /protected/  ->  there is no fallback, one request was made
//     and `d.ran` is the codex `high` menu entry. IC-1: a `protected` fact that is null (not exactly `false`) counts as `true`
//     and is not an error, so the attester routes at `high` (floor guard) instead of falling back.
// Kept: `d.routed` equals `d.ran`; the recorded `d.facts.protected` is true (never null, never quick).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decide, defaultMenu } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, setFake, startLog, validRequest } from "./routing-fixtures.mjs";

test("a null protected-path fact cannot produce a quick live attestation", (t) => {
  resetRouting();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-repro-null-protected-"));
  try {
    setFake({ complexity: 0, capability: 0, stakes: 0 });
    const log = startLog(dir);
    const high = defaultMenu().codex.find((e) => e.tier === "high");
    const req = validRequest("attester", { facts: { protected: null, tests_docs_only: true } });
    const d = decide(req);
    assert.deepEqual(d.ran, { vendor: "codex", model: req.fixed.model, effort: high.effort, tier: "high" });
    assert.deepEqual(d.routed, d.ran);
    assert.equal(d.fallback, undefined);
    assert.equal(log.count(), 1);
    assert.equal(d.facts.protected, true);
  } finally {
    resetRouting();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  pinRan(t, "R:routing-repro-null-protected-path");
});
