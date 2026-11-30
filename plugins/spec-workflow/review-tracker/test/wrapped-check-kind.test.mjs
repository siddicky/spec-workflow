import assert from "node:assert/strict";
import test from "node:test";
import { checkResult, checkPassed } from "../bin/check-delta.mjs";

test("opaque wrappers cannot turn unknown test execution into a static pass", () => {
  for (const cmd of ["bundle exec rspec", "sh -c 'bundle exec rspec'", "make test", "./scripts/run-tests.sh"]) {
    assert.equal(checkPassed(checkResult({ cmd }, { exit: 0 })), false, cmd);
  }
  assert.equal(checkPassed(checkResult({ cmd: "sh check-contract.sh" }, { exit: 0 })), true);
  assert.equal(checkPassed(checkResult({ cmd: "make lint", check_kind: "static_assertion" }, { exit: 0 })), true);
  assert.equal(checkPassed(checkResult({ cmd: "sh -c 'test -f README.md'" }, { exit: 0 })), true);
});
