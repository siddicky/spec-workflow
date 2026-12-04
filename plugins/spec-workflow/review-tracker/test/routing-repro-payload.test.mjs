// Ported from commit 4831050 to the input contract (model-routing plan step 2).
// Assertion changes: none. The assertion (a key outside the IC-5 allow-list never reaches the request) is what IC-5 says
// ("no other key is read"); the extra key now goes in through validRequest's state override, and the mocked child output is the
// valid IC-8 form {"ok":false,"error":"error: offline"}.
import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { decide } from "../server/router.mjs";
import { pinRan } from "./routing-pins.mjs";
import { resetRouting, validRequest } from "./routing-fixtures.mjs";

test("a routing request cannot carry extra state fields", (t) => {
  resetRouting();
  let payload;
  t.mock.method(childProcess, "spawnSync", (_node, _args, options) => {
    payload = JSON.parse(options.input);
    return { status: 0, stdout: '{"ok":false,"error":"error: offline"}' };
  });
  syncBuiltinESMExports();

  try {
    decide(validRequest("executor", { state: { diff_hunks: "SENTINEL_HUNK" } }));
    assert.equal(payload?.state?.diff_hunks, undefined);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  pinRan(t, "R:routing-repro-payload");
});
