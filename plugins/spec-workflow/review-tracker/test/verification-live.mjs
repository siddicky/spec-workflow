#!/usr/bin/env node
// The real-container smoke run behind verification-live.sh (kept out of run-all.sh: it needs real Docker).
//
//   node test/verification-live.mjs                                     deploy the fixture repo and run the three scenarios
//   node test/verification-live.mjs --verify <transcript> <head>        check a kept transcript against its store's receipts
//
// The run deploys a throwaway two-commit git repo (a tiny Node image) through the deployment store and records each
// scenario as a revision-bound receipt with claim `live-<id>`. It prints, in order: `LIVE run <run-id> <state-dir>` (the
// state dir is kept), `LIVE fixture <head>`, `LIVE <id> ok <E-id>` for each scenario whose receipt has the expected
// outcome, `LIVE harness <sha>` and, only when all three passed, `LIVE summary: 3 of 3 scenarios passed`. Exit 0 only then.
// The harness checkout's HEAD is read before anything is deployed and again after cleanup: an unreadable HEAD prints
// `LIVE harness unavailable: ...`, uncommitted changes to tracked files print `LIVE harness dirty: <path>` (both before
// deploying), and a HEAD that changed during the run prints `LIVE harness moved: <start> -> <end>` instead of the harness
// line; each exits 1.
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { baselineDigest, deploymentStore, GIT_ABSENT_REASON, runtimeRunId } from "../server/orbstack.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVICE = "web";
const TIMEOUT_SEC = 300;

export const TS2590 = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.";
export const S0 = ["Found <n> error.", "compiler:src/a.ts:TS2590:Expression produces a union type that is too complex to represent."];

const BASE_FILES = {
  "Dockerfile": "FROM node:22-alpine\nWORKDIR /app\nCOPY . .\nCMD [\"node\", \"-e\", \"setInterval(() => {}, 1e9)\"]\n",
  "compose.yaml": "services:\n  web:\n    build: .\n",
  "README.md": "verification-live fixture: base\n",
};
const HEAD_FILES = {
  "README.md": "verification-live fixture: head\n",
  "src/a.ts": "export type Big = string;\n",
};
export const FIXTURE_CHANGED_FILES = ["README.md", "src/a.ts"];

export const listHash = (paths) => crypto.createHash("sha256").update([...new Set(paths)].sort().map((p) => `${p}\n`).join("")).digest("hex");

const EVIDENCE_SCRIPT = 'printf "changed-files %s; %s\\n" "$(sha256sum < "$SPEC_RALPH_CHANGED_FILES" | cut -d " " -f 1)" "$(if test -e .git; then echo git dir present; else echo git dir absent; fi)"';

// -> {compiler, git, evidence}: each scenario's claim, argv, expected line and the outcome and reason its receipt must have
export function scenarios(changedListHash = listHash(FIXTURE_CHANGED_FILES)) {
  return {
    compiler: {
      claim: "live-compiler", argv: ["sh", "-c", `printf '%s\\n' '${TS2590}' 'Found 1 error.'; exit 2`],
      expected: "Found 1 error.", observation: "tsc red on the base, judged against its own probe baseline",
      outcome: "verified", reason: "pre-existing failures only",
    },
    git: {
      claim: "live-git", argv: ["git", "diff"], expected: "git diff ran",
      observation: "a check that needs repository history", outcome: "blocked", reason: GIT_ABSENT_REASON,
    },
    evidence: {
      claim: "live-evidence", argv: ["sh", "-c", EVIDENCE_SCRIPT], expected: `changed-files ${changedListHash}; git dir absent`,
      observation: "the tracker-supplied changed-file list and the absent git dir", outcome: "verified", reason: undefined,
    },
  };
}
const ORDER = ["compiler", "git", "evidence"];

const git = (dir, args) => execFileSync("git", ["-C", dir, "-c", "user.name=verification-live", "-c", "user.email=live@localhost",
  "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const firstLine = (err) => String(err.stderr || err.message).trim().split("\n")[0];

function writeFiles(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

// -> {dir, base, head, changed}: a git repo with a base and a head commit
export function makeFixture(root) {
  const dir = path.join(root, "fixture");
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  writeFiles(dir, BASE_FILES);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "base"]);
  const base = git(dir, ["rev-parse", "HEAD"]);
  writeFiles(dir, HEAD_FILES);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "head"]);
  const head = git(dir, ["rev-parse", "HEAD"]);
  const changed = git(dir, ["diff", "--name-only", base, head]).split("\n").filter(Boolean);
  return { dir, base, head, changed };
}

const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const check = (store, run, deployment, s, extra = {}) => store.check(run, {
  deployment_id: deployment, claim: s.claim, service: SERVICE, argv: s.argv, expected: s.expected, observation: s.observation,
  timeout_sec: TIMEOUT_SEC, lifecycle: true, ...extra,
}, TIMEOUT_SEC);
const expectedOutcome = (receipt, s) => receipt.outcome === s.outcome && receipt.reason === s.reason;
const describeReceipt = (r) => `${r.evidence_id} ${r.outcome}${r.reason ? ` (${r.reason})` : ""}`;

// -> {ok, receipt?, detail}
async function runScenario(id, s, { store, run, deployment, fixture }) {
  if (id === "compiler") {
    const probed = await store.probe(run, deployment, { service: SERVICE, argv: s.argv, expected: s.expected, observation: s.observation, timeout_sec: TIMEOUT_SEC }, TIMEOUT_SEC);
    if (probed.disposition !== "baseline-captured") return { ok: false, detail: `probe ${probed.disposition}: ${probed.detail}` };
    if (!sameList(probed.sigs, S0)) return { ok: false, detail: `probe signatures ${JSON.stringify(probed.sigs)}, expected S0` };
    const fields = { claim: s.claim, base_commit: fixture.head, sigs: probed.sigs, capped: probed.capped, truncated: probed.truncated,
      environment: probed.environment, comparator: probed.comparator };
    const receipt = await check(store, run, deployment, s, { strategy: "baseline-delta", baseline: { ...fields, digest: baselineDigest(fields) } });
    return { ok: expectedOutcome(receipt, s), receipt, detail: describeReceipt(receipt) };
  }
  const receipt = await check(store, run, deployment, s);
  return { ok: expectedOutcome(receipt, s), receipt, detail: describeReceipt(receipt) };
}

/**
 * Runs the live scenarios. `store` is a deploymentStore over `stateDir`; `print` gets each output line.
 * -> the exit code: 0 when all three scenarios passed, else 1
 */
export async function runLive({ store, stateDir, run = `i-${crypto.randomUUID()}`, workDir, harnessDir = HERE, print = console.log }) {
  let harness;
  try { harness = git(harnessDir, ["rev-parse", "HEAD"]); }
  catch (err) {
    print(`LIVE harness unavailable: ${firstLine(err)}`);
    return 1;
  }
  const dirty = execFileSync("git", ["-C", harnessDir, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\n").filter(Boolean);
  if (dirty.length) {
    print(`LIVE harness dirty: ${dirty[0].slice(3)}`);
    return 1;
  }
  print(`LIVE run ${run} ${stateDir}`);
  const fixture = makeFixture(workDir);
  print(`LIVE fixture ${fixture.head}`);
  const defined = scenarios(listHash(fixture.changed));
  let passed = 0, deployment = null;
  try {
    try {
      deployment = (await store.start(run, { key: "verification-live", repos: [{ dir: fixture.dir }] }, { changed_files: { ".": fixture.changed } })).deployment_id;
    } catch (err) {
      print(`LIVE deploy failed: ${err.message}`);
    }
    if (deployment) {
      for (const id of ORDER) {
        let result;
        try { result = await runScenario(id, defined[id], { store, run, deployment, fixture }); }
        catch (err) { result = { ok: false, detail: `error: ${err.message}` }; }
        if (result.ok) {
          passed += 1;
          print(`LIVE ${id} ok ${result.receipt.evidence_id}`);
        } else print(`LIVE ${id} failed: ${result.detail}`);
      }
    }
  } finally {
    if (deployment) {
      const failures = await store.cleanup(run).catch((err) => [{ error: err.message }]);
      for (const f of failures) print(`LIVE cleanup failed: ${f.deployment_id ?? ""} ${f.error}`);
    }
  }
  let harnessAfter;
  try { harnessAfter = git(harnessDir, ["rev-parse", "HEAD"]); }
  catch (err) {
    print(`LIVE harness unavailable: ${firstLine(err)}`);
    return 1;
  }
  if (harnessAfter !== harness) {
    print(`LIVE harness moved: ${harness} -> ${harnessAfter}`);
    return 1;
  }
  print(`LIVE harness ${harness}`);
  if (passed !== ORDER.length) return 1;
  print(`LIVE summary: ${passed} of ${ORDER.length} scenarios passed`);
  return 0;
}

const RUN_LINE = /^LIVE run (\S+) (.+)$/;
const otherRuns = (stateDir, run) => {
  try { return fs.readdirSync(path.join(stateDir, "orbstack")).filter((r) => r !== run && runtimeRunId.test(r)); }
  catch { return []; }
};

/**
 * Accepts a live transcript only when its harness line is `integrationHead`, its run line names a run in `store`, and
 * each scenario's E- id is a distinct receipt of that run with that scenario's claim, argv, expected line, outcome and
 * reason, and a source whose head is the fixture line's commit.
 * -> {ok, reasons: [string]}
 */
export function verifyLiveReceipt(output, integrationHead, store) {
  const lines = String(output ?? "").split(/\r?\n/);
  const reasons = [];
  const one = (pattern) => lines.map((l) => pattern.exec(l)).filter(Boolean);
  const runs = one(RUN_LINE), fixtures = one(/^LIVE fixture ([0-9a-f]{40})$/), harnesses = one(/^LIVE harness ([0-9a-f]{40})$/);
  if (runs.length !== 1) reasons.push(runs.length ? "more than one LIVE run line" : "missing LIVE run line");
  if (fixtures.length !== 1) reasons.push(fixtures.length ? "more than one LIVE fixture line" : "missing LIVE fixture line");
  if (harnesses.length !== 1) reasons.push(harnesses.length ? "more than one LIVE harness line" : "missing LIVE harness line");
  else if (harnesses[0][1] !== integrationHead) reasons.push(`stale harness: LIVE harness ${harnesses[0][1]} is not the integration head ${integrationHead}`);
  if (!lines.includes(`LIVE summary: ${ORDER.length} of ${ORDER.length} scenarios passed`)) reasons.push("missing LIVE summary line");
  const run = runs.length === 1 ? runs[0][1] : null;
  const fixtureHead = fixtures.length === 1 ? fixtures[0][1] : null;
  let known = false;
  if (run) {
    try { known = store.list(run).length > 0 || store.receipts(run).length > 0; } catch { known = false; }
    if (!known) reasons.push(`run ${run} is not in the store`);
  }
  const defined = scenarios();
  const seen = new Map();
  for (const id of ORDER) {
    const s = defined[id];
    const found = one(new RegExp(`^LIVE ${id} ok (E-[0-9a-f]{32})$`));
    if (found.length !== 1) { reasons.push(`${id}: ${found.length ? "more than one" : "no"} LIVE ${id} ok line`); continue; }
    const eid = found[0][1];
    if (seen.has(eid)) { reasons.push(`${id}: ${eid} is also the ${seen.get(eid)} receipt`); continue; }
    seen.set(eid, id);
    if (!known) continue;
    const receipt = store.evidence(run, eid);
    if (!receipt) {
      const owner = otherRuns(runs[0][2], run).find((other) => store.evidence(other, eid));
      reasons.push(owner ? `${id}: receipt ${eid} is from another run (${owner})` : `${id}: receipt ${eid} is absent from run ${run}`);
      continue;
    }
    if (receipt.run_id !== run) { reasons.push(`${id}: receipt ${eid} is from another run (${receipt.run_id})`); continue; }
    if (receipt.claim !== s.claim) reasons.push(`${id}: receipt ${eid} has claim ${receipt.claim}, not ${s.claim}`);
    if (!sameList(receipt.argv, s.argv)) reasons.push(`${id}: receipt ${eid} argv differs from the scenario's`);
    if (receipt.expected !== s.expected) reasons.push(`${id}: receipt ${eid} expected line differs from the scenario's`);
    if (receipt.outcome !== s.outcome) reasons.push(`${id}: receipt ${eid} outcome is ${receipt.outcome}, not ${s.outcome}`);
    if (receipt.reason !== s.reason) reasons.push(`${id}: receipt ${eid} reason is ${JSON.stringify(receipt.reason ?? null)}, not ${JSON.stringify(s.reason ?? null)}`);
    const heads = Object.values(receipt.source?.heads ?? {});
    if (fixtureHead && !(heads.length === 1 && heads[0] === fixtureHead)) reasons.push(`${id}: receipt ${eid} source head ${heads.join(",") || "none"} is not the fixture head ${fixtureHead}`);
  }
  return { ok: reasons.length === 0, reasons };
}

async function main(argv) {
  if (argv[0] === "--verify") {
    if (argv.length !== 3) {
      process.stderr.write("usage: verification-live.mjs --verify <transcript file> <integration head>\n");
      return 2;
    }
    const text = fs.readFileSync(argv[1], "utf8");
    const runLine = text.split(/\r?\n/).map((l) => RUN_LINE.exec(l)).find(Boolean);
    const store = deploymentStore(runLine ? runLine[2] : fs.mkdtempSync(path.join(os.tmpdir(), "verification-live-none-")));
    const verdict = verifyLiveReceipt(text, argv[2], store);
    for (const r of verdict.reasons) console.log(`LIVE verify rejected: ${r}`);
    if (verdict.ok) console.log("LIVE verify: accepted");
    return verdict.ok ? 0 : 1;
  }
  if (argv.length) {
    process.stderr.write("usage: verification-live.mjs [--verify <transcript file> <integration head>]\n");
    return 2;
  }
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "verification-live-state-"));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "verification-live-work-"));
  try {
    return await runLive({ store: deploymentStore(stateDir), stateDir, workDir });
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) process.exitCode = await main(process.argv.slice(2));
