#!/usr/bin/env node
// For seeded-random test files and commit pairs (A, D): record a receipt at A, check it at D,
// and whenever it says valid, run the test at D for real and compare. Resumable.
// usage: run.mjs --source REPO --scratch DIR [--seed N] [--jobs 2] [--files N] [--minutes M] [--per-pair K]
// --per-pair K: for pairs with no check yet (their history predates the files sampled from HEAD),
// take a seeded random K of the test files that exist at both ends instead.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { makeReceipt, prepare, execute, canIsolate } from "../lib/make.mjs";
import { checkReceipt } from "../lib/check.mjs";
import { Tree, git, buildEnv } from "../lib/common.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? d : process.argv[i + 1]; };
const SOURCE = path.resolve(arg("source", path.join(HERE, "../../..")));
const SCRATCH = path.resolve(arg("scratch"));
const RESULTS = path.resolve(arg("results", path.join(HERE, "../results")));
const SEED = +arg("seed", 20261228);
const JOBS = +arg("jobs", 2);
const MAX_FILES = +arg("files", 1000);
const DEADLINE = Date.now() + +arg("minutes", 600) * 60000;
const TIMEOUT = 240000;
const PLUGIN = "plugins/spec-workflow";
const TESTS = `${PLUGIN}/review-tracker/test`;

for (const d of [SCRATCH, RESULTS, `${SCRATCH}/w`, `${SCRATCH}/receipts`]) fs.mkdirSync(d, { recursive: true });
const keyFile = `${SCRATCH}/eval.key`, pubKeyFile = `${SCRATCH}/eval.pub`;
if (!fs.existsSync(keyFile)) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  fs.writeFileSync(keyFile, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  fs.writeFileSync(pubKeyFile, publicKey.export({ type: "spki", format: "pem" }));
}
// Private copies, so the source repository is only ever read.
const clones = Array.from({ length: JOBS }, (_, i) => {
  const c = `${SCRATCH}/clone${i}`;
  if (!fs.existsSync(c)) execFileSync("git", ["clone", "-q", "--no-hardlinks", SOURCE, c]);
  return c;
});
// server/node_modules is committed in this repository, so each checkout is self-contained.
const deps = [];

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const shuffle = (xs, r) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

const lines = (s) => s.split("\n").filter(Boolean);
const repo = clones[0];
// HEAD is pinned on the first run so that a resume samples the same pairs.
const planFile = `${RESULTS}/plan.json`;
let plan;
if (fs.existsSync(planFile)) plan = JSON.parse(fs.readFileSync(planFile, "utf8"));
else {
  const head = git(repo, ["rev-parse", "HEAD"]).trim();
  const r = rng(SEED);
  const treeOf = (c) => git(repo, ["rev-parse", `${c}^{tree}`]).trim();
  const window = new Set(lines(git(repo, ["rev-list", "--topo-order", "-n", "150", head])));
  // "approved at one commit, merged at another": the merged branch head and the merge commit.
  const merges = lines(git(repo, ["rev-list", "--merges", "--parents", "-n", "150", head]))
    .map((l) => l.split(" "))
    .filter(([m, , p2]) => window.has(m) && treeOf(m) !== treeOf(p2))
    .map(([m, , p2]) => ({ kind: "merge", a: p2, d: m }));
  const main = lines(git(repo, ["rev-list", "--first-parent", head])).reverse();
  const ahead = [];
  for (const k of [1, 2, 5, 10]) {
    for (let i = Math.max(0, main.length - 45); i + k < main.length; i++) {
      if (treeOf(main[i]) !== treeOf(main[i + k])) ahead.push({ kind: `ahead${k}`, a: main[i], d: main[i + k] });
    }
  }
  const pairs = [...shuffle(merges, r).slice(0, 20), ...shuffle(ahead, r).slice(0, 20)];
  pairs.forEach((p, i) => {
    p.id = i;
    p.pluginChanged = lines(git(repo, ["diff", "--name-only", p.a, p.d, "--", PLUGIN])).length;
    p.changed = lines(git(repo, ["diff", "--name-only", p.a, p.d])).length;
  });
  const all = lines(git(repo, ["ls-tree", "--name-only", head, `${TESTS}/`])).filter((f) => f.endsWith(".test.mjs"));
  plan = { head, seed: SEED, pairs: shuffle(pairs, r), files: shuffle(all, r), mergeCandidates: merges.length, aheadCandidates: ahead.length };
  fs.writeFileSync(planFile, JSON.stringify(plan, null, 1) + "\n");
}

const readJsonl = (f) => (fs.existsSync(f) ? lines(fs.readFileSync(f, "utf8")).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
const runsFile = `${RESULTS}/runs.jsonl`, checksFile = `${RESULTS}/checks.jsonl`;
const append = (f, o) => fs.appendFileSync(f, JSON.stringify(o) + "\n");
const runs = new Map(readJsonl(runsFile).map((x) => [x.key, x]));
const done = new Set(readJsonl(checksFile).map((x) => `${x.pair}\0${x.file}`));

function outcome(run) {
  const n = (k) => +(new RegExp(`^# ${k} (\\d+)`, "m").exec(run.output)?.[1] ?? -1);
  const failing = lines(run.output).filter((l) => /^\s*not ok /.test(l)).map((l) => l.trim().replace(/^not ok \d+ - /, "")).sort();
  return { exit: run.exit, ok: run.exit === 0, pass: n("pass"), fail: n("fail"), skipped: n("skipped"), failing: failing.slice(0, 20) };
}
const same = (x, y) => JSON.stringify([x.ok, x.pass, x.fail, x.skipped, x.failing]) === JSON.stringify([y.ok, y.pass, y.fail, y.skipped, y.failing]);
const command = (file) => ["node", "--test-reporter=tap", file];

async function plain(clone, commit, file, trial = 0) {
  const key = `plain ${commit} ${file} ${trial}`;
  let rec = runs.get(key);
  if (rec) return rec;
  const box = prepare({ repo: clone, commit, deps, workdir: `${SCRATCH}/w` });
  try {
    const run = await execute(box, { cmd: command(file), env: buildEnv(), timeoutMs: TIMEOUT });
    rec = { key, commit, file, traced: false, trial, ms: Math.round(run.ms), timedOut: run.timedOut, ...outcome(run) };
    if (!rec.ok) rec.tail = run.output.slice(-1500);
  } finally {
    box.cleanup();
  }
  runs.set(key, rec);
  append(runsFile, rec);
  return rec;
}

async function traced(clone, commit, file) {
  const key = `traced ${commit} ${file}`;
  const store = `${SCRATCH}/receipts/${crypto.createHash("sha256").update(key).digest("hex")}.json`;
  if (runs.has(key) && fs.existsSync(store)) return { rec: runs.get(key), receipt: JSON.parse(fs.readFileSync(store, "utf8")) };
  const made = await makeReceipt({ repo: clone, commit, cmd: command(file), deps, keyFile, workdir: `${SCRATCH}/w`, timeoutMs: TIMEOUT });
  const { receipt, run } = made;
  fs.writeFileSync(store, JSON.stringify(receipt));
  const rec = {
    key, commit, file, traced: true, ms: Math.round(run.ms), timedOut: run.timedOut, ...outcome(run),
    reusable: receipt.reusable, why: receipt.notReusable.slice(0, 6), observed: receipt.observed,
    nRepo: Object.keys(receipt.repo).length, nExt: Object.keys(receipt.ext).length, traceBytes: made.traceBytes,
    receiptBytes: fs.statSync(store).size,
  };
  if (!rec.ok) rec.tail = run.output.slice(-1500);
  runs.set(key, rec);
  append(runsFile, rec);
  return { rec, receipt };
}

const trees = new Map();
const tree = (c) => trees.get(c) ?? (trees.set(c, new Tree(repo, c)), trees.get(c));
const timeWords = /Date\.now|new Date\b|performance\.now|hrtime|setTimeout|setInterval|mtime|utimes|sleep\(/;

async function doFile(clone, file, pairs = plan.pairs, extra = {}) {
  let overheadDone = [...runs.values()].some((x) => x.file === file && x.overheadPair);
  for (const p of pairs) {
    if (Date.now() > DEADLINE) return;
    if (done.has(`${p.id}\0${file}`)) continue;
    const base = { pair: p.id, kind: p.kind, file, a: p.a, d: p.d, pluginChanged: p.pluginChanged, ...extra };
    if (tree(p.a).state(file) === "absent" || tree(p.d).state(file) === "absent") {
      append(checksFile, { ...base, status: "test file absent at one end" });
      continue;
    }
    if ([...runs.values()].filter((x) => x.file === file && x.timedOut).length >= 2) {
      append(checksFile, { ...base, status: "gave up after repeated timeouts" });
      continue;
    }
    try {
      const { rec, receipt } = await traced(clone, p.a, file);
      if (!overheadDone) {
        // Back-to-back untraced run at the same commit: tracing overhead, and traced vs untraced outcome.
        const u = await plain(clone, p.a, file);
        append(runsFile, { key: `overhead ${file}`, file, overheadPair: true, traced_ms: rec.ms, plain_ms: u.ms, sameOutcome: same(rec, u) });
        overheadDone = true;
      }
      const t0 = Date.now();
      const v = checkReceipt({ repo: clone, commit: p.d, receipt, pubKeyFile, deps });
      const out = {
        ...base, status: "checked", valid: v.valid, reason: v.reason, path: v.path, checkMs: Date.now() - t0,
        kinds: [...new Set(v.diffs.map((x) => x.kind))], reusable: rec.reusable, receiptOk: rec.ok,
        testChanged: tree(p.a).state(file) !== tree(p.d).state(file),
        timeWords: timeWords.test(git(clone, ["show", `${p.a}:${file}`])),
      };
      const unpinnedValid = !v.valid && v.diffs.length > 0 && v.diffs.every((x) => x.kind === "pinned");
      if (v.valid || unpinnedValid) {
        const actual = await plain(clone, p.d, file);
        out.policy = v.valid ? "default" : "no-pin only";
        out.match = same(rec, actual);
        out.actualMs = actual.ms;
        out.actualOk = actual.ok;
        if (!out.match) {
          // Flake or false accept? Repeat both ends.
          const atA = [], atD = [];
          for (let i = 1; i <= 3; i++) {
            atA.push(await plain(clone, p.a, file, i));
            atD.push(await plain(clone, p.d, file, i));
          }
          out.repeat = {
            aMatchesReceipt: atA.filter((x) => same(rec, x)).length,
            dMatchesReceipt: atD.filter((x) => same(rec, x)).length,
          };
          out.expected = { ok: rec.ok, pass: rec.pass, fail: rec.fail, failing: rec.failing };
          out.actual = { ok: actual.ok, pass: actual.pass, fail: actual.fail, failing: actual.failing };
        }
      }
      append(checksFile, out);
    } catch (e) {
      append(checksFile, { ...base, status: "harness error", error: String(e.message).slice(0, 500) });
    }
  }
}

console.log(`isolation: ${canIsolate()}; ${plan.pairs.length} pairs; ${plan.files.length} test files`);
const PER_PAIR = +arg("per-pair", 0);
let queue = plan.files.slice(0, MAX_FILES).map((file) => [file]);
if (PER_PAIR) {
  const covered = new Set(readJsonl(checksFile).filter((x) => x.status === "checked" && !x.sample).map((x) => x.pair));
  const tests = (c) => lines(git(repo, ["ls-tree", "--name-only", c, `${TESTS}/`])).filter((f) => f.endsWith(".test.mjs"));
  const picks = plan.pairs.filter((p) => !covered.has(p.id)).map((p) => {
    const atD = new Set(tests(p.d));
    return shuffle(tests(p.a).filter((f) => atD.has(f)), rng(plan.seed + 1000 + p.id))
      .slice(0, PER_PAIR).map((file) => [file, [p], { sample: "per-pair" }]);
  });
  // Round-robin over pairs, so a stop leaves every pair with some coverage.
  queue = Array.from({ length: PER_PAIR }, (_, k) => picks.flatMap((x) => (x[k] ? [x[k]] : []))).flat();
}
await Promise.all(clones.map(async (clone, i) => {
  while (queue.length && Date.now() < DEADLINE) {
    const [file, pairs, extra] = queue.shift();
    const t = Date.now();
    await doFile(clone, file, pairs, extra);
    console.log(`worker ${i}: ${path.basename(file)} ${Math.round((Date.now() - t) / 1000)}s`);
  }
}));
console.log("done");
