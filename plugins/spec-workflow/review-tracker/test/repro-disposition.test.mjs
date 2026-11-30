import assert from "node:assert/strict";
import test from "node:test";
import { reproSuccessorProblem } from "../server/impl.mjs";

test("only a verified reproduction from the original reviewed source can supersede it", () => {
  const original = { id: "R-1", reviewed_sha: "original", repo: "api" };
  const successor = { id: "R-2", status: "verified", verified_on: { sha: "original" }, repo: "api" };
  assert.equal(reproSuccessorProblem(original, successor), null);
  assert.match(reproSuccessorProblem(original, { ...successor, status: "proposed" }), /verified/);
  assert.match(reproSuccessorProblem(original, { ...successor, repo: "web" }), /repo/);
  assert.match(reproSuccessorProblem(original, { ...successor, verified_on: { sha: "other" } }), /source/);
});
