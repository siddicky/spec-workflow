// A small test file of the kind a build writes, used only to test the scorer's mutant run.
import test from "node:test";
import assert from "node:assert/strict";
import { normalize, contains, subtract } from "../src/intervals.mjs";

test("normalize merges overlap and neighbours, sorted", () => {
  assert.deepEqual(normalize([[5, 7], [1, 2], [3, 4], [6, 9]]), [[1, 9]]);
  assert.deepEqual(normalize([[10, 12], [1, 2]]), [[1, 2], [10, 12]]);
  assert.throws(() => normalize([[3, 1]]), RangeError);
});
test("contains", () => {
  assert.equal(contains([[1, 3], [7, 9]], 3), true);
  assert.equal(contains([[1, 3], [7, 9]], 5), false);
});
test("subtract", () => {
  assert.deepEqual(subtract([[1, 10]], [[4, 6]]), [[1, 3], [7, 10]]);
});
