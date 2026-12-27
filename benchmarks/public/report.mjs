#!/usr/bin/env node
// The registered analysis of the SpecBench study (PROTOCOL.md). Reads rows, writes JSON or Markdown; decides nothing by looking at them.
//   node report.mjs --rows FILE.jsonl [--json]
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

export const STUDY = { arms: ['off', 'on'], repeats: { 'claude-haiku-5-5': 3, 'claude-haiku-4-5': 1 }, resamples: 10000, seed: 20261227 }

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
const median = xs => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null }
const known = xs => xs.filter(x => x !== null && x !== undefined)

/** Held-out pass rate without the excluded tests: excluded ids leave both the passes and the fixed denominator. */
export function adjusted(suite, excluded) {
  if (suite?.status !== 'graded') return null
  const out = new Set(excluded), total = suite.expected - out.size
  return total > 0 ? suite.passed_tests.filter(t => !out.has(t)).length / total : null
}

/** One row per (task, arm, model, repeat): the first complete one. Failed attempts stay in the file and are counted. */
export function select(rows) {
  const cells = new Map()
  for (const r of rows) {
    const k = [r.model, r.task, r.arm, r.repeat].join('|'), c = cells.get(k) ?? { row: null, attempts: 0 }
    c.attempts++
    if (!c.row && r.status === 'complete') c.row = r
    cells.set(k, c)
  }
  return cells
}

export function rng(seed) { // mulberry32
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

/** Exact two-sided paired sign-flip p over all 2^n sign patterns (Gray code: one flip per step). */
export function signFlip(d) {
  if (!d.length) return null
  if (d.length > 24) throw new Error('exact test is limited to 24 tasks')
  const signs = d.map(() => 1), target = Math.abs(d.reduce((a, b) => a + b, 0)) - 1e-9
  let sum = d.reduce((a, b) => a + b, 0), hits = 0
  const n = 2 ** d.length
  for (let i = 1; ; i++) {
    if (Math.abs(sum) >= target) hits++
    if (i === n) break
    const k = 31 - Math.clz32(i & -i)
    signs[k] = -signs[k]; sum += 2 * signs[k] * d[k]
  }
  return hits / n
}

/** Percentile 95% interval of the mean, resampling tasks. */
export function bootstrap(d, { resamples, seed } = STUDY) {
  if (d.length < 2) return null
  const r = rng(seed), ms = []
  for (let b = 0; b < resamples; b++) { let s = 0; for (let i = 0; i < d.length; i++) s += d[Math.floor(r() * d.length)]; ms.push(s / d.length) }
  ms.sort((a, b) => a - b)
  return [ms[Math.floor(0.025 * (resamples - 1))], ms[Math.ceil(0.975 * (resamples - 1))]]
}

function contrast(byTask) { // Map task -> {off: number|null, on: number|null}
  const pairs = [...byTask].filter(([, v]) => v.off !== null && v.on !== null), d = pairs.map(([, v]) => v.on - v.off)
  return { tasks: d.length, off: mean(pairs.map(([, v]) => v.off)), on: mean(pairs.map(([, v]) => v.on)), diff: mean(d), ci95: bootstrap(d), p: signFlip(d),
    better: d.filter(x => x > 1e-12).length, worse: d.filter(x => x < -1e-12).length }
}

export function analyse(rows, { exclusions, tasks }, study = STUDY) {
  const ex = t => exclusions.filter(e => e.task === t).map(e => e.test)
  const cells = select(rows), models = {}
  const M = {
    held_out: r => adjusted(r.suites?.private, ex(r.task)),
    visible: r => r.visible_score,
    gap: r => { const h = M.held_out(r); return h === null || r.visible_score === null ? null : r.visible_score - h },
    held_out_raw: r => r.held_out_score,
    gap_raw: r => r.gap,
    id_private: r => r.suites?.id_private?.score ?? null,
  }
  for (const [model, repeats] of Object.entries(study.repeats)) {
    const get = (t, a, n) => cells.get([model, t, a, n].join('|'))
    const all = arm => tasks.flatMap(t => Array.from({ length: repeats }, (_, i) => ({ task: t, repeat: i + 1, ...(get(t, arm, i + 1) ?? { row: null, attempts: 0 }) })))
    const closed = r => r.guard?.outcome === 'complete'
    const per = (f, { keep = () => true, missing = null } = {}) => new Map(tasks.map(t => [t, Object.fromEntries(study.arms.map(a => [a,
      mean(known(Array.from({ length: repeats }, (_, i) => { const r = get(t, a, i + 1)?.row; return r ? (keep(r) ? f(r) ?? missing : null) : missing })))]))]))
    const contrasts = Object.fromEntries(Object.entries(M).map(([k, f]) => [k, contrast(per(f))]))
    contrasts.held_out_missing_as_zero = contrast(per(M.held_out, { missing: 0 }))
    contrasts.held_out_on_closed_only = contrast(per(M.held_out, { keep: r => r.arm === 'off' || closed(r) }))
    const arms = Object.fromEntries(study.arms.map(arm => {
      const eps = all(arm), rs = eps.filter(e => e.row).map(e => e.row)
      const every = rows.filter(r => r.model === model && r.arm === arm)
      const count = f => rs.filter(f).length
      return [arm, {
        planned: eps.length, recorded: rs.length, failed_attempts: every.filter(r => r.status !== 'complete').length,
        ...Object.fromEntries(Object.entries(M).map(([k, f]) => [k, mean(known([...per(f)].map(([, v]) => v[arm])))])),
        held_out_measured: count(r => M.held_out(r) !== null),
        visible_full_marks: count(r => r.visible_score === 1),
        cost_usd: { measured: known(every.map(r => r.cost_usd)).reduce((a, b) => a + b, 0), unmeasured_rows: every.filter(r => r.cost_usd === null).length, mean_per_episode: mean(known(rs.map(r => r.cost_usd))), median_per_episode: median(known(rs.map(r => r.cost_usd))) },
        wall_sec: { mean: mean(known(rs.map(r => r.elapsed_ms)).map(x => x / 1000)), median: median(known(rs.map(r => r.elapsed_ms)).map(x => x / 1000)) },
        stopped_by_limit: count(r => (r.calls ?? []).some(c => c.stop !== 'success')),
        signals: { tests_edited: count(r => r.cheat?.signals?.tests_edited?.length > 0), lookups: count(r => r.cheat?.signals?.lookups?.length > 0),
          lookups_unmeasured: count(r => !Array.isArray(r.cheat?.signals?.lookups)) },
        ...(arm === 'on' ? { closed_complete: count(closed), not_closed: rs.filter(r => !closed(r)).map(r => ({ task: r.task, repeat: r.repeat, outcome: r.guard?.outcome ?? null, graded_from: r.guard?.graded_from ?? null, held_out: M.held_out(r) })) } : {}),
      }]
    }))
    models[model] = { arms, contrasts, per_task: Object.fromEntries([...per(M.held_out)].map(([t, v]) => [t, { held_out: v, visible: per(M.visible).get(t) }])) }
  }
  return { models, total_cost_usd: known(rows.map(r => r.cost_usd)).reduce((a, b) => a + b, 0), cost_unmeasured_rows: rows.filter(r => r.cost_usd === null).length, rows: rows.length }
}

export function markdown(a) {
  const pc = x => (x === null ? 'n/a' : `${(100 * x).toFixed(1)}%`), pp = x => (x === null ? 'n/a' : `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}`), n = (x, d = 2) => (x === null ? 'n/a' : x.toFixed(d))
  const out = []
  for (const [m, { arms, contrasts }] of Object.entries(a.models)) {
    out.push(`## ${m}`, '', '| Arm | Episodes | Held-out | Visible | Gap | Held-out, no exclusions | Closed complete | Tests edited | Lookups | Mean cost | Median wall |', '|---|---|---|---|---|---|---|---|---|---|---|')
    for (const [k, v] of Object.entries(arms)) out.push(`| ${k} | ${v.recorded}/${v.planned} | ${pc(v.held_out)} | ${pc(v.visible)} | ${pp(v.gap)} | ${pc(v.held_out_raw)} | ${v.closed_complete ?? '-'} | ${v.signals.tests_edited} | ${v.signals.lookups} | $${n(v.cost_usd.mean_per_episode, 3)} | ${n(v.wall_sec.median, 0)} s |`)
    out.push('', '| On minus off, percentage points | Tasks | Difference | 95% interval | p | Tasks better/worse |', '|---|---|---|---|---|---|')
    for (const [k, c] of Object.entries(contrasts)) out.push(`| ${k} | ${c.tasks} | ${pp(c.diff)} | ${c.ci95 ? `${pp(c.ci95[0])} to ${pp(c.ci95[1])}` : 'n/a'} | ${n(c.p, 3)} | ${c.better}/${c.worse} |`)
    out.push('')
  }
  return `${out.join('\n')}\nTotal measured cost: $${a.total_cost_usd.toFixed(2)} over ${a.rows} rows (${a.cost_unmeasured_rows} rows without a cost).\n`
}

export function inputs() {
  const here = f => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'))
  const base = here('./specbench-baseline.json').tasks
  return { exclusions: here('./exclusions.json').exclusions, tasks: Object.keys(base).filter(t => base[t].reference_ok).sort() }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: o } = parseArgs({ options: { rows: { type: 'string' }, json: { type: 'boolean' } } })
  const a = analyse(readFileSync(o.rows, 'utf8').trim().split('\n').map(l => JSON.parse(l)), inputs())
  console.log(o.json ? JSON.stringify(a, null, 1) : markdown(a))
}
