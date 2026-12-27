// Seeded randomness of the simulator. Every decision draws from a stream named after what it decides (`rng.for("executor:T-1")`),
// so removing a fault or a step from a scenario (shrinking) leaves every other decision as it was.
export const hash = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
};
export function rngOf(seed, name = "") {
  let a = hash(`${seed}\0${name}`);
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p) => next() < p,
    pick: (list) => list[Math.floor(next() * list.length)],
    // {value: weight}
    weighted: (table) => {
      const rows = Object.entries(table);
      let x = next() * rows.reduce((n, [, w]) => n + w, 0);
      for (const [v, w] of rows) if ((x -= w) < 0) return v;
      return rows[0][0];
    },
    for: (sub) => rngOf(seed, name ? `${name}/${sub}` : sub),
  };
}
