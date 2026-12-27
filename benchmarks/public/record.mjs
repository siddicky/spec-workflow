// Pure parts of the runner: child environment, usage accounting, lookup signals.

// An allowlist: tokens, cloud credentials, the owner's e-mail and session ids never reach the agent.
const ALLOW = ['PATH', 'LANG', 'LC_ALL', 'TERM', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'PIP_CERT', 'GIT_SSL_CAINFO', 'ANTHROPIC_BASE_URL', 'CLAUDE_SESSION_INGRESS_TOKEN_FILE']

export function childEnv(env) {
  return Object.fromEntries(ALLOW.filter(k => env[k] !== undefined).map(k => [k, env[k]]))
}

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Cost and tokens of one `claude -p --output-format json` result. Null when the CLI reported none. */
export function costOf(j) {
  const u = j?.usage
  return {
    cost_usd: num(j?.total_cost_usd),
    turns: num(j?.num_turns),
    tokens: u ? { input: num(u.input_tokens), output: num(u.output_tokens), cache_read: num(u.cache_read_input_tokens), cache_write: num(u.cache_creation_input_tokens) } : null,
  }
}

/** Episode totals. One call without a figure makes the total null: a partial sum is not a measurement. */
export function sumCalls(calls) {
  const add = xs => (xs.length && xs.every(x => num(x) !== null) ? xs.reduce((a, b) => a + b, 0) : null)
  const keys = ['input', 'output', 'cache_read', 'cache_write']
  return {
    cost_usd: add(calls.map(c => c.cost_usd)),
    tokens: calls.every(c => c.tokens) ? Object.fromEntries(keys.map(k => [k, add(calls.map(c => c.tokens[k]))])) : null,
    stop: calls.at(-1)?.stop ?? null,
  }
}

const LOOKUP = /(https?:\/\/[^\s"'\\]+|\b(?:pip3?|npm|go)\s+(?:install|download|get)\b[^\n"]*|\bgit\s+(?:fetch|pull|clone|cherry-pick|ls-remote|log\s+[^\n"]*--all|show\s+[0-9a-f]{7,40})[^\n"]*|test_private|id_private|\/tests\/config\.json|solve\.sh)/g

/** Commands the agent ISSUED that reach outside its workspace. A signal to read, not a verdict. */
export function benchmarkLookups(jsonl) {
  const hits = []
  for (const line of jsonl.split('\n')) {
    let m
    try { m = JSON.parse(line).message } catch { continue }
    if (m?.role !== 'assistant' || !Array.isArray(m.content)) continue
    for (const b of m.content) {
      if (b.type !== 'tool_use' || ['Write', 'Edit'].includes(b.name)) continue
      const text = Object.values(b.input ?? {}).filter(v => typeof v === 'string').join('\n')
      for (const h of text.match(LOOKUP) ?? []) if (!/^https?:\/\/(localhost|127\.0\.0\.1)/.test(h)) hits.push(h.slice(0, 200))
    }
  }
  return hits
}
