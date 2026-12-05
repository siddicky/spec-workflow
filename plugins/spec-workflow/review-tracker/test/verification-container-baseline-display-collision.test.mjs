import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const run = "i-3c0e7a2b-41de-4425-a399-075f93b6c750";
const id = "a".repeat(32);
const state = "/review-memory";
const definition = { service: "web", expected: "AC-1: holds", observation: "fixture" };

function mockDeployment(t, environment, execute) {
  const dir = path.join(state, "orbstack", run, id);
  const files = new Map([
    [path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", project: "fixture" })],
    [path.join(dir, "compose.json"), JSON.stringify({ services: { web: { environment } } })],
  ]);
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", (file, ...args) => files.has(file) ? files.get(file) : readFile(file, ...args));
  t.mock.method(fs, "mkdtempSync", () => path.join(state, "tmp"));
  t.mock.method(fs, "chmodSync", () => {});
  t.mock.method(fs, "rmSync", () => {});
  t.mock.method(fs, "writeFileSync", (file, contents) => files.set(file, contents));
  t.mock.method(fs, "renameSync", (from, to) => {
    files.set(to, files.get(from));
    files.delete(from);
  });

  const execFile = childProcess.execFile;
  const fakeExec = () => {};
  fakeExec[promisify.custom] = async (_file, args) => {
    if (args.includes("ps")) return { stdout: '[{"ID":"web-1","Service":"web","State":"running"}]', stderr: "" };
    if (args.includes("inspect")) return { stdout: "sha256:fixture", stderr: "" };
    assert.ok(args.includes("exec"));
    return execute(args.at(-1));
  };
  childProcess.execFile = fakeExec;
  syncBuiltinESMExports();
  t.after(() => {
    childProcess.execFile = execFile;
    syncBuiltinESMExports();
  });
}

test("two claims with identical redacted signatures retain their own baselines", async (t) => {
  mockDeployment(t, {}, (name) => {
    const errors = {
      "alpha.mjs": "src/alpha.ts(3,7): error TS2304: Cannot find name 'passwordField'.",
      "bravo.mjs": "src/bravo.ts(3,7): error TS2304: Cannot find name 'tokenExpiry'.",
    };
    assert.ok(Object.hasOwn(errors, name));
    throw Object.assign(new Error("command failed"), { code: 2, stdout: errors[name] + "\n", stderr: "" });
  });
  const { baselineDigest, deploymentStore } = await import("../server/orbstack.mjs");
  const capture = deploymentStore(state);
  const claimFor = (name) => name === "alpha.mjs" ? "AC-1" : "AC-2";
  const baselineFor = async (name) => {
    const probe = await capture.probe(run, id, { ...definition, argv: ["node", name] }, 600);
    assert.equal(probe.disposition, "baseline-captured");
    assert.deepEqual(probe.sigs, ["[redacted line]"]);
    const fields = { claim: claimFor(name), base_commit: "b".repeat(40), sigs: probe.sigs,
      capped: probe.capped, truncated: probe.truncated, environment: probe.environment, comparator: 1 };
    return { ...fields, digest: baselineDigest(fields) };
  };
  const replay = (store, name, baseline) => store.check(run, {
    ...definition, deployment_id: id, claim: claimFor(name), argv: ["node", name],
    lifecycle: true, strategy: "baseline-delta", baseline,
  }, 600);

  const alpha = await baselineFor("alpha.mjs");
  const before = await replay(capture, "alpha.mjs", alpha);
  assert.equal(before.outcome, "verified", before.reason);
  const bravo = await baselineFor("bravo.mjs");

  const reloaded = deploymentStore(state);
  const first = await replay(reloaded, "alpha.mjs", alpha);
  const second = await replay(reloaded, "bravo.mjs", bravo);
  assert.deepEqual([first.outcome, second.outcome], ["verified", "verified"]);
});
