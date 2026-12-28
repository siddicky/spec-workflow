// A small real repository and keys for the attested-receipt and base-binding tests. A passes `sh test.sh`, B fails it;
// both branch from the `integ` branch's commit.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stateFor } from "./aigov.mjs";
import * as AG from "../../server/aigov.mjs";

export const RUNNER = fileURLToPath(new URL("../../server/attested-runner.mjs", import.meta.url));
export const COMMAND = "sh test.sh";

export function git(repo, ...args) {
  const r = spawnSync("git", ["-C", repo, "-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

export function keyPair(dir, name) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519", { privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const files = { key: path.join(dir, `${name}.pem`), pub: path.join(dir, `${name}.pub.pem`) };
  fs.writeFileSync(files.key, privateKey, { mode: 0o600 });
  fs.writeFileSync(files.pub, publicKey);
  return files;
}

export function makeFixture(dir) {
  const repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "integ");
  const commit = (message, files) => {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), text);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", message);
    return git(repo, "rev-parse", "HEAD");
  };
  const base = commit("base", { "test.sh": 'test "$(cat value)" = good\n', value: "unset\n" });
  git(repo, "checkout", "-q", "-b", "a");
  const a = commit("a", { value: "good\n" });
  git(repo, "checkout", "-q", "-b", "b", base);
  const b = commit("b", { value: "bad\n" });
  const trusted = keyPair(dir, "trusted");
  const receipts = path.join(dir, "receipts");
  const settings = { REVIEW_TRACKER_AIGOV_ATTEST_PUBLIC_KEY: trusted.pub, REVIEW_TRACKER_AIGOV_ATTEST_DIR: receipts, REVIEW_TRACKER_AIGOV_TEST_COMMAND: COMMAND };

  // the real CLI -> {status, file}
  const attest = (commitId, { runId, taskId = "T-1", key = trusted.key, command = COMMAND, extraEnv = {} }) => {
    const r = spawnSync(process.execPath, [RUNNER, "--repo", repo, "--commit", commitId, "--command", command, "--run", runId, "--task", taskId, "--out", receipts], { encoding: "utf8", env: { ...process.env, ...extraEnv, REVIEW_TRACKER_AIGOV_ATTEST_KEY: key } });
    return { status: r.status, file: r.stdout.trim(), err: r.stderr };
  };
  // tracker state saying `tested` passed, with the target branch noted as the tracker notes it
  const state = (runId, tested, env = {}) => {
    const s = { ...stateFor({ runId, tested }), repo, integration_branch: "integ" };
    AG.recordBases(s, env);
    return s;
  };
  return { repo, base, a, b, trusted, receipts, settings, attest, state, commit };
}

export const ON = { REVIEW_TRACKER_AIGOV_REQUIRE_ATTESTED: "1", REVIEW_TRACKER_AIGOV_REQUIRE_CURRENT_BASE: "1" };
