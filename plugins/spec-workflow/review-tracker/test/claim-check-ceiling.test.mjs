import assert from "node:assert/strict";
import test from "node:test";
import { claimCheckProblem } from "../server/orbstack.mjs";

test("the configured ceiling bounds claim requests without changing their default", () => {
  const command = { claim: "AC-1", service: "web", argv: ["node", "--test"], expected: "checked", observation: "candidate tested" };
  assert.equal(claimCheckProblem(command, 3600), null);
  assert.equal(claimCheckProblem({ ...command, timeout_sec: 3600 }, 3600), null);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 3601 }, 3600), /3600/);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 601 }), /600/);
  assert.match(claimCheckProblem({ ...command, timeout_sec: 0 }, 3600), /3600/);
});

test("preflight measures mapped commands and refuses a missing container tool", async (t) => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { installFakeDocker, makeRepo, tmpRoot } = await import("./helpers/realign.mjs");
  const { runEnvironmentPreflight } = await import("../server/env-preflight.mjs");
  const root = tmpRoot("rt-verification-preflight-");
  const originalPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = originalPath;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const stateDir = path.join(root, "state");
  const docker = installFakeDocker(root, { exec: [
    { when: "node --test checks.mjs", status: 1, stdout: "# tests 1\n# pass 0\n# fail 1\n" },
    { when: "make check", status: 127, stderr: "make: command not found\n" },
  ] });
  const repo = makeRepo(root, "fixture", { stateDir });
  const definition = (argv) => ({ service: "web", argv, expected: "check complete", observation: "check ran", timeout_sec: 700 });
  const result = await runEnvironmentPreflight({
    repos: { repo }, stateDir, pathEnv: process.env.PATH, claimCeiling: 3600,
    verification: [
      { cmd: "node --test checks.mjs", definition: definition(["node", "--test", "checks.mjs"]) },
      { cmd: "make check", definition: definition(["make", "check"]) },
    ],
  });
  assert.equal(result.ok, false);
  const [baseline, missing] = result.environment.filter(({ kind }) => kind === "verification");
  assert.equal(baseline.ok, true);
  assert.match(baseline.detail, /assertion failed on the base/);
  assert.equal(baseline.timeout_sec, 700);
  assert.equal(Number.isInteger(baseline.duration_ms), true);
  assert.equal(missing.exit, 127);
  assert.equal(missing.ok, false);
  assert.match(missing.detail, /tool or script cannot run/);
  assert.ok(docker.calls().some(({ sub }) => sub === "down"));
});
