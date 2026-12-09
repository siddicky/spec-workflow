const DRAW_MAX = 0xffffffff;

export function supportsTape(tape) {
  return Array.isArray(tape) && tape.length > 0 &&
    Array.from(tape).every((draw) => Number.isInteger(draw) && draw >= 0 && draw <= DRAW_MAX);
}

// Mulberry32, returning an unsigned draw.
export function makeRand(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let word = Math.imul(state ^ (state >>> 15), state | 1);
    word ^= word + Math.imul(word ^ (word >>> 7), word | 61);
    return (word ^ (word >>> 14)) >>> 0;
  };
}

const below = (rand, n) => Math.floor(rand() / 0x100000000 * n);
const segment = (parent, rand, draw) => {
  const from = below(rand, parent.length);
  const to = Math.min(parent.length, from + 1 + below(rand, 8));
  return parent.map((old, i) => i >= from && i < to ? draw() : old);
};

export const MUTATION_OPS = {
  point(parent, rand) {
    const index = below(rand, parent.length);
    return parent.map((draw, i) => i === index ? rand() : draw);
  },
  "calm-span": (parent, rand) => segment(parent, rand, () => 0),
  "hot-span": (parent, rand) => segment(parent, rand, rand),
  truncate: (parent, rand) => parent.slice(0, 1 + below(rand, parent.length)),
  splice(parent, rand, pool) {
    const other = pool.length ? pool[below(rand, pool.length)] : parent;
    const pivot = 1 + below(rand, parent.length);
    return [...parent.slice(0, pivot), ...other.slice(below(rand, other.length))];
  },
  extend: (parent, rand) => [...parent, ...Array.from({ length: 1 + below(rand, 32) }, () => rand())],
};

export function mutateTape(op, parent, rand, pool = []) {
  if (!Object.hasOwn(MUTATION_OPS, op) || !supportsTape(parent) || !pool.every(supportsTape))
    throw new Error(`unsupported tape or mutation: ${op}`);
  const tape = MUTATION_OPS[op](parent, rand, pool);
  if (!supportsTape(tape)) throw new Error(`unsupported tape from ${op}`);
  return tape;
}

export class Pool {
  constructor({ rare = 2, limit = 64 } = {}) {
    this.rare = rare;
    this.limit = limit;
    this.counts = new Map();
    this.entries = [];
  }

  observe(tape, transitions, fields = {}) {
    const fresh = [];
    for (const [key, count] of Object.entries(transitions)) {
      if (!this.counts.has(key)) fresh.push(key);
      this.counts.set(key, (this.counts.get(key) ?? 0) + count);
    }
    const keys = Object.keys(transitions);
    const kept = fresh.length > 0 || keys.some((key) => this.counts.get(key) <= this.rare);
    if (kept) {
      this.entries.push({ ...fields, tape: [...tape], keys, selected: false });
      if (this.entries.length > this.limit) {
        const worst = this.entries.reduce((index, entry, i) =>
          this.rarity(entry) > this.rarity(this.entries[index]) ? i : index, 0);
        this.entries.splice(worst, 1);
      }
    }
    return { kept, new: fresh, counts: Object.fromEntries(this.counts), rare: [...this.counts].filter(([, n]) => n <= this.rare).map(([key]) => key) };
  }

  rarity(entry) {
    return Math.min(...entry.keys.map((key) => this.counts.get(key)));
  }

  parent() {
    const recent = this.entries.findLast((entry) => !entry.selected);
    const parent = recent ?? this.entries.reduce((best, entry) =>
      !best || this.rarity(entry) <= this.rarity(best) ? entry : best, null);
    if (parent) parent.selected = true;
    return parent;
  }
}

export function classOf(message) {
  const text = String(message);
  const name = text.match(/^([^:\n]{1,60}):/)?.[1].trim() || "(unnamed)";
  const detail = text.replace(/^[^:\n]{1,60}:/, "").replace(/[0-9a-f]{8,}/g, "X")
    .replace(/\b(?:[TLFW]-)?\d+\b/g, "N").replace(/\s+/g, " ").trim();
  return `${name} | ${detail}`;
}

export function parseRunOutput(text) {
  const trans = Object.create(null);
  const cover = Object.create(null);
  const calls = Object.create(null);
  const trace = [];
  let summary = null, fail = null, counterexample = null, pendingFailure = false, probeFailed = false;
  for (const line of text.split(/\r?\n/)) {
    const count = /^(TRANS|COVER)\s+(\d+)\s{2,}(.+)$/.exec(line);
    if (count) (count[1] === "TRANS" ? trans : cover)[count[3]] = Number(count[2]);
    if (line.startsWith("SUMMARY ")) {
      try { summary = JSON.parse(line.slice(8)); } catch { summary = null; }
    }
    if (line.startsWith("FAIL: inproc sequence")) { pendingFailure = true; continue; }
    if (pendingFailure && (/^\s+\S/.test(line) || line.startsWith("FAIL: inproc server wrote to stderr"))) {
      fail = { message: line.trim().replace(/^FAIL: inproc /, "") };
      pendingFailure = false;
    }
    const found = /^\s+counterexample:\s+(.+)$/.exec(line);
    if (found) counterexample = found[1];
    if (line.includes("the failing call was made inside an operator-call probe")) probeFailed = true;
    const call = /^\s+\[\d+\]\s+(\(probe\)\s+)?(\w+)\s.*$/.exec(line);
    if (call && !fail && !pendingFailure) {
      trace.push({ probe: Boolean(call[1]), line });
      if (!call[1]) {
        const key = `${call[2]} ${line.includes(" -> REFUSED:") ? "refused" : "accepted"}`;
        calls[key] = (calls[key] ?? 0) + 1;
      }
    }
  }
  let lastProbe = 0;
  if (probeFailed) for (let i = trace.length - 1; i >= 0 && trace[i].probe; i--) lastProbe++;
  return { trans, cover, calls, summary, fail, counterexample, trace: trace.map((row) => row.line),
    cost: trace.filter((row) => !row.probe).length + lastProbe };
}

function* candidates(tape) {
  for (let size = Math.floor(tape.length / 2); size > 0; size = Math.floor(size / 2)) yield tape.slice(0, size);
  for (let size = tape.length - 1; size > 0; size--) yield tape.slice(0, size);
  for (let width = Math.ceil(tape.length / 2); width >= 1; width = Math.floor(width / 2)) {
    for (let start = 0; start < tape.length; start += width) {
      const end = Math.min(tape.length, start + width);
      if (tape.slice(start, end).some(Boolean))
        yield tape.map((draw, i) => i >= start && i < end ? 0 : draw);
    }
  }
}

export async function shrinkTape(tape, cls, cost, replay, { maxCandidates = 100 } = {}) {
  const seen = new Set([JSON.stringify(tape)]);
  let best = { tape, calls: cost };
  let accepted = null;
  let tried = 0;
  while (tried < maxCandidates) {
    let improved = false;
    for (const candidate of candidates(best.tape)) {
      const key = JSON.stringify(candidate);
      if (seen.has(key)) continue;
      seen.add(key);
      if (++tried > maxCandidates) return { best: accepted, tried: maxCandidates };
      const result = await replay(candidate);
      const calls = result.cost ?? result.calls;
      if (!result.fail || classOf(result.fail.message) !== cls || !Number.isSafeInteger(calls) || calls > best.calls) continue;
      best = { tape: candidate, calls, probed: result.probed, message: result.fail.message, class: cls, trace: result.trace };
      accepted = best;
      improved = true;
      break;
    }
    if (!improved) break;
  }
  return { best: accepted, tried };
}
