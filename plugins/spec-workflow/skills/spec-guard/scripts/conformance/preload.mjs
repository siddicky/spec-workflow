// The replay preload (model-conformance plan step 3), loaded with `node --import` into each recorder child, test-only.
// It refuses to run (exit 70) unless CONF_CTL, CONF_WATCH and CONF_ROOT are set, CONF_ROOT holds the marker .conformance-root and
// CONF_WATCH resolves under CONF_ROOT. It substitutes the tlc-check.sh call with a pinned transcript (CONF_OUTCOME=failed: a
// VIOLATED one; otherwise holds) and gates the watched file operations under CONF_WATCH: before each it writes
// <CONF_CTL>/op.<pid>.<n> ({op, path}, path relative to CONF_WATCH) and waits for <CONF_CTL>/go.<pid>.<n>.
// CONF_GATE: unset waits before every watched operation, `none` before none, `crash:<n>` only before the n-th.
import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const ROOT_MARKER = ".conformance-root";

const refuse = (message) => {
  process.stderr.write(`conformance preload: ${message}\n`);
  process.exit(70);
};

const realOrNull = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

const { CONF_CTL, CONF_WATCH, CONF_ROOT } = process.env;
if (!CONF_CTL || !CONF_WATCH || !CONF_ROOT) refuse("outside the harness");
const root = realOrNull(CONF_ROOT);
const watch = realOrNull(CONF_WATCH);
if (!root || !watch || !fs.existsSync(path.join(root, ROOT_MARKER)) || !watch.startsWith(root + path.sep)) refuse("outside the harness");
const ctl = realOrNull(CONF_CTL);
if (!ctl) refuse("outside the harness");

const gateMode = (() => {
  const g = process.env.CONF_GATE ?? "";
  if (g === "") return { waitBefore: () => true };
  if (g === "none") return { waitBefore: () => false };
  const m = /^crash:([1-9]\d*)$/.exec(g);
  if (!m) refuse(`bad CONF_GATE ${g}`);
  const at = Number(m[1]);
  return { waitBefore: (n) => n === at };
})();

const slug = process.env.CONF_SLUG || "demo";
const entry = process.env.CONF_ENTRY || "KI-1";
const lockFile = path.join(watch, `${slug}.guards.lock`);
const reclaimFile = `${lockFile}.reclaim`;
const kiFile = path.join(watch, `${slug}.known-issues.md`);
const guardsFile = path.join(watch, `${slug}.guards.md`);
const entryDir = path.join(watch, `${slug}.guards.evidence`, entry);

const orig = {
  openSync: fs.openSync,
  unlinkSync: fs.unlinkSync,
  renameSync: fs.renameSync,
  mkdirSync: fs.mkdirSync,
  writeFileSync: fs.writeFileSync,
  existsSync: fs.existsSync,
};

const resolved = (p) => (typeof p === "string" ? path.resolve(p) : Buffer.isBuffer(p) ? path.resolve(p.toString()) : p instanceof URL ? path.resolve(p.pathname) : null);
const isUnderWatch = (p) => p !== null && p.startsWith(watch + path.sep);
const isResultJson = (p) => isUnderWatch(p) && path.basename(p) === "result.json";
const isLockPath = (p) => p === lockFile || p === reclaimFile;

const watchedPath = {
  openSync: (p, flags) => (flags === "wx" && isLockPath(resolved(p)) ? resolved(p) : null),
  unlinkSync: (p) => (isLockPath(resolved(p)) ? resolved(p) : null),
  renameSync: (_from, to) => {
    const dest = resolved(to);
    return dest !== null && (dest === kiFile || dest === guardsFile || isResultJson(dest)) ? dest : null;
  },
  mkdirSync: (p, options) => {
    const recursive = options !== null && typeof options === "object" && options.recursive === true;
    const dir = resolved(p);
    return !recursive && dir !== null && path.dirname(dir) === entryDir ? dir : null;
  },
  writeFileSync: (p, _data, options) => {
    const file = resolved(p);
    return options !== null && typeof options === "object" && options.flag === "wx" && isResultJson(file) ? file : null;
  },
};

const pause = new Int32Array(new SharedArrayBuffer(4));
let ordinal = 0;
let inside = false;

function gate(op, target) {
  ordinal += 1;
  const opFile = path.join(ctl, `op.${process.pid}.${ordinal}`);
  orig.writeFileSync(`${opFile}.tmp`, JSON.stringify({ op, path: path.relative(watch, target) }));
  orig.renameSync(`${opFile}.tmp`, opFile);
  if (!gateMode.waitBefore(ordinal)) return;
  const goFile = path.join(ctl, `go.${process.pid}.${ordinal}`);
  while (!orig.existsSync(goFile)) Atomics.wait(pause, 0, 0, 1);
}

for (const name of Object.keys(watchedPath)) {
  const original = orig[name];
  fs[name] = function watched(...args) {
    if (inside) return original.apply(this, args);
    inside = true;
    try {
      const target = watchedPath[name](...args);
      if (target !== null) gate(name, target);
      return original.apply(this, args);
    } finally {
      inside = false;
    }
  };
}

const IDENTITY = [
  "tlc-check: checker mode local",
  `tlc-check: checker jar sha256 ${"a".repeat(64)} pinned yes tla2tools 1.7.4`,
  'tlc-check: checker runtime openjdk version "21.0.1"',
];

const TRANSCRIPTS = {
  pass: (pin) => ({
    status: 0,
    evidence: { normal: "0", witness: "12", broken: "12" },
    lines: [...IDENTITY, `${pin}: negative control: AtMostOneCharge <- Broken.cfg (constant UseKey)`, `${pin}: holds`],
  }),
  failed: (pin) => ({
    status: 1,
    evidence: { normal: "12" },
    lines: [...IDENTITY, "State 1: <Initial predicate>", `${pin}: VIOLATED`],
  }),
};

const spawnSync = cp.spawnSync;
cp.spawnSync = (cmd, args, opts, ...more) => {
  if (cmd === "sh" && String(args?.[0]).endsWith("tlc-check.sh")) {
    const pin = args[1];
    const dir = opts.env.TLC_EVIDENCE_DIR;
    const t = (process.env.CONF_OUTCOME === "failed" ? TRANSCRIPTS.failed : TRANSCRIPTS.pass)(pin);
    for (const [run, rc] of Object.entries(t.evidence)) {
      fs.writeFileSync(path.join(dir, `${pin}.${run}.out`), `${run}\n`);
      fs.writeFileSync(path.join(dir, `${pin}.${run}.rc`), `${rc}\n`);
    }
    return { status: t.status, signal: null, stdout: Buffer.from(`${t.lines.join("\n")}\n`), stderr: Buffer.alloc(0), pid: 0, output: [], error: undefined };
  }
  return spawnSync(cmd, args, opts, ...more);
};
syncBuiltinESMExports();
