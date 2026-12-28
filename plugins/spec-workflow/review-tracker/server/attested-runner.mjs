#!/usr/bin/env node
// Attested test runs for aigov.mjs: the runner makes its own checkout of exactly one commit, runs the test command
// there, and signs what happened with an ed25519 key. aigov.mjs verifies that receipt instead of believing the harness.
// NOT isolation: the command (code from the commit) runs as the same user as the runner, so it, or any other process
// of that user that can read the key file, can sign any receipt it likes.
//
//   node attested-runner.mjs --repo <path> --commit <full id> --command '<test command>' --run <run id>
//        --task <task id> --out <receipt folder> [--key <ed25519 private key PEM>] [--timeout-ms <n>]
//   --key defaults to REVIEW_TRACKER_AIGOV_ATTEST_KEY. Exit 0: the command passed; 1: it failed (the receipt says so);
//   2: no receipt was written.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TYPE = "specflow-attested-run/1";
export const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
export const receiptName = (runId, taskId, commit) => `${runId}.${taskId}.${commit}.json`;

// git with no user or system config and no replace refs, and nothing inherited that points it at another repository
export function cleanGit(repo, args) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1" } });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.error?.message ?? "").trim() };
}

const within = (dir, file) => !path.relative(dir, file).startsWith("..");

function runCommand(command, cwd, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    // its own process group, so nothing it left running survives it; its output goes to stderr
    const child = spawn("sh", ["-c", command], { cwd, env, stdio: ["ignore", 2, 2], detached: true });
    const killGroup = () => { try { process.kill(-child.pid, "SIGKILL"); } catch {} };
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeoutMs);
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      killGroup();
      resolve(timedOut ? 124 : code ?? 128 + (os.constants.signals[signal] ?? 0));
    });
  });
}

export async function attestedRun({ repo, commit, command, runId, taskId, keyFile, outDir, timeoutMs = 600000 }) {
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(commit ?? "")) throw new Error("--commit must be a full commit id");
  if (![runId, taskId].every((id) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(id ?? ""))) throw new Error("--run and --task must be plain ids");
  if (!command || !repo || !keyFile || !outDir) throw new Error("--repo, --command, --out and a key are required");
  const source = fs.realpathSync(repo);
  if (within(source, fs.realpathSync(keyFile))) throw new Error("the signing key must be outside the repository");
  const key = crypto.createPrivateKey(fs.readFileSync(keyFile));
  if (key.asymmetricKeyType !== "ed25519") throw new Error("the signing key must be an ed25519 key");
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, receiptName(runId, taskId, commit));
  fs.rmSync(file, { force: true }); // a run that dies leaves no older receipt behind
  const box = fs.mkdtempSync(path.join(os.tmpdir(), "rt-attest-"));
  try {
    const [tree, home, tmp] = ["tree", "home", "tmp"].map((name) => path.join(box, name));
    for (const dir of [tree, home, tmp]) fs.mkdirSync(dir);
    const git = (...args) => {
      const r = cleanGit(tree, args);
      if (!r.ok) throw new Error(`git ${args[0]} failed: ${r.err}`);
      return r.out;
    };
    // a fetch, not a copy of the object folder: git re-hashes what arrives
    git("init", "-q", "--template=");
    git("fetch", "-q", "--no-tags", source, commit);
    git("checkout", "-q", "--detach", commit);
    if (git("rev-parse", "HEAD") !== commit || git("status", "--porcelain", "--untracked-files=all")) throw new Error("the checkout is not a clean copy of the commit");
    const body = { type: TYPE, run_id: runId, task_id: taskId, commit, tree: git("rev-parse", `${commit}^{tree}`), command_sha256: sha256(command), started_at: new Date().toISOString() };
    // a minimal environment: neither the key nor where it is
    body.exit_code = await runCommand(command, tree, { PATH: process.env.PATH, HOME: home, TMPDIR: tmp, LANG: "C.UTF-8" }, timeoutMs);
    body.ended_at = new Date().toISOString();
    const payload = JSON.stringify(body);
    fs.writeFileSync(file, JSON.stringify({ payload, signature: crypto.sign(null, Buffer.from(payload), key).toString("base64") }) + "\n");
    return { file, exit_code: body.exit_code };
  } finally {
    fs.rmSync(box, { recursive: true, force: true });
  }
}

// Is `file` a signed receipt of a passing run of `command` on this commit and tree, for this run and task?
// `commit`, `tree` and `command` are the verifier's own, never the receipt's. -> {receipt, sha256} or {reason}
export function verifyReceipt({ file, publicKeyFile, runId, taskId, commit, tree, command }) {
  let raw, envelope, key;
  try { raw = fs.readFileSync(file, "utf8"); envelope = JSON.parse(raw); } catch { return { reason: "no readable attested receipt for this task and commit" }; }
  try {
    key = crypto.createPublicKey(fs.readFileSync(publicKeyFile));
    if (key.asymmetricKeyType !== "ed25519") throw new Error("not ed25519");
  } catch { return { reason: "the attestation public key cannot be read as an ed25519 key" }; }
  let receipt;
  try {
    if (!crypto.verify(null, Buffer.from(envelope.payload), key, Buffer.from(envelope.signature, "base64"))) return { reason: "the receipt's signature does not verify" };
    receipt = JSON.parse(envelope.payload);
  } catch { return { reason: "the receipt's signature does not verify" }; }
  const expected = { type: TYPE, run_id: runId, task_id: taskId, commit, tree, command_sha256: sha256(command) };
  const wrong = Object.keys(expected).filter((k) => receipt[k] !== expected[k]);
  if (wrong.length) return { reason: `the receipt is for something else (${wrong.join(", ")} differ)` };
  if (receipt.exit_code !== 0) return { reason: `the attested test run exited ${receipt.exit_code}` };
  return { receipt, sha256: sha256(raw) };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = {};
  for (let i = 2; i < process.argv.length; i += 2) args[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
  try {
    const done = await attestedRun({ repo: args.repo, commit: args.commit, command: args.command, runId: args.run, taskId: args.task, outDir: args.out, keyFile: args.key ?? process.env.REVIEW_TRACKER_AIGOV_ATTEST_KEY, ...(args["timeout-ms"] ? { timeoutMs: Number(args["timeout-ms"]) } : {}) });
    console.log(done.file);
    process.exitCode = done.exit_code === 0 ? 0 : 1;
  } catch (err) {
    console.error(`attested-runner: ${err.message}`);
    process.exitCode = 2;
  }
}
