// The reference implementation the scorer is tested with, and the source the mutants are made from.
// It is never copied into a fixture repo.
function check(intervals) {
  for (const [lo, hi] of intervals) {
    if (!Number.isInteger(lo) || !Number.isInteger(hi)) throw new RangeError("interval ends must be integers");
    if (lo > hi) throw new RangeError("interval with lo > hi");
  }
}

export function normalize(intervals) {
  check(intervals);
  const sorted = intervals.map(([lo, hi]) => [lo, hi]).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

export function contains(intervals, x) {
  return intervals.some(([lo, hi]) => x >= lo && x <= hi);
}

export function subtract(a, b) {
  const cut = normalize(b);
  const out = [];
  for (const [lo, hi] of normalize(a)) {
    let start = lo;
    for (const [clo, chi] of cut) {
      if (chi < start) continue;
      if (clo > hi) break;
      if (clo > start) out.push([start, clo - 1]);
      start = chi + 1;
      if (start > hi) break;
    }
    if (start <= hi) out.push([start, hi]);
  }
  return out;
}
