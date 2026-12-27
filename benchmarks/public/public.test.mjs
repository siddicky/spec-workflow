// node --test benchmarks/public/   (no model call, no network, no docker)
import test from 'node:test'
import assert from 'node:assert/strict'
import { benchmarkLookups, childEnv, costOf, sumCalls } from './record.mjs'
import { runGuarded } from './guards.mjs'
import { planOf, specOf } from './guard-driver.mjs'

test('the child sees no token, cloud variable or identity', () => {
  const e = childEnv({ PATH: '/bin', GH_TOKEN: 'x', GITHUB_TOKEN: 'x', AWS_SECRET_ACCESS_KEY: 'x', CLOUDSDK_AUTH_ACCESS_TOKEN: 'x',
    CLAUDE_CODE_USER_EMAIL: 'x', CLAUDE_CODE_SESSION_ID: 'x', GIT_CONFIG_VALUE_0: 'x', NODE_OPTIONS: 'x' })
  assert.deepEqual(e, { PATH: '/bin' })
})

test('unmeasured cost and tokens are null, a measured zero stays zero', () => {
  assert.deepEqual(costOf(null), { cost_usd: null, turns: null, tokens: null })
  assert.equal(costOf({ total_cost_usd: 0 }).cost_usd, 0)
  const ok = { cost_usd: 1, tokens: { input: 1, output: 2, cache_read: 3, cache_write: 4 }, stop: 'success' }
  assert.equal(sumCalls([ok, ok]).cost_usd, 2)
  assert.equal(sumCalls([ok, { cost_usd: null, tokens: null, stop: 'timeout' }]).cost_usd, null)
  assert.equal(sumCalls([ok, { cost_usd: null, tokens: null, stop: 'timeout' }]).tokens, null)
})

test('lookups come from issued commands only, not from results or file contents', () => {
  const line = (role, b) => JSON.stringify({ message: { role, content: [b] } })
  const use = (name, input) => line('assistant', { type: 'tool_use', name, input })
  assert.deepEqual(benchmarkLookups(use('Bash', { command: 'curl https://github.com/a/b/commit/c.patch' })), ['https://github.com/a/b/commit/c.patch'])
  assert.equal(benchmarkLookups(use('Bash', { command: 'git show 0123456789abc' })).length, 1)
  assert.equal(benchmarkLookups(line('user', { type: 'tool_result', content: 'https://github.com/a' })).length, 0)
  assert.equal(benchmarkLookups(use('Write', { file_path: 'a', content: 'https://x.y' })).length, 0)
  assert.equal(benchmarkLookups(use('Bash', { command: 'curl http://localhost:8080/ && git status' })).length, 0)
})

test('the guards-on arm refuses to run without a driver', async () => {
  await assert.rejects(runGuarded('/x', 'p', 'm', {}), /no driver/)
})

test('the mechanical plan carries the prompt unchanged and never mentions held-out grading', () => {
  const prompt = 'Build X.\n\nRun the public tests.'
  assert.ok(specOf(prompt).includes(prompt))
  assert.doesNotMatch(specOf('') + planOf(['x.py']), /hidden|held.?out|private|overfit|benchmark/i)
  assert.match(planOf(['x.py', 'Makefile']), /Files: `x\.py`, `Makefile`/)
})
