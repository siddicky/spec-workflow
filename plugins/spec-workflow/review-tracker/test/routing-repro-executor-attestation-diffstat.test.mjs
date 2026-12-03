// Reproduction: only an attester request carries the iteration diffstat.
//
// Ported to the input contract. Assertions changed: none in value. The request is built with validRequest, the mocked child
// output is the valid IC-8 shape `{"ok":false,"error":"error: offline"}` (was "offline"), and the executor state carries a
// `diffstat` key that IC-5 never reads (an extra state key is ignored), which is what the test asserts about the request.
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("only an attester request carries the iteration diffstat", (t) => {
  resetRouting();
  const sent = [];
  t.mock.method(childProcess, "spawnSync", (_node, _args, options) => {
    sent.push(JSON.parse(options.input).state);
    return { status: 0, stdout: '{"ok":false,"error":"error: offline"}' };
  });
  syncBuiltinESMExports();
  try {
    const diffstat = [{ path: "src/attested.mjs", added: 3, removed: 1 }];
    for (const point of ["executor", "attester"]) {
      decide(validRequest(point, { mode: "shadow", state: { diffstat } }));
    }
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].diffstat, diffstat);
    assert.equal(JSON.stringify(sent[0]).includes("src/attested.mjs"), false);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-executor-attestation-diffstat");
});
