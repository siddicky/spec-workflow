import assert from "node:assert/strict";
import test from "node:test";
import { claimCheckProblem } from "../server/orbstack.mjs";

test("the configured ceiling bounds claim requests without changing their default", () => {
  const command = { claim: "AC-1", service: "web", argv: ["node", "--test"], expected: "checked", observation: "candidate tested" };
  assert.equal(claimCheckProblem(command, 3600), null);
  assert.equal(claimCheckProblem({ ...command, timeout_sec: 3600 }, 3600), null);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 3601 }, 3600), /3600/);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 601 }), /600/);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 0 }, 3600), /3600/);
});
