// The live smoke script's refusal and partial-failure paths (plan step 10, AC-19), without real Docker: the script
// itself under a PATH with no docker and under a stub docker that fails the deployment, the scenario runner over the
// fake docker of test/fixtures/fake-docker, and the transcript verifier against the receipts that run recorded.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deploymentStore } from "../server/orbstack.mjs";
import { FAKE_DOCKER, installFakeDocker, tmpRoot } from "./helpers/realign.mjs";
import { runLive, verifyLiveReceipt } from "./verification-live.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "verification-live.sh");
const HARNESS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "rt-verification-live-harness-"));
process.on("exit", () => fs.rmSync(HARNESS_DIR, { recursive: true, force: true }));
const harnessGit = (args) => execFileSync("git", ["-C", HARNESS_DIR, "-c", "user.name=harness", "-c", "user.email=harness@localhost", ...args], { encoding: "utf8" }).trim();
harnessGit(["init", "-q"]);
harnessGit(["commit", "-q", "--allow-empty", "-m", "harness"]);
const HARNESS = harnessGit(["rev-parse", "HEAD"]);
const RED_ON_BASE = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.\nFound 1 error.\n";
const NOT_A_REPO = "fatal: not a git repository (or any of the parent directories): .git\n";
// the fixture's two-commit list, hashed here as the container's `sha256sum` of the mounted list would
const LIST_HASH = crypto.createHash("sha256").update("README.md\nsrc/a.ts\n").digest("hex");
const okLines = (text) => text.split("\n").filter((l) => /\bok\b/.test(l));

function liveRules(evidenceStdout) {
  return { exec: [
    { when: "TS2590", status: 2, stdout: RED_ON_BASE },
    { when: "web git diff", status: 128, stderr: NOT_A_REPO },
    { when: "SPEC_RALPH_CHANGED_FILES", status: 0, stdout: evidenceStdout },
  ] };
}

async function liveRun(t, control, wrap = (store) => store, harnessDir = HARNESS_DIR) {
  const root = tmpRoot("rt-verification-live-");
  const pathBefore = process.env.PATH;
  t.after(() => {
    process.env.PATH = pathBefore;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const dock = installFakeDocker(root, control);
  const stateDir = path.join(root, "state");
  const workDir = path.join(root, "work");
  fs.mkdirSync(workDir, { recursive: true });
  const real = deploymentStore(stateDir);
  const lines = [];
  const code = await runLive({ store: wrap(real), stateDir, workDir, harnessDir, print: (l) => lines.push(l) });
  return { code, lines, text: lines.join("\n") + "\n", store: real, stateDir, dock };
}

test("P-19.1 with no docker on PATH the script exits 2, says docker is unavailable and prints no ok line", () => {
  const root = tmpRoot("rt-verification-live-nodocker-");
  try {
    const empty = path.join(root, "empty");
    fs.mkdirSync(empty);
    const ran = spawnSync("/bin/zsh", ["-f", SCRIPT], { encoding: "utf8", env: { PATH: empty, HOME: empty, ZDOTDIR: empty, TMPDIR: root } });
    assert.equal(ran.status, 2, ran.stdout + ran.stderr);
    assert.equal(ran.stdout, "LIVE blocked: docker unavailable\n");
    assert.deepEqual(okLines(ran.stdout + ran.stderr), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("P-19.2 a docker that answers `docker info` but fails the deployment makes the script exit 1 with no summary", () => {
  const root = tmpRoot("rt-verification-live-deployfail-");
  try {
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    fs.copyFileSync(FAKE_DOCKER, path.join(bin, "fake-docker"));
    fs.chmodSync(path.join(bin, "fake-docker"), 0o755);
    fs.writeFileSync(path.join(bin, "control.json"), JSON.stringify({ fail: { up: { status: 1, stderr: "image build failed\n" } } }));
    fs.writeFileSync(path.join(bin, "docker"), '#!/bin/sh\n[ "$1" = info ] && exit 0\nexec "$(dirname "$0")/fake-docker" "$@"\n', { mode: 0o755 });
    const home = path.join(root, "home");
    fs.mkdirSync(home);
    const env = { PATH: [bin, path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter), HOME: home, ZDOTDIR: home, TMPDIR: root };
    const ran = spawnSync("/bin/zsh", ["-f", SCRIPT], { encoding: "utf8", env, timeout: 120000 });
    assert.equal(ran.status, 1, ran.stdout + ran.stderr);
    const lines = ran.stdout.split("\n");
    assert.match(lines[0], /^LIVE run i-[0-9a-f-]{36} \S+/);
    assert.match(lines[1], /^LIVE fixture [0-9a-f]{40}$/);
    assert.ok(lines.some((l) => /^LIVE deploy failed: .*image build failed/.test(l)), ran.stdout);
    assert.equal(lines.some((l) => l.startsWith("LIVE summary")), false, ran.stdout);
    assert.deepEqual(okLines(ran.stdout), []);
    const calls = fs.readFileSync(path.join(bin, "calls.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(calls.some((c) => c.sub === "up"), "the deployment was attempted");
    assert.equal(calls.some((c) => c.sub === "exec"), false, "no scenario ran without a deployment");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("P-19.3 a scenario whose receipt is not as expected gets no ok line and no summary; the others still print theirs", async (t) => {
  const wrongHash = await liveRun(t, liveRules(`changed-files ${"0".repeat(64)}; git dir absent\n`));
  assert.equal(wrongHash.code, 1, wrongHash.text);
  assert.match(wrongHash.text, /^LIVE compiler ok E-[0-9a-f]{32}$/m);
  assert.match(wrongHash.text, /^LIVE git ok E-[0-9a-f]{32}$/m);
  assert.doesNotMatch(wrongHash.text, /^LIVE evidence ok/m);
  assert.match(wrongHash.text, /^LIVE evidence failed: E-[0-9a-f]{32} blocked \(expected assertion output absent\)$/m);
  assert.doesNotMatch(wrongHash.text, /^LIVE summary/m);
  const evidenceCall = wrongHash.dock.calls().find((c) => c.sub === "exec" && c.argv.join(" ").includes("SPEC_RALPH_CHANGED_FILES"));
  assert.equal(evidenceCall.mounted.SPEC_RALPH_CHANGED_FILES, "README.md\nsrc/a.ts\n");

  const probes = [];
  const blockedCompiler = await liveRun(t, liveRules(`changed-files ${LIST_HASH}; git dir absent\n`), (store) => ({
    ...store,
    probe: async (...args) => {
      const result = await store.probe(...args);
      probes.push(result);
      return result;
    },
    check: (run, params, ceiling) => store.check(run, params.claim === "live-compiler" ? { ...params, strategy: "absolute" } : params, ceiling),
  }));
  assert.equal(blockedCompiler.code, 1, blockedCompiler.text);
  assert.equal(probes.length, 1);
  assert.equal(probes[0].disposition, "baseline-captured");
  assert.doesNotMatch(blockedCompiler.text, /^LIVE compiler ok/m);
  assert.match(blockedCompiler.text, /^LIVE compiler failed: E-[0-9a-f]{32} blocked \(check failed \(exit 2\)\)$/m);
  assert.match(blockedCompiler.text, /^LIVE git ok E-[0-9a-f]{32}$/m);
  assert.match(blockedCompiler.text, /^LIVE evidence ok E-[0-9a-f]{32}$/m);
  assert.doesNotMatch(blockedCompiler.text, /^LIVE summary/m);

  const notARepo = tmpRoot("rt-verification-live-noharness-");
  t.after(() => fs.rmSync(notARepo, { recursive: true, force: true }));
  const noHarness = await liveRun(t, liveRules(`changed-files ${LIST_HASH}; git dir absent\n`), undefined, notARepo);
  assert.equal(noHarness.code, 1, noHarness.text);
  assert.match(noHarness.text, /^LIVE evidence ok E-[0-9a-f]{32}$/m);
  assert.match(noHarness.text, /^LIVE harness unavailable: /m);
  assert.doesNotMatch(noHarness.text, /^LIVE harness [0-9a-f]{40}$/m);
  assert.doesNotMatch(noHarness.text, /^LIVE summary/m);
});

test("P-19.4 verifyLiveReceipt accepts only a transcript bound to the integration head, its run, fixture and scenario receipts", async (t) => {
  const live = await liveRun(t, liveRules(`changed-files ${LIST_HASH}; git dir absent\n`));
  assert.equal(live.code, 0, live.text);
  const { text, store, stateDir } = live;
  const run = /^LIVE run (\S+) /m.exec(text)[1];
  assert.equal(/^LIVE run \S+ (.+)$/m.exec(text)[1], stateDir);
  const ids = Object.fromEntries(["compiler", "git", "evidence"].map((id) => [id, new RegExp(`^LIVE ${id} ok (E-[0-9a-f]{32})$`, "m").exec(text)[1]]));
  assert.match(text, new RegExp(`^LIVE harness ${HARNESS}$`, "m"));
  assert.match(text, /\nLIVE summary: 3 of 3 scenarios passed\n$/);

  assert.deepEqual(verifyLiveReceipt(text, HARNESS, store), { ok: true, reasons: [] });
  const transcript = path.join(stateDir, "live.txt");
  fs.writeFileSync(transcript, text);
  const cli = (head) => spawnSync(process.execPath, [path.join(HERE, "verification-live.mjs"), "--verify", transcript, head], { encoding: "utf8" });
  const accepted = cli(HARNESS);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.equal(accepted.stdout, "LIVE verify: accepted\n");
  const stale = cli("f".repeat(40));
  assert.equal(stale.status, 1, stale.stdout + stale.stderr);
  assert.match(stale.stdout, /^LIVE verify rejected: stale harness/m);

  const rejected = (transcript, pattern, head = HARNESS) => {
    const verdict = verifyLiveReceipt(transcript, head, store);
    assert.equal(verdict.ok, false, transcript);
    assert.ok(verdict.reasons.some((r) => pattern.test(r)), `${pattern} not in ${JSON.stringify(verdict.reasons)}`);
  };
  const without = (prefix) => text.split("\n").filter((l) => !l.startsWith(prefix)).join("\n");
  const copyReceipt = (from, change, intoRun = run) => {
    const receipt = store.evidence(run, from);
    const id = "E-" + crypto.randomBytes(16).toString("hex");
    const dir = path.join(stateDir, "orbstack", intoRun);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ ...receipt, evidence_id: id, run_id: intoRun, ...change(receipt) }));
    return id;
  };
  const swap = (from, to) => text.replace(from, to);

  rejected(text, /stale harness/, "f".repeat(40));
  rejected(without("LIVE harness"), /missing LIVE harness line/);
  rejected(without("LIVE run"), /missing LIVE run line/);
  rejected(without("LIVE fixture"), /missing LIVE fixture line/);
  rejected(text.replace(run, "i-00000000-0000-4000-8000-000000000000"), /is not in the store/);

  const otherHead = copyReceipt(ids.evidence, (r) => ({ source: { ...r.source, heads: { ".": "b".repeat(40) } } }));
  rejected(swap(ids.evidence, otherHead), /evidence: receipt .* source head b{40} is not the fixture head/);

  const otherArgv = copyReceipt(ids.compiler, (r) => ({ argv: [...r.argv.slice(0, -1), "echo 'Found 1 error.'"] }));
  rejected(swap(ids.compiler, otherArgv), /compiler: receipt .* argv differs from the scenario's/);
  const otherExpected = copyReceipt(ids.evidence, () => ({ expected: `changed-files ${"0".repeat(64)}; git dir absent` }));
  rejected(swap(ids.evidence, otherExpected), /evidence: receipt .* expected line differs from the scenario's/);

  const foreignRun = "i-11111111-2222-4333-8444-555555555555";
  const foreign = copyReceipt(ids.git, () => ({}), foreignRun);
  rejected(swap(ids.git, foreign), new RegExp(`git: receipt ${foreign} is from another run \\(${foreignRun}\\)`));

  const swapped = text.replace(`LIVE compiler ok ${ids.compiler}`, "COMPILER").replace(`LIVE evidence ok ${ids.evidence}`, `LIVE evidence ok ${ids.compiler}`).replace("COMPILER", `LIVE compiler ok ${ids.evidence}`);
  rejected(swapped, /compiler: receipt .* has claim live-evidence, not live-compiler/);
  rejected(swapped, /evidence: receipt .* has claim live-compiler, not live-evidence/);

  const blocked = copyReceipt(ids.evidence, () => ({ outcome: "blocked", reason: "expected assertion output absent" }));
  rejected(swap(ids.evidence, blocked), /evidence: receipt .* outcome is blocked, not verified/);
  const absent = "E-" + "0".repeat(32);
  rejected(swap(ids.git, absent), new RegExp(`git: receipt ${absent} is absent from run ${run}`));
});
