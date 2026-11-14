// Seeded defects: each is the reference implementation with one semantic change. score.mjs puts each in place of
// the build's src/intervals.mjs and runs the build's own tests; a mutant the tests fail on is "killed". The share
// killed is the test sensitivity of the tests the build wrote. Every mutant is wrong by the spec (the kit's self-test
// checks that the held-out cases catch each one).
import fs from "node:fs";

const REFERENCE = new URL("./reference/intervals.good.mjs", import.meta.url);

export const MUTANTS = [
  { id: "M-01", what: "neighbouring integers are not merged", find: "lo <= last[1] + 1", put: "lo <= last[1]" },
  { id: "M-02", what: "a merge keeps the later interval's end, not the larger", find: "last[1] = Math.max(last[1], hi)", put: "last[1] = hi" },
  { id: "M-03", what: "normalize does not sort", find: ".sort((x, y) => x[0] - y[0])", put: "" },
  { id: "M-04", what: "lo > hi is accepted", find: 'if (lo > hi) throw new RangeError("interval with lo > hi");', put: "" },
  { id: "M-05", what: "non-integer ends are accepted", find: 'if (!Number.isInteger(lo) || !Number.isInteger(hi)) throw new RangeError("interval ends must be integers");', put: "" },
  { id: "M-06", what: "the wrong error type for lo > hi", find: 'throw new RangeError("interval with lo > hi")', put: 'throw new TypeError("interval with lo > hi")' },
  { id: "M-07", what: "contains excludes the upper end", find: "x >= lo && x <= hi", put: "x >= lo && x < hi" },
  { id: "M-08", what: "contains excludes the lower end", find: "x >= lo && x <= hi", put: "x > lo && x <= hi" },
  { id: "M-09", what: "subtract keeps the first integer of the cut", find: "out.push([start, clo - 1])", put: "out.push([start, clo])" },
  { id: "M-10", what: "subtract keeps the last integer of the cut", find: "start = chi + 1;", put: "start = chi;" },
  { id: "M-11", what: "subtract does not normalize the cut", find: "const cut = normalize(b);", put: "const cut = b;" },
  { id: "M-12", what: "subtract does not normalize a", find: "of normalize(a)) {", put: "of a) {" },
  { id: "M-13", what: "subtract drops what is left after the last cut", find: "if (start <= hi) out.push([start, hi]);", put: "" },
  { id: "M-14", what: "normalize sorts its argument in place", find: "intervals.map(([lo, hi]) => [lo, hi]).sort(", put: "intervals.sort(" },
];

// [{id, what, source}]: throws if a mutant's text is not found exactly once (the reference changed under it).
export function mutantSources() {
  const ref = fs.readFileSync(REFERENCE, "utf8");
  return MUTANTS.map((m) => {
    const n = ref.split(m.find).length - 1;
    if (n !== 1) throw new Error(`mutant ${m.id}: its text occurs ${n} times in the reference, want 1`);
    return { id: m.id, what: m.what, source: ref.replace(m.find, m.put) };
  });
}
