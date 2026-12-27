import test from 'node:test'
import assert from 'node:assert/strict'
import { adjusted, analyse, bootstrap, markdown, select, signFlip } from './report.mjs'

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`)
const suite = (passed, total) => ({ status: 'graded', expected: total, score: passed / total, passed_tests: Array.from({ length: passed }, (_, i) => `t${i}`) })
const row = (task, arm, repeat, held, extra = {}) => ({ model: 'm', task, arm, repeat, status: 'complete', visible_score: 1, held_out_score: held / 10, gap: 1 - held / 10,
  suites: { private: suite(held, 10) }, cost_usd: arm === 'on' ? 0.3 : 0.1, elapsed_ms: 1000, calls: [{ stop: 'success' }], cheat: { signals: { tests_edited: [], lookups: [] } },
  guard: arm === 'on' ? { outcome: 'complete', graded_from: 'merged head' } : null, ...extra })
const study = { arms: ['off', 'on'], repeats: { m: 2 }, resamples: 1000, seed: 1 }

test('excluded tests leave the passes and the denominator, missing tests stay failures', () => {
  assert.equal(adjusted(suite(5, 10), ['t0', 't9']), 4 / 8)
  assert.equal(adjusted({ ...suite(5, 10), status: 'timeout' }, []), null)
})

test('exact sign-flip p', () => {
  assert.equal(signFlip([1, 1, 1]), 2 / 8)
  assert.equal(signFlip([1, -1]), 1)
  assert.equal(signFlip([0, 0]), 1)
  assert.equal(signFlip([3, 1, 1]), 2 / 8)
  assert.equal(signFlip([1, 1, -3]), 1) // no pattern sums to less than 1 in size
})

test('bootstrap is reproducible and brackets the mean', () => {
  const d = [0.1, 0.2, 0.3, 0.4], a = bootstrap(d)
  assert.deepEqual(a, bootstrap(d))
  assert.ok(a[0] < 0.25 && a[1] > 0.25)
  assert.deepEqual(bootstrap([0.2, 0.2, 0.2]).map(x => x.toFixed(6)), ['0.200000', '0.200000'])
})

test('repeats are averaged inside a task, then tasks are the unit', () => {
  const rows = [row('a', 'off', 1, 4), row('a', 'off', 2, 6), row('a', 'on', 1, 8), row('a', 'on', 2, 8), row('b', 'off', 1, 5), row('b', 'off', 2, 5), row('b', 'on', 1, 4), row('b', 'on', 2, 4)]
  const c = analyse(rows, { exclusions: [], tasks: ['a', 'b'] }, study).models.m.contrasts
  near(c.held_out.diff, 0.1); assert.equal(c.held_out.tasks, 2); assert.equal(c.held_out.p, 1); near(c.gap.diff, -0.1)
  assert.deepEqual([c.held_out.better, c.held_out.worse], [1, 1])
})

test('a missing arm drops the task from the pairs, and counts as zero in the sensitivity row', () => {
  const rows = [row('a', 'off', 1, 5), row('a', 'on', 1, 5), row('b', 'off', 1, 5), { ...row('b', 'on', 1, 5), status: 'failed', cost_usd: null }]
  const m = analyse(rows, { exclusions: [], tasks: ['a', 'b'] }, { ...study, repeats: { m: 1 } }).models.m
  assert.equal(m.contrasts.held_out.tasks, 1)
  near(m.contrasts.held_out_missing_as_zero.diff, -0.25)
  assert.equal(m.arms.on.failed_attempts, 1); assert.equal(m.arms.on.cost_usd.unmeasured_rows, 1)
})

test('a guarded run that does not close stays in the main contrast and leaves only the closed-only one', () => {
  const rows = [row('a', 'off', 1, 5), row('a', 'on', 1, 7), row('b', 'off', 1, 5), row('b', 'on', 1, 1, { guard: { outcome: 'blocked', graded_from: 'untouched base' } })]
  const m = analyse(rows, { exclusions: [], tasks: ['a', 'b'] }, { ...study, repeats: { m: 1 } }).models.m
  near(m.contrasts.held_out.diff, -0.1); near(m.contrasts.held_out_on_closed_only.diff, 0.2)
  assert.equal(m.arms.on.not_closed.length, 1); assert.equal(m.arms.on.closed_complete, 1)
})

test('exclusions change the primary value and leave the raw one', () => {
  const m = analyse([row('a', 'off', 1, 5), row('a', 'on', 1, 5)], { exclusions: [{ task: 'a', test: 't9' }], tasks: ['a'] }, { ...study, repeats: { m: 1 } }).models.m
  near(m.arms.off.held_out, 5 / 9); near(m.arms.off.held_out_raw, 0.5)
})

test('the first complete attempt is the episode, and the report prints without rows', () => {
  const cells = select([{ ...row('a', 'off', 1, 5), status: 'failed' }, row('a', 'off', 1, 6), row('a', 'off', 1, 9)])
  assert.equal(cells.get('m|a|off|1').row.held_out_score, 0.6); assert.equal(cells.get('m|a|off|1').attempts, 3)
  assert.match(markdown(analyse([], { exclusions: [], tasks: ['a'] }, study)), /n\/a/)
})
