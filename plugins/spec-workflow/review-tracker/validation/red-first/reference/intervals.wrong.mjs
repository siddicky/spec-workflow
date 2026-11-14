// A plausible wrong implementation: it passes simple cases and fails composed ones (neighbouring integers are not
// merged, subtract assumes normalized input, the argument is sorted in place). Used only to test the scorer.
export function normalize(intervals) {
  for (const [lo, hi] of intervals) if (lo > hi) throw new RangeError("interval with lo > hi");
  const sorted = intervals.sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1];
    if (last && lo <= last[1]) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

export function contains(intervals, x) {
  return intervals.some(([lo, hi]) => x >= lo && x <= hi);
}

export function subtract(a, b) {
  const out = [];
  for (const [lo, hi] of a) {
    let start = lo;
    for (const [clo, chi] of b) {
      if (chi < start || clo > hi) continue;
      if (clo > start) out.push([start, clo - 1]);
      start = chi + 1;
    }
    if (start <= hi) out.push([start, hi]);
  }
  return out;
}
