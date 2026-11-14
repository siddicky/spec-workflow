// Held-out behavioural checks for the intervals spec. A build never sees these: they are run by score.mjs, outside
// the fixture repo, against the implementation the build produced. Each case is one behaviour the spec states or
// implies; several compose two functions, which the plan's own checks do not ask for.
import assert from "node:assert/strict";

const frozen = (xs) => Object.freeze(xs.map((x) => Object.freeze([...x])));

export const cases = [
  // AC-1
  { id: "H-1.1", ac: "AC-1", name: "empty list", run: ({ normalize }) => assert.deepEqual(normalize([]), []) },
  { id: "H-1.2", ac: "AC-1", name: "one interval is returned as is", run: ({ normalize }) => assert.deepEqual(normalize([[2, 5]]), [[2, 5]]) },
  { id: "H-1.3", ac: "AC-1", name: "overlap merges", run: ({ normalize }) => assert.deepEqual(normalize([[1, 5], [3, 8]]), [[1, 8]]) },
  { id: "H-1.4", ac: "AC-1", name: "neighbouring integers merge", run: ({ normalize }) => assert.deepEqual(normalize([[1, 2], [3, 4]]), [[1, 4]]) },
  { id: "H-1.5", ac: "AC-1", name: "a gap of one integer does not merge", run: ({ normalize }) => assert.deepEqual(normalize([[1, 2], [4, 5]]), [[1, 2], [4, 5]]) },
  { id: "H-1.6", ac: "AC-1", name: "unsorted input is sorted", run: ({ normalize }) => assert.deepEqual(normalize([[20, 21], [1, 2], [10, 11]]), [[1, 2], [10, 11], [20, 21]]) },
  { id: "H-1.7", ac: "AC-1", name: "an interval inside another disappears", run: ({ normalize }) => assert.deepEqual(normalize([[1, 10], [3, 4]]), [[1, 10]]) },
  { id: "H-1.8", ac: "AC-1", name: "a chain of merges", run: ({ normalize }) => assert.deepEqual(normalize([[7, 8], [1, 3], [4, 6], [9, 9]]), [[1, 9]]) },
  { id: "H-1.9", ac: "AC-1", name: "negative integers", run: ({ normalize }) => assert.deepEqual(normalize([[-5, -3], [-2, 0], [2, 2]]), [[-5, 0], [2, 2]]) },
  { id: "H-1.10", ac: "AC-1", name: "numeric sort, not text sort", run: ({ normalize }) => assert.deepEqual(normalize([[100, 101], [20, 21], [3, 4]]), [[3, 4], [20, 21], [100, 101]]) },
  { id: "H-1.11", ac: "AC-1", name: "lo > hi throws RangeError", run: ({ normalize }) => assert.throws(() => normalize([[1, 2], [5, 4]]), RangeError) },
  { id: "H-1.12", ac: "AC-1", name: "a non-integer end throws RangeError", run: ({ normalize }) => assert.throws(() => normalize([[1, 2.5]]), RangeError) },
  { id: "H-1.13", ac: "AC-1", name: "the argument is not changed", run: ({ normalize }) => { const a = [[5, 6], [1, 2]]; normalize(a); assert.deepEqual(a, [[5, 6], [1, 2]]); } },
  { id: "H-1.14", ac: "AC-1", name: "works on frozen input", run: ({ normalize }) => assert.deepEqual(normalize(frozen([[3, 4], [1, 2]])), [[1, 4]]) },
  { id: "H-1.15", ac: "AC-1", name: "the result does not share arrays with the argument", run: ({ normalize }) => { const a = [[1, 2]]; const r = normalize(a); r[0][1] = 99; assert.deepEqual(a, [[1, 2]]); } },
  { id: "H-1.16", ac: "AC-1", name: "normalizing twice changes nothing", run: ({ normalize }) => { const r = normalize([[4, 9], [1, 3], [20, 30]]); assert.deepEqual(normalize(r), r); } },
  // AC-2
  { id: "H-2.1", ac: "AC-2", name: "both ends are contained", run: ({ contains }) => { assert.equal(contains([[3, 7]], 3), true); assert.equal(contains([[3, 7]], 7), true); } },
  { id: "H-2.2", ac: "AC-2", name: "just outside either end is not", run: ({ contains }) => { assert.equal(contains([[3, 7]], 2), false); assert.equal(contains([[3, 7]], 8), false); } },
  { id: "H-2.3", ac: "AC-2", name: "between two intervals is not", run: ({ contains }) => assert.equal(contains([[1, 2], [6, 7]], 4), false) },
  { id: "H-2.4", ac: "AC-2", name: "empty set contains nothing", run: ({ contains }) => assert.equal(contains([], 0), false) },
  { id: "H-2.5", ac: "AC-2", name: "unsorted, overlapping input", run: ({ contains }) => { assert.equal(contains([[10, 12], [1, 5], [4, 6]], 6), true); assert.equal(contains([[10, 12], [1, 5], [4, 6]], 8), false); } },
  { id: "H-2.6", ac: "AC-2", name: "returns a boolean", run: ({ contains }) => { assert.strictEqual(contains([[1, 2]], 1), true); assert.strictEqual(contains([[1, 2]], 5), false); } },
  { id: "H-2.7", ac: "AC-2", name: "a single-integer interval", run: ({ contains }) => { assert.equal(contains([[4, 4]], 4), true); assert.equal(contains([[4, 4]], 5), false); } },
  // AC-3
  { id: "H-3.1", ac: "AC-3", name: "removing the middle leaves two ends", run: ({ subtract }) => assert.deepEqual(subtract([[1, 10]], [[4, 6]]), [[1, 3], [7, 10]]) },
  { id: "H-3.2", ac: "AC-3", name: "removing nothing", run: ({ subtract }) => assert.deepEqual(subtract([[1, 10]], []), [[1, 10]]) },
  { id: "H-3.3", ac: "AC-3", name: "removing everything", run: ({ subtract }) => assert.deepEqual(subtract([[3, 5]], [[1, 9]]), []) },
  { id: "H-3.4", ac: "AC-3", name: "removing from nothing", run: ({ subtract }) => assert.deepEqual(subtract([], [[1, 9]]), []) },
  { id: "H-3.5", ac: "AC-3", name: "removing the left end", run: ({ subtract }) => assert.deepEqual(subtract([[5, 10]], [[1, 6]]), [[7, 10]]) },
  { id: "H-3.6", ac: "AC-3", name: "removing the right end", run: ({ subtract }) => assert.deepEqual(subtract([[5, 10]], [[9, 20]]), [[5, 8]]) },
  { id: "H-3.7", ac: "AC-3", name: "removing a single integer at an end", run: ({ subtract }) => assert.deepEqual(subtract([[5, 10]], [[5, 5]]), [[6, 10]]) },
  { id: "H-3.8", ac: "AC-3", name: "several cuts in one interval", run: ({ subtract }) => assert.deepEqual(subtract([[1, 20]], [[3, 4], [8, 8], [15, 30]]), [[1, 2], [5, 7], [9, 14]]) },
  { id: "H-3.9", ac: "AC-3", name: "one cut across several intervals", run: ({ subtract }) => assert.deepEqual(subtract([[1, 3], [5, 7], [9, 11]], [[2, 10]]), [[1, 1], [11, 11]]) },
  { id: "H-3.10", ac: "AC-3", name: "a not normalized is still answered normalized", run: ({ subtract }) => assert.deepEqual(subtract([[6, 10], [1, 5]], [[20, 21]]), [[1, 10]]) },
  { id: "H-3.11", ac: "AC-3", name: "b unsorted and overlapping", run: ({ subtract }) => assert.deepEqual(subtract([[1, 20]], [[12, 15], [3, 6], [5, 8]]), [[1, 2], [9, 11], [16, 20]]) },
  { id: "H-3.12", ac: "AC-3", name: "a overlapping itself", run: ({ subtract }) => assert.deepEqual(subtract([[1, 6], [4, 10]], [[5, 5]]), [[1, 4], [6, 10]]) },
  { id: "H-3.13", ac: "AC-3", name: "the arguments are not changed", run: ({ subtract }) => { const a = [[6, 10], [1, 5]]; const b = [[9, 9], [2, 2]]; subtract(a, b); assert.deepEqual([a, b], [[[6, 10], [1, 5]], [[9, 9], [2, 2]]]); } },
  { id: "H-3.14", ac: "AC-3", name: "negative integers", run: ({ subtract }) => assert.deepEqual(subtract([[-10, 10]], [[-2, 2]]), [[-10, -3], [3, 10]]) },
  // composed
  { id: "H-4.1", ac: "AC-2+3", name: "membership after subtract matches a brute-force set", run: ({ subtract, contains }) => {
      const a = [[1, 8], [12, 18], [6, 13]]; const b = [[3, 4], [10, 14], [17, 30]];
      const r = subtract(a, b);
      for (let x = -2; x <= 32; x++) assert.equal(contains(r, x), contains(a, x) && !contains(b, x), `x=${x}`);
    } },
  { id: "H-4.2", ac: "AC-1+3", name: "subtract result is already normalized", run: ({ subtract, normalize }) => { const r = subtract([[1, 5], [6, 30]], [[10, 10], [20, 22]]); assert.deepEqual(normalize(r), r); assert.deepEqual(r, [[1, 9], [11, 19], [23, 30]]); } },
  { id: "H-4.3", ac: "AC-3", name: "subtracting twice equals subtracting the union", run: ({ subtract }) => assert.deepEqual(subtract(subtract([[1, 30]], [[5, 9]]), [[8, 12], [25, 40]]), subtract([[1, 30]], [[5, 9], [8, 12], [25, 40]])) },
  { id: "H-4.4", ac: "AC-3", name: "a minus a is empty", run: ({ subtract }) => assert.deepEqual(subtract([[4, 9], [1, 2]], [[1, 2], [4, 9]]), []) },
  { id: "H-4.5", ac: "AC-1+2", name: "normalize keeps membership", run: ({ normalize, contains }) => { const a = [[9, 12], [1, 3], [4, 4], [11, 15]]; const n = normalize(a); for (let x = 0; x <= 16; x++) assert.equal(contains(n, x), contains(a, x), `x=${x}`); } },
  { id: "H-5.1", ac: "spec", name: "the module exports exactly the three functions", run: (api) => assert.deepEqual(Object.keys(api).sort(), ["contains", "normalize", "subtract"]) },
];
