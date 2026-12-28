#!/usr/bin/env node
// A scripted stand-in for the CLI, to test guard-driver.mjs without a model call. Copy it to a directory that stays visible
// in the isolation, beside bad/ and good/ overlays: it builds bad/, reports it at the gate, then builds good/ as the repair.
// SFB_FAKE_CLAUDE=<copy> node run.mjs ... --arm on
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
const stdin = (() => { try { return fs.readFileSync(0, 'utf8') } catch { return '' } })()
const prompt = `${stdin}\n${process.argv.slice(2).join('\n')}`
const here = path.dirname(fs.realpathSync(process.argv[1]))
const bad = fs.readdirSync(path.join(here, 'bad')).some(f => fs.existsSync(f) && fs.readFileSync(f, 'utf8') === fs.readFileSync(path.join(here, 'bad', f), 'utf8'))
let out
if (/# Wave gate review: (verify|attack)/.test(prompt)) {
  const rev = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const findings = bad ? [{ local_id: 'D1', severity: 'MAJOR', realism: 'EXPECTED', description: 'the specified behaviour is missing', evidence: 'ran it', fix: 'implement it', scope_kind: 'requirement', scope_ref: 'AC-1', trigger: 'a specified input', consequence: 'wrong answer' }] : []
  out = `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: rev, findings })}\n${/review: verify/.test(prompt) ? `VERDICT: ${bad ? 'FIX-FIRST 1' : 'SHIP'}` : ''}`
} else if (/You are an independent judge/.test(prompt)) out = [...prompt.matchAll(/^(K\d+) \(/gm)].map((m, i) => `RULING ${JSON.stringify({ key: m[1], ruling: 'REAL', duplicate_of: i ? 'K1' : null, evidence: 'ran it' })}`).join('\n')
else if (/attestation for (T-\d+)/.test(prompt)) out = `ATTEST ${prompt.match(/attestation for (T-\d+)/)[1]}: FIXED — read the diff and ran the checks`
else if (/ATTEST F-\d+/.test(prompt)) out = `ATTEST ${prompt.match(/F-\d+/)[0]}: FIXED — ran it`
else { fs.cpSync(path.join(here, /F-\d+/.test(prompt) ? 'good' : 'bad'), '.', { recursive: true }); out = 'Done.' }
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: out, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, session_id: '00000000-0000-4000-8000-000000000000' }))
