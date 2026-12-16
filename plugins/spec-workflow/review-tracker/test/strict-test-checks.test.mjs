// Generated container checks of a Vitest runner pass only when tests ran and passed (AC-14 build i-8385e652, gate finding
// F-001: a `success:true` plus file-record count accepted `encore test <file> -t <no match>`, in which no test executed).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { parseDecomposableCheck, structuredCheckProblem, synthesizeCheckArgv, verifyVitestJsonReport } from "../server/runtime-proof-batch.mjs";

// A fake `encore` on PATH that writes REPORT_JSON to its --outputFile and exits RC; the synthesized argv runs for real in sh.
function harness(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "strict-checks-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  const fake = `#!/bin/sh\nfor a in "$@"; do case "$a" in --outputFile=*) out="\${a#--outputFile=}";; esac; done\nprintf '%s' "$REPORT_JSON" > "$out"\necho "fake runner output"\nexit \${RC:-0}\n`;
  for (const name of ["encore", "npx"]) { fs.writeFileSync(path.join(bin, name), fake); fs.chmodSync(path.join(bin, name), 0o755); }
  return (def, files, rc = 0) => {
    const argv = synthesizeCheckArgv({ cwd: root, expected: "AC-1 passed", ...def });
    const report = { success: rc === 0, testResults: files.map(([name, statuses]) => ({ name: path.join(root, name), status: "passed", assertionResults: statuses.map(([status, fullName = "t"]) => ({ status, fullName })) })) };
    const r = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REPORT_JSON: JSON.stringify(report), RC: String(rc) } });
    return { status: r.status, stdout: r.stdout, passed: r.status === 0 && r.stdout.split("\n").includes("AC-1 passed") };
  };
}

test("a synthesized Vitest check fails a run in which no test executed, a skipped test or a missing file", (t) => {
  const run = harness(t);
  const def = { runner: "encore-vitest", files: ["m/a.test.ts", "m/b.test.ts"] };
  assert.equal(run(def, [["m/a.test.ts", [["passed"], ["passed"]]], ["m/b.test.ts", [["passed"]]]]).passed, true);
  const noneRan = run(def, [["m/a.test.ts", [["skipped"], ["skipped"]]], ["m/b.test.ts", [["skipped"]]]]);
  assert.equal(noneRan.passed, false, "a -t filter that matches nothing reports success:true with every test skipped");
  assert.match(noneRan.stdout, /m\/a\.test\.ts: 0 tests passed/);
  assert.equal(run(def, [["m/a.test.ts", [["passed"], ["todo"]]], ["m/b.test.ts", [["passed"]]]]).passed, false);
  assert.equal(run(def, [["m/a.test.ts", [["passed"], ["pending"]]], ["m/b.test.ts", [["passed"]]]]).passed, false);
  assert.equal(run(def, [["m/a.test.ts", [["passed"], ["failed"]]], ["m/b.test.ts", [["passed"]]]]).passed, false);
  const missing = run(def, [["m/a.test.ts", [["passed"]]]]);
  assert.equal(missing.passed, false);
  assert.match(missing.stdout, /m\/b\.test\.ts: not in the report/);
  assert.equal(run(def, [["m/a.test.ts", []], ["m/b.test.ts", [["passed"]]]]).passed, false, "a file with no test records");
  assert.equal(run(def, [["m/a.test.ts", [["passed"]]], ["m/b.test.ts", [["passed"]]]], 1).passed, false, "a nonzero runner exit");
  // the npx vitest runner is held to the same rule
  assert.equal(run({ runner: "vitest", files: ["m/a.test.ts"] }, [["m/a.test.ts", [["skipped"]]]]).passed, false);
  assert.equal(run({ runner: "vitest", files: ["m/a.test.ts"] }, [["m/a.test.ts", [["passed"]]]]).passed, true);
});

test("a pin check requires its titled test's own passed status", (t) => {
  const run = harness(t);
  const def = { runner: "encore-vitest", files: ["m/a.test.ts"], pins: ["P-1.1"] };
  assert.equal(run(def, [["m/a.test.ts", [["passed", "suite P-1.1 holds"], ["passed", "other"]]]]).passed, true);
  const untitled = run(def, [["m/a.test.ts", [["passed", "suite P-1.10 holds"]]]]);
  assert.equal(untitled.passed, false, "P-1.10 does not title P-1.1");
  assert.match(untitled.stdout, /P-1\.1: no test titled with it/);
  assert.equal(run(def, [["m/a.test.ts", [["passed", "other"], ["failed", "P-1.1 holds"]]]]).passed, false);
  // a pin check is run whole, never split into the file-only batch
  assert.equal(parseDecomposableCheck({ ...def, expected: "P-1.1 passed" }), null);
  assert.ok(parseDecomposableCheck({ runner: "encore-vitest", files: ["m/a.test.ts"], expected: "AC-1 passed" }));
  assert.match(structuredCheckProblem({ ...def, pins: ["AC-1"] }), /pins/);
  assert.match(structuredCheckProblem({ runner: "php-assert", files: ["a.php"], pins: ["P-1.1"] }), /pins/);
  assert.equal(structuredCheckProblem(def), null);
});

test("the batch verifier refuses a file with skipped, todo or pending tests", () => {
  const report = { testResults: [
    { name: "/app/a.test.ts", status: "passed", assertionResults: [{ status: "passed" }, { status: "skipped" }] },
    { name: "/app/b.test.ts", status: "passed", assertionResults: [{ status: "passed" }, { status: "todo" }] },
    { name: "/app/c.test.ts", status: "passed", assertionResults: [{ status: "passed" }] },
  ] };
  const v = verifyVitestJsonReport(report, "/app", ["a.test.ts", "b.test.ts", "c.test.ts"]);
  assert.match(v.failed.get("a.test.ts"), /1 of 2 test\(s\) skipped, todo or pending/);
  assert.match(v.failed.get("b.test.ts"), /skipped, todo or pending/);
  assert.deepEqual([...v.passed.keys()], ["c.test.ts"]);
});

test("creation warns on a hand-written report predicate that never counts passed tests", async () => {
  const { weakReportPredicates } = await import("../server/impl.mjs");
  const run = "cd /app;CI=true encore test m/a.test.ts --reporter=json --outputFile=/tmp/r>/tmp/l 2>&1;";
  const warnings = weakReportPredicates({ checks: {
    "AC-1": { argv: ["sh", "-c", `${run}grep -q 'success.:true' /tmp/r&&[ $(grep -o assertionResults /tmp/r|wc -l) -eq 1 ]&&echo 'AC-1 passed'`] },
    "P-1.1": { argv: ["sh", "-c", `${run}grep -q 'P-1[.]1[^0-9][^{}]*.,.status.:.passed' /tmp/r&&echo 'P-1.1 passed'`] },
    "AC-2": { runner: "encore-vitest", files: ["m/a.test.ts"] },
    "AC-3": { argv: ["sh", "-c", "cd /app && npx tsc --noEmit && echo tsc passed"] },
  } });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^runtime\.checks\[AC-1\]: .*structured form/);
  assert.deepEqual(weakReportPredicates(undefined), []);
});

test("a failing strict check names each failed test, so two different failures have different signatures", async (t) => {
  const run = harness(t);
  const { observationOf } = await import("../bin/check-delta.mjs");
  const def = { runner: "encore-vitest", files: ["m/a.test.ts"] };
  const one = run(def, [["m/a.test.ts", [["passed", "keeps x"], ["failed", "suite > drops y"]]]]);
  const two = run(def, [["m/a.test.ts", [["passed", "keeps x"], ["failed", "suite > drops z"]]]]);
  assert.match(one.stdout, /^FAIL {2}m\/a\.test\.ts > suite > drops y$/m);
  const sigs = (r) => observationOf({ exit: r.status, output: r.stdout }).sigs;
  assert.notDeepEqual(sigs(one), sigs(two));
});

test("the preflight probe runs the generated command of a structured definition", async (t) => {
  const { deploymentStore } = await import("../server/orbstack.mjs");
  const { installFakeDocker, makeRepo, tmpRoot } = await import("./helpers/realign.mjs");
  const root = tmpRoot("strict-probe-");
  const pathBefore = process.env.PATH;
  t.after(() => { process.env.PATH = pathBefore; fs.rmSync(root, { recursive: true, force: true }); });
  const state = path.join(root, "state");
  const dock = installFakeDocker(root, { exec: [{ when: "encore test 'm/a.test.ts' --reporter=json", stdout: "strict: 1 file(s), 2 passed, 0 skipped, 0 failed\nAC-1 passed\n" }] });
  const repo = makeRepo(root, "candidate", { stateDir: state });
  const store = deploymentStore(state);
  const run = "i-11111111-2222-4333-8444-555555555555";
  const dep = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] });
  try {
    const result = await store.probe(run, dep.deployment_id, { service: "web", runner: "encore-vitest", files: ["m/a.test.ts"], expected: "AC-1 passed", observation: "a passes" }, 600);
    assert.equal(result.observation_class, "passed");
    const exec = dock.calls().find(({ sub }) => sub === "exec");
    assert.match(exec.args.join(" "), /node -e/);
  } finally {
    await store.stop(run, dep.deployment_id);
  }
});
