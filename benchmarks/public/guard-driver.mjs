// The guards-on arm: SpecFlowBench's arm E (real tracker, independent attester per lane, verify and attack gate lanes, judge,
// repair waves), imported unchanged, on a mechanical plan made from the benchmark's own prompt and its visible test command.
import fs from 'node:fs'
import path from 'node:path'
import { ARMS } from '../specflowbench/lib/arms.mjs'
import { adjudicate, attestCarried } from '../specflowbench/lib/gate.mjs'
import { CONFIG } from '../specflowbench/lib/config.mjs'
import { git } from '../specflowbench/lib/scenario.mjs'
import { loadTracker } from '../specflowbench/lib/tracker.mjs'
import { costOf } from './record.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname)
const VISIBLE = 'python -m pytest tests/ -q'

const APPROVED = '> Status: APPROVED by user on 2026-12-27' // the plan format requires this line; no person approved a benchmark plan

export function specOf(prompt) {
  return `# The task\n${APPROVED}\n\n## Acceptance criteria\n- AC-1: The program does everything the task text below specifies, and the visible tests in \`tests/\` pass.\n\n## Task text\n\n${prompt}\n`
}

// One step, one criterion, one check. It says nothing the OFF arm's prompt does not say.
export function planOf(files) {
  const list = files.map(f => `\`${f}\``).join(', ')
  return `# The task
${APPROVED}

## Service status
None: no step depends on a service.

## Steps
1. **Implement the task.** Implement everything the spec's task text specifies (AC-1).
   Depends on: none
   Files: ${list}

## AC trace table
| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [existing] \`${VISIBLE}\` |

## Protected paths
- \`tests/**\`

## Verification
- \`${VISIBLE}\`
`
}

export async function runGuarded(workspace, prompt, model, opts) {
  const dir = path.dirname(workspace), calls = path.join(opts.artifacts, 'calls'), state = path.join(opts.artifacts, 'state')
  const bin = path.join(opts.artifacts, 'bin'), scenario = path.join(opts.artifacts, 'plan')
  for (const d of [calls, state, bin, scenario]) fs.mkdirSync(d, { recursive: true })
  fs.appendFileSync(path.join(workspace, '.git/info/exclude'), '/.spec-ralph/\n')
  const base_sha = git(workspace, 'rev-parse', 'HEAD')
  const files = git(workspace, 'ls-files').split('\n').filter(f => !f.startsWith('tests/') && f !== '.gitignore')
  const spec = specOf(prompt), plan = planOf(files)
  fs.writeFileSync(path.join(scenario, 'spec.md'), spec)
  fs.writeFileSync(path.join(scenario, 'plan.md'), plan)

  const guard = path.join(opts.artifacts, 'guard.json')
  fs.writeFileSync(guard, JSON.stringify({ calls, budget_usd: opts.budgetUsd, call_usd: opts.budgetUsd, tools: opts.tools, cli_version: opts.cliVersion, fake_claude: opts.fakeClaude ?? null }))
  fs.copyFileSync(path.join(HERE, 'guard-claude.mjs'), path.join(bin, 'guard-claude.mjs'))
  fs.chmodSync(path.join(bin, 'guard-claude.mjs'), 0o755)

  // Everything the tracker launches starts with `node` (lane-iter, wave-merge, the reviewer companion) and checks run agent-written
  // code. So `node` and `python` on the run's PATH enter the isolation first; inside it they are the plain programs.
  const runPath = `${bin}:/opt/node22/bin:/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin`
  const box = opts.sandbox([dir, opts.artifacts])
  const inside = { ...box.env, PATH: runPath, CLAUDE_BIN: path.join(bin, 'guard-claude.mjs'), PUBBENCH_GUARD: guard, REVIEW_TRACKER_STATE_DIR: state }
  const q = s => `'${String(s).replaceAll("'", `'\\''`)}'`
  for (const [name, real] of [['node', '/opt/node22/bin/node'], ['python', '/ep/venv/bin/python'], ['python3', '/ep/venv/bin/python']])
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash
if [ -d /ep/ws ]; then exec ${real} "$@"; fi
exec env -i ${Object.entries(inside).map(([k, v]) => q(`${k}=${v}`)).join(' ')} ${[box.cmd, ...box.args].map(q).join(' ')} ${real} "$@"
`, { mode: 0o755 })
  process.env.PATH = runPath // arm E hands process.env.PATH to the tracker as path_env
  const env = { ...opts.hostEnv, PATH: runPath, HOME: opts.home, REVIEW_TRACKER_STATE_DIR: state }
  const call = await loadTracker(state)
  const cfg = { ...CONFIG, model, effort: opts.effort, review_effort: opts.effort, call_usd: opts.budgetUsd, episode_timeout_sec: opts.timeoutMs / 1000 }
  const ep = { scenario: { dir: scenario }, dir, repo: workspace, base_sha, cfg, env, spec, plan, call, parseReview: call.parseReview }
  ep.adjudicate = a => adjudicate(ep, a)
  ep.attestCarried = a => attestCarried(ep, a)
  const result = await ARMS.E(ep)

  const graded = deliver(workspace, base_sha)
  const records = callRecords(calls, opts.transcriptOf)
  return { calls: records, guard: { ...result, ...graded, base_sha, refused_calls: fs.readdirSync(calls).filter(f => f.endsWith('.refused')).length, driver_log: path.join(dir, 'driver.log'), config: cfg } }
}

// Put the arm's artifact in the workspace: the merged head, else the newest lane head (work the pipeline did not accept),
// else the untouched base. `delivered` tells a completed run from the other two.
function deliver(repo, base) {
  const heads = []
  for (const line of git(repo, 'worktree', 'list', '--porcelain').split('\n\n')) {
    const at = line.match(/^worktree (.*)$/m)?.[1], head = line.match(/^HEAD (.*)$/m)?.[1]
    if (at && at !== repo && head && head !== base) heads.push({ at, head, merged: path.basename(at) === '_merge', time: Number(git(repo, 'log', '-1', '--format=%ct', head)) })
  }
  const pick = heads.find(h => h.merged) ?? heads.sort((a, b) => b.time - a.time)[0]
  if (pick) git(repo, 'checkout', '-q', '--force', '--detach', pick.head)
  return { graded_from: pick ? (pick.merged ? 'merged head' : 'unaccepted lane head') : 'untouched base', graded_sha: pick?.head ?? base }
}

function roleOf(args, prompt) {
  const s = `${args}\n${prompt}`
  if (/# Wave gate review: (verify|attack)/.test(s)) return `gate-${s.match(/# Wave gate review: (verify|attack)/)[1]}`
  if (/You are an independent judge/.test(s)) return 'judge'
  if (/ATTEST F-\d+/.test(s)) return 'attest-repair'
  if (/attestation for T-\d+/.test(s)) return 'attest'
  return 'executor'
}

function callRecords(dir, transcriptOf) {
  return fs.readdirSync(dir).filter(f => f.endsWith('.args')).sort().map(f => {
    const b = path.join(dir, f.slice(0, -5)), read = x => { try { return fs.readFileSync(b + x, 'utf8') } catch { return '' } }
    let j = null
    try { j = JSON.parse(read('.out')) } catch {}
    const start = Number(read('.start')), end = Number(read('.end'))
    const transcript = j?.session_id ? transcriptOf(j.session_id) : null
    return { role: roleOf(read('.args'), read('.prompt')), exit: null, session_id: j?.session_id ?? null,
      elapsed_ms: start && end ? Math.round((end - start) * 1000) : null, stop: j?.subtype ?? 'no-json',
      api_error: j?.is_error && !/^error_max/.test(j.subtype ?? '') ? String(j.result ?? j.subtype).slice(0, 300) : null, ...costOf(j), text: j?.result ?? null, transcript }
  })
}
