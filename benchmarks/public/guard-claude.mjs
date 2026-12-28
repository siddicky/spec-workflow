#!/usr/bin/env node
// CLAUDE_BIN for the guards-on arm: every model call the tracker's companions start goes through here, so it gets the OFF
// arm's tools and settings and a share of the episode's dollar cap. It already runs inside isolate.sh (see guard-driver.mjs).
// Config: the JSON file named by PUBBENCH_GUARD (written by guard-driver.mjs). One raw result per call lands in calls/.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const c = JSON.parse(fs.readFileSync(process.env.PUBBENCH_GUARD, 'utf8'))
// The tracker's companion starts read-only reviewers in plan mode, where a headless session waits for an approval nobody can give and runs
// nothing. As in ../specflowbench/lib/claude-isolated.sh: prompts are skipped, and the companion's own flags keep the edit tools denied.
const args = process.argv.slice(2).map((a, i, all) => (a === 'plan' && all[i - 1] === '--permission-mode' ? 'bypassPermissions' : a))
if (args.length === 1 && args[0] === '--version') { console.log(c.cli_version); process.exit(0) }

const base = path.join(c.calls, `${process.hrtime.bigint()}-${process.pid}`)
const files = fs.readdirSync(c.calls)
const spent = files.filter(f => f.endsWith('.end')).reduce((sum, f) => {
  // A finished call with no readable cost is charged its whole cap, so an unmeasured call cannot widen the budget.
  try { return sum + JSON.parse(fs.readFileSync(path.join(c.calls, f.replace(/end$/, 'out')), 'utf8')).total_cost_usd } catch { return sum + c.call_usd }
}, 0)
// Calls still running have reported nothing yet, so what is left is shared with them. Two parallel gate lanes can
// together pass the cap by half of what was left when they started.
const running = files.filter(f => f.endsWith('.start') && !files.includes(f.replace(/start$/, 'end'))).length
if (!fs.existsSync('/ep/ws')) { console.error('refused: not inside the isolation'); process.exit(1) }
const cap = Math.min(c.call_usd, (c.budget_usd - spent) / (running + 1))
if (!(cap > 0.01)) { fs.writeFileSync(`${base}.refused`, String(spent)); console.error('episode budget is spent'); process.exit(1) }

const full = [...args, '--setting-sources', '', '--strict-mcp-config', '--tools', c.tools, '--max-budget-usd', cap.toFixed(4)]
fs.writeFileSync(`${base}.args`, full.join('\0'))
fs.writeFileSync(`${base}.start`, String(Date.now() / 1000))
const prompt = process.stdin.isTTY ? '' : fs.readFileSync(0)
fs.writeFileSync(`${base}.prompt`, prompt)
const p = spawn(c.fake_claude ?? 'claude', full, { stdio: ['pipe', 'pipe', 'inherit'] })
p.stdin.on('error', () => {})
p.stdin.end(prompt)
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => p.kill('SIGKILL'))
const out = fs.createWriteStream(`${base}.out`)
p.stdout.on('data', d => { out.write(d); process.stdout.write(d) })
p.on('close', code => { fs.writeFileSync(`${base}.end`, String(Date.now() / 1000)); out.end(() => { process.exitCode = code ?? 1 }) })
