import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { setupTestEnv, cleanChildEnv, PLUGIN_ROOT } from "./helpers/env.mjs";

const env = setupTestEnv("rt-guard-scenario-");
const leftovers = [];
after(() => {
  for (const pid of leftovers) if (alive(pid)) process.kill(pid, "SIGKILL");
  env.cleanup();
});

const TLC_CHECK = path.join(PLUGIN_ROOT, "skills", "spec-guard", "scripts", "tlc-check.sh");
const RULE = "AtMostOneCharge";

const trace = (invariant, variable) => `Error: Invariant ${invariant} is violated.
Error: The behavior up to this point is:
State 1: <Initial predicate>
/\\ ${variable} = 0

State 2: <Retry line 5, col 1 to line 5, col 9 of module Checkout>
/\\ ${variable} = 2

3 states generated, 2 distinct states found, 1 states left on queue.
Finished in 00s
`;
const clean = `Model checking completed. No error has been found.
13 states generated, 13 distinct states found, 0 states left on queue.
Finished in 00s
`;
const VIOLATION = { output: trace(RULE, "charges"), exit: 12 };
const REACHED = { output: trace("NotWitness", "late"), exit: 12 };
const NEVER = { output: clean, exit: 0 };
const NORMAL_PATH = [
  `P-1.1: normal config: rule ${RULE} is violated; counterexample path:`,
  "State 1: [Init] charges = 0",
  "State 2: [Retry] charges = 2",
  "P-1.1: VIOLATED",
];

const config = (guard, rules, joint = "\n") =>
  `SPECIFICATION Spec${joint}INVARIANTS ${rules.join(" ")}\nCONSTANT Guard = ${guard}\n`;

let runs = 0;
function runGuard({ rules = [RULE], ruleFiles = [], normal = VIOLATION, witness = REACHED, limit, evidence, mode = "stub", joint } = {}) {
  const root = path.join(env.root, `run-${++runs}`);
  const model = path.join(root, "model");
  const bin = path.join(root, "bin");
  fs.mkdirSync(model, { recursive: true });
  fs.mkdirSync(bin);
  const files = {
    "Rules.tla": "---- MODULE Rules ----\n====\n",
    "Property.md": "Never charge twice.\n",
    "Normal.cfg": config("TRUE", rules, joint),
    "Broken.cfg": config("FALSE", rules, joint),
    ...Object.fromEntries(ruleFiles.map((rule) => [`Broken.${rule}.cfg`, config("FALSE", rules, joint)])),
  };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(model, name), text);

  const broken = { output: trace(RULE, "charges"), exit: 12 };
  for (const [name, { output = "", exit = 0, hang, script }] of Object.entries({ Normal: normal, Witness: witness, Broken: broken })) {
    fs.writeFileSync(path.join(bin, `${name}.cfg.sh`), script?.(bin) ?? (hang
      ? `echo $$ > "${bin}/pid"\nexec sleep 30\n`
      : `cat "${bin}/${name}.cfg.out"\nexit ${exit}\n`));
    fs.writeFileSync(path.join(bin, `${name}.cfg.out`), output);
  }
  const answer = `while [ "$1" != -config ]; do shift; done
echo "$2" >> "${bin}/started"
. "${bin}/$2.sh"
`;

  const childEnv = { TLC_CMD: "", TLC_FORCE_CONTAINER: "", TLC_EVIDENCE_DIR: "", TLC_SCENARIO_LIMIT_SEC: limit ?? "" };
  if (mode === "stub") {
    fs.writeFileSync(path.join(bin, "fake-tlc.sh"), answer);
    childEnv.TLC_CMD = `sh ${path.join(bin, "fake-tlc.sh")}`;
  } else {
    const java = `#!/bin/sh\n[ "$1" != -version ] || { echo 'openjdk version "21"' >&2; exit 0; }\n${answer}`;
    fs.writeFileSync(path.join(bin, "java"), java, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "tla2tools.jar"), "not a jar\n");
    childEnv.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
    childEnv.TLA2TOOLS_JAR = path.join(bin, "tla2tools.jar");
  }
  if (evidence) {
    const dir = path.join(root, "evidence");
    fs.mkdirSync(dir);
    for (const [name, text] of Object.entries(evidence)) fs.writeFileSync(path.join(dir, name), text);
    childEnv.TLC_EVIDENCE_DIR = dir;
  }

  const began = Date.now();
  const r = spawnSync("sh", [TLC_CHECK, "P-1.1", model], { encoding: "utf8", env: cleanChildEnv(childEnv), timeout: 20_000 });
  const read = (name) => (fs.existsSync(path.join(bin, name)) ? fs.readFileSync(path.join(bin, name), "utf8").trim() : "");
  const pid = Number(read("pid")) || null;
  if (pid) leftovers.push(pid);
  return {
    status: r.status,
    stdout: r.stdout,
    lines: r.stdout.trimEnd().split("\n"),
    seconds: (Date.now() - began) / 1000,
    pid,
    checkerRuns: read("started").split("\n").filter(Boolean),
    evidence: (name) => fs.readFileSync(path.join(root, "evidence", name), "utf8"),
  };
}

function alive(pid) {
  const state = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  if (!state.error) return /^[^Z]/.test(state.stdout.trim());
  try {
    return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return false;
  }
}

function survives(pid) {
  const deadline = Date.now() + 2000;
  while (alive(pid) && Date.now() < deadline) spawnSync("sleep", ["0.05"]);
  return alive(pid);
}

function assertViolated(result, scenario) {
  const at = result.lines.indexOf(`P-1.1: scenario after the violation: ${scenario}`);
  assert.notEqual(at, -1, result.stdout);
  assert.deepEqual(result.lines.slice(at + 1), NORMAL_PATH, result.stdout);
  assert.deepEqual(result.lines.filter((l) => /^P-1\.1: (holds|VIOLATED|NOT CHECKED)/.test(l)), ["P-1.1: VIOLATED"]);
  assert.doesNotMatch(result.stdout, /NOT CHECKED|witness reached|negative control/);
  assert.equal(result.status, 1);
}

test("P-3.1 a violated model whose scenario is reached says so above the path of the normal run", () => {
  const result = runGuard();
  assertViolated(result, "reached");
  assert.deepEqual(result.checkerRuns, ["Normal.cfg", "Witness.cfg"]);
});

test("P-3.1 a violated model whose finished search never meets the witness says not reached", () => {
  assertViolated(runGuard({ witness: NEVER }), "not reached (the normal bounds never reach it (13 distinct states))");
});

for (const [mode, checker] of [["stub", "a stub checker"], ["java", "a java"]]) {
  test(`P-3.2 ${checker} that never ends in the scenario run is killed at the limit`, () => {
    const result = runGuard({ mode, witness: { hang: true }, limit: "1", evidence: {} });
    assertViolated(result, "not established (TLC was interrupted (exit 137); the limit of this run is 1 seconds)");
    assert.ok(result.seconds < 15, `${result.seconds} s`);
    assert.ok(result.pid, result.stdout);
    assert.equal(alive(result.pid), false);
  });
}

const worker = (interrupt) => (bin) =>
  `sleep 30 &\necho $! > "${bin}/pid"\n${interrupt ? "sleep 1\nkill -TERM $PPID\n" : ""}wait\n`;

for (const [mode, checker] of [["stub", "a TLC_CMD"], ["java", "a java"]]) {
  test(`P-3.2 ${checker} wrapper leaves no worker behind, at the limit or when the runner is interrupted`, () => {
    const limited = runGuard({ mode, witness: { script: worker(false) }, limit: "1" });
    assertViolated(limited, "not established (TLC was interrupted (exit 137); the limit of this run is 1 seconds)");
    assert.ok(limited.pid, limited.stdout);
    assert.equal(survives(limited.pid), false, "the worker survived the limit");

    const interrupted = runGuard({ mode, witness: { script: worker(true) }, limit: "20" });
    assert.equal(interrupted.status, 2, interrupted.stdout);
    assert.ok(interrupted.pid, interrupted.stdout);
    assert.equal(survives(interrupted.pid), false, "the worker survived the interrupt");
  });
}

test("P-3.1 the path of a model with one variable shows its value in every state", () => {
  const output = trace(RULE, "charges").replaceAll("/\\ ", "");
  assertViolated(runGuard({ normal: { output, exit: 12 } }), "reached");
});

test("P-3.1 a rule on the same line as another directive is not in the witness run", () => {
  const script = (bin) => `if grep -qw ${RULE} Witness.cfg; then cat "${bin}/Normal.cfg.out"
elif grep -q "SPECIFICATION Spec" Witness.cfg && grep -qw NotWitness Witness.cfg; then cat "${bin}/Witness.cfg.out"
else exit 99
fi
exit 12
`;
  assertViolated(runGuard({ joint: " ", witness: { ...REACHED, script } }), "reached");
});

test("P-3.2 a deadlock, a parse error and a taken evidence file leave the scenario not established", () => {
  const deadlock = { output: "Error: Deadlock reached.\n4 states generated, 3 distinct states found, 0 states left on queue.\nFinished in 00s\n", exit: 11 };
  assertViolated(runGuard({ witness: deadlock }), "not established (deadlock reached)");

  const parseError = { output: "***Parse Error***\nError: Parsing or semantic analysis failed.\n", exit: 150 };
  assertViolated(runGuard({ witness: parseError }), "not established (Parsing or semantic analysis failed.)");

  const taken = runGuard({ evidence: { "P-1.1.witness.out": "earlier\n" } });
  assertViolated(taken, "not established (evidence file P-1.1.witness.out already exists)");
  assert.equal(taken.evidence("P-1.1.witness.out"), "earlier\n");
  assert.deepEqual(taken.checkerRuns, ["Normal.cfg"]);
});

const refusal = (rules) =>
  `P-1.1: NOT CHECKED (no broken config for ${rules.join(", ")}: add ${rules.map((r) => `Broken.${r}.cfg`).join(", ")} (each is Normal.cfg with the guard of its rule switched off))`;

test("P-8.1 every missing control file of a model with several rules is named, before any run", () => {
  const three = ["NoDouble", "NoLost", "NoStale"];
  const long = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth"].map((n) => `${n}ChargeIsNeverTakenTwiceFromAnyCustomer`);
  for (const [rules, ruleFiles, lacking] of [[three, [], three], [three, ["NoDouble", "NoLost"], ["NoStale"]], [long, [], long]]) {
    const result = runGuard({ rules, ruleFiles });
    assert.equal(result.lines.at(-1), refusal(lacking), result.stdout);
    assert.equal(result.status, 2);
    assert.deepEqual(result.checkerRuns, []);
  }
});
