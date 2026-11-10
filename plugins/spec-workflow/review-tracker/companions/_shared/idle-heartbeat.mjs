// Idle heartbeat for a companion's CLI child: stop it after `seconds` with no stdout/stderr.
// A wall-clock --timeout-sec alone lets a hung lane burn its whole budget (30-60 min) before
// anyone notices. Only useful for CLIs that stream while they work (codex --json emits events);
// a CLI that prints its answer only at the end (claude -p --output-format json) or reasons silently
// for long stretches (grok, muse) must not get one.
export function idleHeartbeat(seconds, label, onIdle) {
  let timer = null;
  let fired = false;
  const arm = () => {
    if (!seconds || fired) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      fired = true;
      process.stderr.write(`${label}: no output from the CLI for ${seconds}s (idle heartbeat) — stopping it\n`);
      onIdle();
    }, seconds * 1000);
  };
  return {
    arm,
    clear: () => {
      if (timer) clearTimeout(timer);
    },
    get fired() {
      return fired;
    },
  };
}

// --idle-timeout-sec <n>: 0 or absent = off.
export function parseIdleSeconds(raw, die) {
  const v = Number(raw);
  if (!Number.isFinite(v) || v < 0) die("--idle-timeout-sec needs a non-negative number of seconds (0 = off)");
  return v;
}
