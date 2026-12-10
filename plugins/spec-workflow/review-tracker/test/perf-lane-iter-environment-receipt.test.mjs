// environmentReceipt reuses its answer while nothing it fingerprints changed, and reads again when anything did.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { environmentReceipt, receiptStats } from "../bin/check-delta.mjs";

function repo(t) {
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "rt-perf-receipt-"));
  t.after(() => fs.rmSync(wt, { recursive: true, force: true }));
  const git = (...a) => execFileSync("git", ["-C", wt, ...a], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "f@localhost");
  git("config", "user.name", "F");
  fs.mkdirSync(path.join(wt, "app"));
  fs.writeFileSync(path.join(wt, "package.json"), '{"name":"root"}\n');
  fs.writeFileSync(path.join(wt, "package-lock.json"), "{}\n");
  fs.writeFileSync(path.join(wt, "app/package.json"), '{"name":"app"}\n');
  git("add", "-A");
  git("commit", "-qm", "base");
  return { wt, git };
}
const measure = (fn) => {
  const before = { ...receiptStats };
  const value = fn();
  return { value, computed: receiptStats.computed - before.computed, reused: receiptStats.reused - before.reused, listed: receiptStats.listed - before.listed };
};

test("a repeat receipt is reused, with the same value and its own copy", (t) => {
  const { wt } = repo(t);
  const first = measure(() => environmentReceipt(wt, process.env.PATH, ["npm ci"]));
  assert.deepEqual([first.computed, first.reused, first.listed], [1, 0, 1]);
  const second = measure(() => environmentReceipt(wt, process.env.PATH, ["npm ci"]));
  assert.deepEqual([second.computed, second.reused, second.listed], [0, 1, 0]);
  assert.deepEqual(second.value, first.value);
  second.value.dependencies["package.json"] = "mutated";
  assert.deepEqual(environmentReceipt(wt, process.env.PATH, ["npm ci"]), first.value);
  // another setup list or PATH is another receipt
  assert.equal(measure(() => environmentReceipt(wt, process.env.PATH, ["npm i"])).computed, 1);
  assert.equal(measure(() => environmentReceipt(wt, "/nonexistent", ["npm ci"])).computed, 1);
});

test("a changed lockfile, install receipt, manifest or tracked list is read again", (t) => {
  const { wt, git } = repo(t);
  const setup = [];
  const base = environmentReceipt(wt, process.env.PATH, setup);
  // a check that rewrites a lockfile
  fs.writeFileSync(path.join(wt, "package-lock.json"), '{"lockfileVersion":3}\n');
  let m = measure(() => environmentReceipt(wt, process.env.PATH, setup));
  assert.equal(m.computed, 1);
  assert.notEqual(m.value.dependencies["package-lock.json"], base.dependencies["package-lock.json"]);
  assert.notEqual(m.value.fingerprint, base.fingerprint);
  assert.equal(m.value.toolchain_fingerprint, base.toolchain_fingerprint);
  // a check that installs: the receipt npm leaves beside a tracked package.json
  fs.mkdirSync(path.join(wt, "app/node_modules"), { recursive: true });
  fs.writeFileSync(path.join(wt, "app/node_modules/.package-lock.json"), "{}\n");
  m = measure(() => environmentReceipt(wt, process.env.PATH, setup));
  assert.equal(m.computed, 1);
  assert.notEqual(m.value.dependencies["app/node_modules/.package-lock.json"], null);
  fs.writeFileSync(path.join(wt, "app/node_modules/.package-lock.json"), '{"packages":{}}\n');
  assert.equal(measure(() => environmentReceipt(wt, process.env.PATH, setup)).computed, 1);
  // an untracked manifest enters the receipt once it is added to the index
  fs.writeFileSync(path.join(wt, "app/requirements.txt"), "x\n");
  assert.equal(measure(() => environmentReceipt(wt, process.env.PATH, setup)).value.dependencies["app/requirements.txt"], undefined);
  git("add", "app/requirements.txt");
  m = measure(() => environmentReceipt(wt, process.env.PATH, setup));
  assert.equal(m.listed, 1);
  assert.notEqual(m.value.dependencies["app/requirements.txt"], undefined);
  // a tool-version file at the root
  fs.writeFileSync(path.join(wt, ".node-version"), "22\n");
  m = measure(() => environmentReceipt(wt, process.env.PATH, setup));
  assert.equal(m.computed, 1);
  assert.notEqual(m.value.toolchain_fingerprint, base.toolchain_fingerprint);
  // and the next call with nothing changed is a reuse again
  assert.equal(measure(() => environmentReceipt(wt, process.env.PATH, setup)).reused, 1);
});
