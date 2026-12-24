import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  initContractEnv,
  makeRepo,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  drivers,
  git,
  read,
  write,
  refused,
  specText,
  contractPlanText,
  outsideRunner,
  writeFileCmd,
} from "./helpers/contract-fixture.mjs";
import { commandRunsFile } from "../bin/check-delta.mjs";

const { root, stateDir } = initContractEnv("rt-flagged-test-in-check-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { tools } = await import("../server/review-tracker.mjs");
const { namedPathsOf, parsePlan } = await import("../server/impl.mjs");
const D = drivers(tools);
const call = D.call;

const FLAGGED = "test/t.test.mjs";
const testFile = (...assertions) => [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'test("holds", () => {',
  ...assertions,
  "});",
  "",
].join("\n");
const GOOD_TEST = testFile("  assert.equal(1, 1);", "  assert.equal(2, 2);");
const WEAK_TEST = testFile("  assert.equal(1, 1);");
const PYTHON_TEST = {
  flagged: "test/test_t.py",
  good: "def test_one():\n    assert 1 == 1\n    assert 2 == 2\n",
  weak: "def test_one():\n    assert 1 == 1\n",
};
const CHECK_SET_AFTER_CREATION = { declaredCmd: "node pkg/t.test.mjs" };

let seq = 0;
function freshDir(label) {
  const dir = path.join(root, `${label}-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function replaceCommand(value, from, to) {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((item) => replaceCommand(item, from, to));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceCommand(item, from, to)]));
}

async function buildWithWeakenedTest(label, cmd, { declaredCmd = cmd, flagged = FLAGGED, good = GOOD_TEST, weak = WEAK_TEST } = {}) {
  const dir = freshDir(label);
  const claims = ["AC-2", "P-2.1", "T-1"];
  installFakeDocker(dir, { exec: execRules(claims) });
  const repo = makeRepo(dir, "repo", {
    stateDir,
    files: { [flagged]: good, "pkg/t.test.mjs": GOOD_TEST, "other/t.test.mjs": GOOD_TEST },
  });
  const plan = path.join(dir, "build.plan.md");
  write(plan, contractPlanText({
    steps: [{ n: 1, files: ["src/a.mjs", flagged] }, { n: 2, files: ["src/b.mjs"] }],
    acs: [{ ac: "AC-2", step: 2, tag: "[behavioral_test] [existing]", cmd: declaredCmd }],
    pins: ["P-2.1 [AC-2.E1] the test passes"],
  }));
  write(path.join(dir, "build.md"), specText([{ ac: "AC-2", contract: { ensures: { E1: "the test passes" } } }]));
  const run = await createNewRulesBuild(tools, dir, { repo, plan, runtime: runtimeFor(claims), params: { lane_iter_cap: 1 } });
  write(run.state_file, replaceCommand(read(run.state_file), declaredCmd, cmd));
  assert.equal(read(run.state_file).acs.find((a) => a.ac === "AC-2").check.cmd, cmd);
  await call("route_wave", { run_id: run.run_id, candidates: [{ task_id: "T-1" }, { task_id: "T-2" }] });
  const weakened = await outsideRunner(() => D.iterate(run, "T-1", `mkdir -p src && echo ok > src/a.mjs && ${writeFileCmd(flagged, weak)}`));
  assert.deepEqual(weakened.rec.integrity_flags?.likely_weakened?.map((f) => f.file), [flagged], JSON.stringify(weakened.rec));
  return { run, flaggedLane: weakened.lane.lane_id };
}

async function obligationOfAc2(run) {
  const { contract_obligations: obligations } = await call("impl_status", { run_id: run.run_id });
  return obligations.find((o) => o.id === "AC-2.E1");
}

async function assertHeld(label, cmd, options) {
  const { run } = await buildWithWeakenedTest(label, cmd, options);
  const obligation = await obligationOfAc2(run);
  assert.equal(obligation.status, "blocked", cmd);
  assert.ok(obligation.reason.startsWith(`pending_review: J-1 ${options?.flagged ?? FLAGGED}`), obligation.reason);
}

async function assertCompleteRefused(label, cmd, options) {
  const { run, flaggedLane } = await buildWithWeakenedTest(label, cmd, options);
  const attest = await call("assign_lane_attest", { run_id: run.run_id, lane_id: flaggedLane });
  write(attest.output_file, "FLAG J-1: PROBLEM — an assertion was dropped\nATTEST T-1: PARTIAL — restore the assertion\n");
  await call("record_lane_attest", { run_id: run.run_id, lane_id: flaggedLane });
  await call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "accepted", reason: "ship it" });
  const other = await outsideRunner(() => D.iterate(run, "T-2", "mkdir -p src && echo ok > src/b.mjs"));
  assert.equal(other.rec.lane_status, "attesting", JSON.stringify(other.rec));
  await D.attest(run, other.lane.lane_id, "T-2", "FIXED");
  const merged = await outsideRunner(() => D.merge(run));
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  D.gateOpen(run);
  const message = await refused(call("close_impl_run", { run_id: run.run_id, outcome: "complete" }));
  assert.ok(message.includes("contract obligations outstanding: AC-2.E1 (blocked)"), message);
}

function statusesWithoutRunners(runIds) {
  const server = fileURLToPath(new URL("../server", import.meta.url));
  const copy = path.join(freshDir("no-bin"), "server");
  const modules = path.join(server, "node_modules");
  fs.cpSync(server, copy, { recursive: true, filter: (from) => from !== modules });
  fs.symlinkSync(modules, path.join(copy, "node_modules"));
  fs.symlinkSync(path.join(server, "../companions"), path.join(copy, "../companions"));
  write(path.join(copy, "../bin/check-delta.mjs"), fs.readFileSync(path.join(server, "../bin/check-delta.mjs"), "utf8"));
  const script = `
    const { tools } = await import(${JSON.stringify(path.join(copy, "review-tracker.mjs"))});
    const statuses = [];
    for (const run_id of ${JSON.stringify(runIds)}) {
      const status = await tools.impl_status.run({ run_id });
      statuses.push(status.contract_obligations.find((o) => o.id === "AC-2.E1").status);
    }
    console.log(JSON.stringify(statuses));
    process.exit(0);`;
  const { SPEC_RALPH_SERVER_ROOT, NODE_TEST_CONTEXT, ...env } = process.env;
  const ran = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env });
  assert.equal(ran.status, 0, ran.stderr);
  return JSON.parse(ran.stdout.trim().split("\n").at(-1));
}

function assertRuns(table, file = FLAGGED) {
  for (const [cmd, expected] of table) assert.equal(commandRunsFile(cmd, file), expected, cmd.slice(0, 200));
}

test("P-4.1 a double-quoted and a single-quoted path hold the other AC's obligation", async () => {
  await assertHeld("p41-double", `node "${FLAGGED}"`);
  await assertHeld("p41-single", `node '${FLAGGED}'`);
});

test("P-4.1 a server copied without the runners in bin/ matches the flagged file by name", async () => {
  const held = await buildWithWeakenedTest("no-bin-held", `cd other && node "test/t.test.mjs"`);
  assert.notEqual((await obligationOfAc2(held.run)).status, "blocked");
  const free = await buildWithWeakenedTest("no-bin-free", "node pkg/u.test.mjs");
  const [heldStatus, freeStatus] = statusesWithoutRunners([held.run.run_id, free.run.run_id]);
  assert.equal(heldStatus, "blocked");
  assert.notEqual(freeStatus, "blocked");
});

test("P-4.2 a path after a literal cd and a path in a later command name the file", async () => {
  assertRuns([
    ["cd . && node test/t.test.mjs", true],
    ["cd test && node t.test.mjs", true],
    [`cd "test"; node ./t.test.mjs`, true],
    ["cd test && cd .. && node test/t.test.mjs", true],
    ["node a.mjs && node test/t.test.mjs", true],
    ["cd test || exit 1; node t.test.mjs", true],
  ]);
  await assertHeld("p42", "cd test && node t.test.mjs");
});

test("P-4.2 a long run of cd commands is answered without trying every path", () => {
  const cds = Array.from({ length: 2000 }, (_, i) => `cd d${i}`).join(";");
  assertRuns([[`${cds}; node t.test.mjs`, true], [`${cds}; node u.test.mjs`, false]]);
});

test("P-4.7 every folder the shell can be in counts", async () => {
  assertRuns([
    ["true || cd test; node test/t.test.mjs", true],
    ["false && cd test; node test/t.test.mjs", true],
    ["true || cd test; node t.test.mjs", true],
    ["cd missing; node test/t.test.mjs", true],
    ["cd other || exit 1; node test/t.test.mjs", false],
    ["if false; then exit 1; fi; node test/t.test.mjs", true],
    ["exit 1 & node test/t.test.mjs", true],
    ["exit 1 | cat; node test/t.test.mjs", true],
    ["false && exit 1; node test/t.test.mjs", true],
    ["return 1; node test/t.test.mjs", true],
  ]);
  await assertCompleteRefused("p47", "true || cd test; node test/t.test.mjs", CHECK_SET_AFTER_CREATION);
});

test("P-4.7 an exit that the shell can outlive keeps its folders, and one at the top of the line ends them", () => {
  assertRuns([
    ["f() { exit 1; }; node test/t.test.mjs", true],
    ["{ exit 1; }; node test/t.test.mjs", true],
    ["(exit 1); node test/t.test.mjs", true],
    ["exit 0; node test/t.test.mjs", false],
    ["cd other && node a.mjs || exit 1; node test/t.test.mjs", false],
    ["cd other || return 1; node test/t.test.mjs", true],
  ]);
});

test("P-4.3 a command whose folder cannot be worked out names the file by its name", async () => {
  assertRuns([
    [`cd "$DIR" && node t.test.mjs`, true],
    ["cd /srv/app && node t.test.mjs", true],
    ["cd ../x && node t.test.mjs", true],
    ["(cd pkg && node t.test.mjs)", true],
    [`bash -c "cd pkg && node t.test.mjs"`, true],
    [`node "$ROOT/test/t.test.mjs"`, true],
    ["if true; then cd pkg; fi; node t.test.mjs", true],
    ["eval 'cd test'; node t.test.mjs", true],
    [". ./env.sh; node t.test.mjs", true],
    ["command cd test; node t.test.mjs", true],
    ["$GO test; node t.test.mjs", true],
    [`node "test/t.test.mjs`, true],
  ]);
  await assertHeld("p43", "(cd pkg && node t.test.mjs)", CHECK_SET_AFTER_CREATION);
});

test("P-4.3 every other cd and every command that can move the shell leaves the folder unknown", () => {
  const movers = [
    "cd", "cd -", "cd ~", "cd ~/x", "cd -P test", "cd -- test", "cd test extra", "cd te*", "cd test/../../x", "cd $DIR",
    "pushd pkg", "popd", "source env.sh", "builtin cd pkg", `eval "$SETUP"`, `"$GO"`,
    "cd pkg | cat", "cd pkg & true", "{ cd pkg; }", "! cd pkg", "go() { cd pkg; }; go",
    "case $X in a) cd pkg;; esac", "while next; do cd pkg; done",
  ];
  assertRuns(movers.map((mover) => [`${mover}; node t.test.mjs`, true]));
  assertRuns([
    ["bash -c 'cd pkg'; node t.test.mjs", false],
    ["(cd pkg); node t.test.mjs", false],
    ["echo $(cd pkg); node t.test.mjs", false],
    ["for d in a b; do node t.test.mjs; cd pkg; done", true],
  ]);
});

test("P-4.3 script text, substitutions and expanded words are matched by file name", () => {
  assertRuns([
    ["echo $(cd pkg && node t.test.mjs)", true],
    ["run() { node t.test.mjs; }", true],
    ["sh -euc 'node pkg/t.test.mjs'", true],
    ["timeout 60 bash -o pipefail -c 'cd pkg; node t.test.mjs|cat'", true],
    [`bash -c "node \\"pkg/t.test.mjs\\""`, true],
    ["bash -c 'node pkg/u.test.mjs'", false],
    [`env sh -c "node test/t.test.mjs"`, true],
    [`timeout 60 bash -c "node test/t.test.mjs"`, true],
    ["sudo -u ci sh -c 'node test/t.test.mjs'", true],
    ["nice -n 5 sh -c 'node test/t.test.mjs'", true],
    ["echo a | xargs -I{} sh -c 'node test/t.test.mjs'", true],
    ["find . -name '*.mjs' -exec sh -c 'node test/t.test.mjs' \\;", true],
    ["./retry.mjs 3 sh -c 'node test/t.test.mjs'", true],
    [`"$SHELL" -c 'node test/t.test.mjs'`, true],
    ["command eval 'node test/t.test.mjs'", true],
    ["builtin eval 'node test/t.test.mjs'", true],
    ["command builtin eval 'cd pkg && node t.test.mjs'", true],
    ["./retry.mjs 3 eval 'node test/t.test.mjs'", true],
    ["fish -c 'node test/t.test.mjs'", true],
    ["ksh93 -c 'node test/t.test.mjs'", true],
    ["echo $(sh -c 'node test/t.test.mjs')", true],
    [`eval "cd pkg && node" t.test.mjs`, true],
    ["node $ROOT/t.test.mjs", true],
    ["node /srv/app/test/t.test.mjs", true],
    ["node ~/app/test/t.test.mjs", true],
    ["node ${FILE:-test/t.test.mjs}", true],
    ["node test/{t.test.mjs,u.test.mjs}", true],
    [`node "$ROOT/test/u.test.mjs"`, false],
    [`node "$FILE"`, false],
    ["for f in test/t.test.mjs test/u.test.mjs; do node $f; done", true],
    ["F=test/t.test.mjs; node $F", true],
    ["bash <<EOF\ncd pkg && node t.test.mjs\nEOF", true],
    ["cat <<EOF | (cd pkg && sh)\nnode t.test.mjs\nEOF", true],
    ["bash <<< 'node t.test.mjs'", true],
    ["python3 - <<EOF\nrun('cd test && node t.test.mjs')\nEOF", true],
    ["node a.mjs <<EOF\n$ROOT/t.test.mjs\nEOF", true],
    [`RUN="node test/t.test.mjs"; $RUN`, true],
    [`RUN="cd test && node t.test.mjs"; eval "$RUN"`, true],
    ["(cd pkg && ./t.test.mjs)", true],
    ["(cd pkg && t.test.mjs)", false],
  ]);
});

test("P-4.3 a line over the parser's budget is matched by file name", () => {
  const padding = "x".repeat(20_000);
  assertRuns([
    [`cd other && node "test/t.test.mjs" # ${padding}`, true],
    [`cd other && node "test/u.test.mjs" # ${padding}`, false],
  ]);
});

test("P-4.3 the whole file name is compared where script text is split", () => {
  assertRuns([
    ["bash -c 'node t.test.mjs'", false],
    ['node "test/t.test.mjs', false],
    [`bash -c 'node "test/different t.test.mjs"'`, true],
  ], "test/different t.test.mjs");
});

test("P-4.4 complete is refused when the operator accepts the task whose flag was answered PROBLEM", async () => {
  await assertCompleteRefused("p44-quoted", `node "${FLAGGED}"`);
  await assertCompleteRefused("p44-cd", "cd test && node t.test.mjs");
});

test("P-4.5 a different file with the same name in a known folder does not name the file", async () => {
  assertRuns([
    ["cd other && node test/t.test.mjs", false],
    ["node other/t.test.mjs", false],
    ["cd test && node test/t.test.mjs", false],
    [`node "test/u.test.mjs"`, false],
    ["(cd pkg && node a.mjs); node other/t.test.mjs", false],
  ]);
  const { run } = await buildWithWeakenedTest("p45", "node other/t.test.mjs");
  assert.notEqual((await obligationOfAc2(run)).status, "blocked");
});

test("P-4.5 every word follows the folder it stands in", () => {
  assertRuns([
    ["TEST_FILE=other/t.test.mjs node a.mjs", false],
    ["TEST_FILE=test/t.test.mjs node a.mjs", true],
    ["cd test && TEST_FILE=t.test.mjs node a.mjs", true],
    ["cd other && TEST_FILE=test/t.test.mjs node a.mjs", false],
    ["export TEST_FILE=other/t.test.mjs; node a.mjs", false],
    ["FILES=(other/t.test.mjs pkg/t.test.mjs); node a.mjs", false],
    ["for f in other/t.test.mjs pkg/t.test.mjs; do node $f; done", false],
    ["cd test && for f in t.test.mjs; do node $f; done", true],
    ["node a.mjs < other/t.test.mjs", false],
    ["node a.mjs < test/t.test.mjs", true],
    ["cd test && node a.mjs < t.test.mjs", true],
    ["node a.mjs <<EOF\ntest/t.test.mjs\nEOF", true],
    ["cd other && node a.mjs <<EOF\ntest/t.test.mjs\nEOF", false],
    ["node a.mjs <<< other/t.test.mjs", false],
    ["echo sh -c 'node other/t.test.mjs'", false],
  ]);
});

test("P-4.5 a tilde or a brace that the shell does not expand is literal", () => {
  assertRuns([
    [`cd "~test" && node t.test.mjs`, false],
    ["cd ~test && node t.test.mjs", true],
    ["cd te{s,}t && node t.test.mjs", true],
    ["node '/srv/{t.test.mjs}'", false],
    ["node other/{t.test.mjs}", false],
    ["node other/{t.test.mjs,u.test.mjs}", true],
    ["node other/'{t.test.mjs,u.test.mjs}'", false],
  ]);
  assertRuns([["cd '~test' && node t.test.mjs", true]], "~test/t.test.mjs");
  assertRuns([["cd te{st} && node t.test.mjs", true]], "te{st}/t.test.mjs");
});

test("P-4.5 a short line of cd commands keeps its folders", () => {
  const cds = Array.from({ length: 12 }, (_, i) => `cd d${i}`).join("; ");
  assertRuns([[`${cds}; node other/t.test.mjs`, false], [`${cds}; node test/t.test.mjs`, true]]);
});

test("P-4.3 text with a space or a separator is a script wherever it stands", () => {
  assertRuns([
    ["fish -C true -c 'node pkg/t.test.mjs --watch'", true],
    ["./run --command='cd pkg && node t.test.mjs'", true],
    [`env -S 'sh -c "cd pkg && node t.test.mjs"'`, true],
    ["env RUN='cd test && node t.test.mjs' ./run.sh", true],
    ["RUNS=('cd test && node t.test.mjs'); cd test && eval \"${RUNS[0]}\"", true],
    ["bash -c $'cd test\\nnode t.test.mjs\\n'", true],
    ["bash -c 'node pkg/u.test.mjs --watch'", false],
  ]);
});

test("P-4.3 eval counts each of its words by file name", () => {
  assertRuns([
    ["eval cd test '&&' node t.test.mjs", true],
    ["command eval cd test '&&' node t.test.mjs", true],
    ["node eval other/t.test.mjs", false],
  ]);
});

test("P-4.3 printed text is a script when the line can run it", () => {
  assertRuns([
    ["echo 'cd test && node t.test.mjs --watch' | sh", true],
    ["printf 'cd test\\nnode t.test.mjs\\n' | sh", true],
    ["{ echo 'cd test && node t.test.mjs --watch'; } | sh", true],
    ["sh <(echo 'cd test && node t.test.mjs --watch')", true],
    [`sh -c "$(printf '%s' 'cd test && node t.test.mjs --watch')"`, true],
    ["echo 'cd test && node t.test.mjs --watch' > run.sh; sh run.sh", true],
    [`printf -v RUN 'cd test && node t.test.mjs --watch'; eval "$RUN"`, true],
    [`print_it() { echo 'cd test && node t.test.mjs --watch'; }; print_it | sh`, true],
    ["./echo 'cd test && node t.test.mjs --watch'", true],
    ["env -u echo sh -c 'cd test && node t.test.mjs'", true],
  ]);
});

test("P-4.5 printed text that nothing runs does not name the file", () => {
  assertRuns([
    ["node a.mjs && echo 'ran node other/t.test.mjs --watch'", false],
    ["echo 'ran node other/t.test.mjs --watch' >&2", false],
    ["echo 'ran node other/t.test.mjs --watch' > /dev/null", false],
    ["command builtin printf '%s\\n' 'ran node other/t.test.mjs --watch'", false],
    ["env LC_ALL=C printf '%s\\n' 'ran node other/t.test.mjs --watch'", false],
  ]);
});

test("P-4.3 input text is a script unless its own command only reads it", () => {
  assertRuns([
    ["cat > run.sh <<'EOF'\ncd test && node t.test.mjs\nEOF\nsh run.sh", true],
    ["env sh <<< 'cd test && node t.test.mjs'", true],
    ["timeout 5 sh <<EOF\ncd test && node t.test.mjs\nEOF", true],
    ["cat() { sh; }; cat <<EOF\ncd test && node t.test.mjs\nEOF", true],
    ["cat <<EOF\n$(cd test; node t.test.mjs --watch)\nEOF", true],
    ["bash -c true; cat <<EOF\nnode other/t.test.mjs\nEOF", false],
    ["node a.mjs <<'EOF'\n$literal/t.test.mjs\nEOF", false],
  ]);
});

test("P-4.2 a stored path counts from every folder the line reaches after it", () => {
  assertRuns([
    ["FILE=./t.test.mjs; cd test && node $FILE", true],
    ["FILE=./t.test.mjs; (cd test && node $FILE)", true],
    ["FILES=(./t.test.mjs); cd test && node $FILES", true],
    ["export 'FILE=./t.test.mjs'; cd test && node $FILE", true],
    [`env FILE=./t.test.mjs sh -c 'cd test && node "$FILE"'`, true],
    ["for f in ./t.test.mjs; do (cd test && node $f); done", true],
    ["run() { (cd test && node $FILE); }; FILE=./t.test.mjs; run", true],
    ["FILE=other/t.test.mjs; cd pkg && node $FILE", false],
    ["FILE=other/t.test.mjs; (node $FILE)", false],
  ]);
});

test("P-4.5 quoted expansion characters are part of a literal path", () => {
  assertRuns([
    ["node 'other/$x/t.test.mjs'", false],
    ["node 'other/*/t.test.mjs'", false],
    ["node '~/t.test.mjs'", false],
    ["node other/\\$x/t.test.mjs", false],
    ["node other/*/t.test.mjs", true],
  ]);
  assertRuns([["cd 'a$b' && node t.test.mjs", true]], "a$b/t.test.mjs");
});

test("P-4.5 an empty cd and thirteen cd commands keep the folders known", () => {
  const cds = Array.from({ length: 13 }, (_, i) => `cd d${i}`).join("; ");
  assertRuns([
    ["cd '' && node test/t.test.mjs", true],
    ["cd test && cd '' && node t.test.mjs", true],
    ["cd test && cd '' && node test/t.test.mjs", false],
    [`${cds}; node other/t.test.mjs`, false],
    [`${cds}; node test/t.test.mjs`, true],
  ]);
});

test("P-4.7 no command after an exit at the top of the line names the file", () => {
  assertRuns([
    ["exit 1; node /tmp/t.test.mjs", false],
    ["exit 1; command true; node test/t.test.mjs", false],
    ["exit 1; echo $(node t.test.mjs)", false],
  ]);
});

test("P-4.5 a program word names the file only as a path from the shell's folder", () => {
  assertRuns([
    ["./test/t.test.mjs", true],
    ["cd test && ./t.test.mjs", true],
    ["cd test && t.test.mjs", false],
    ["cd other && ./t.test.mjs", false],
  ]);
  assertRuns([["t.test.mjs", false], ["./t.test.mjs", true]], "t.test.mjs");
});

test("P-4.6 namedPathsOf and the step a Verification command waits for do not change", () => {
  const declared = new Set(["scripts/x.mjs"]);
  assert.deepEqual(namedPathsOf('node "scripts/x.mjs"', declared), []);
  assert.deepEqual(namedPathsOf("cd . && node scripts/x.mjs", declared), []);
  assert.deepEqual(namedPathsOf("node scripts/x.mjs", declared), ["scripts/x.mjs"]);

  const repo = makeRepo(freshDir("p46"), "repo", { stateDir });
  const plan = contractPlanText({
    steps: [{ n: 1, files: ["scripts/x.mjs"] }],
    acs: [{ ac: "AC-1", step: 1, tag: "[static_assertion] [new]", cmd: "test -f scripts/x.mjs" }],
    verification: ["cd . && node scripts/x.mjs"],
  });
  const [obligation] = parsePlan(plan, process.env.PATH, repo, null, git(repo, "rev-parse", "HEAD")).verificationObligations;
  assert.equal(obligation.state, "active");
  assert.deepEqual(obligation.waiting_on, []);
});

test("P-4.2 a path with a test selector names the file", async () => {
  assertRuns([
    ["uv run pytest tests/test_x.py::test_one", true],
    [`pytest "tests/test_x.py::TestA::test_b[case 1]"`, true],
    ["pytest tests/test_x.py::test_b[a/b]", true],
    [`bash -c "cd pkg && pytest test_x.py::test_one"`, true],
    [`bash -c 'cd pkg && pytest "test_x.py::test_b[a/b 1]"'`, true],
    ["(cd pkg && pytest test_x.py::test_one)", true],
    [`TESTS="tests/test_y.py::test_two tests/test_x.py::test_one"; pytest $TESTS`, true],
    ["TEST=./test_x.py::test_one; cd tests && pytest $TEST", true],
    ["pytest tests/{test_y.py::test_two,test_x.py::test_one}", true],
    ["node a.mjs <<EOF\ntests/test_x.py::test_one\nEOF", true],
  ], "tests/test_x.py");
  for (const file of ["backend/tests/test_x.py", "backend/tests/test_y.py"]) {
    assertRuns([["cd backend && uv run pytest tests/test_x.py::test_one tests/test_y.py::test_two", true]], file);
  }
  assertRuns([
    ["npx vitest run src/a.test.ts:12", true],
    ["npx vitest run src/a.test.ts:12:3", true],
    [`bash -c "cd src && npx vitest run a.test.ts:12"`, true],
  ], "src/a.test.ts");
  await assertHeld("p42-selector", "cd test && pytest test_t.py::test_one", PYTHON_TEST);
});

test("P-4.2 a file whose own name holds a colon still matches, with and without a selector", () => {
  for (const name of ["a::b.py", "a:12", "a.py:3:4"]) {
    assertRuns([
      [`pytest "tests/${name}"`, true],
      [`pytest "tests/${name}::test_one"`, true],
      [`pytest "tests/${name}:7"`, true],
      [`bash -c "cd tests && pytest ${name}"`, true],
      [`./run --command="${name} --watch"`, true],
      [`pytest "other/${name}"`, false],
    ], `tests/${name}`);
  }
});

test("P-4.2 a server copied without the runners in bin/ matches a path with a test selector", async () => {
  let current = CHECK_SET_AFTER_CREATION.declaredCmd;
  const { run } = await buildWithWeakenedTest("no-bin-selector", current);
  for (const [cmd, isHeld] of [
    ["node test/t.test.mjs::one", true],
    ["node test/t.test.mjs::one[a/b]", true],
    ["node test/t.test.mjs:12:3", true],
    ["node pkg/u.test.mjs::one", false],
    ["node test/t.test.mjs:one", false],
  ]) {
    write(run.state_file, replaceCommand(read(run.state_file), current, cmd));
    current = cmd;
    const [status] = statusesWithoutRunners([run.run_id]);
    assert.equal(status === "blocked", isHeld, `${cmd}: ${status}`);
  }
});

test("P-4.2 script text that starts with a selected path is scanned whole", () => {
  assertRuns([
    [`bash -c 'FILE=a.test.ts:12; cd src && npx vitest run "$FILE"'`, true],
    [`bash -c 'FILE=src/a.test.ts:12:3; npx vitest run "$FILE"'`, true],
    [`./retry.mjs "a.test.ts::one; cd src && npx vitest run a.test.ts:12"`, true],
    [`node retry.mjs "cd src && npx vitest run a.test.ts:12"`, true],
    [`node -e "run('cd src && npx vitest run a.test.ts:12')"`, true],
    [`node -e "run(process.argv[1])" "cd src && npx vitest run a.test.ts:12"`, true],
    [`npx -c "cd src && vitest run a.test.ts:12"`, true],
    [`npx -p vitest -c "cd src && vitest run a.test.ts:12"`, true],
    [`$RUN vitest "cd src && vitest run a.test.ts:12"`, true],
    [`pytest() { eval "$1"; }; pytest "cd src && npx vitest run a.test.ts:12"`, true],
    [`TESTS="a.test.ts:12 b.test.ts:3"; cd src && npx vitest run $TESTS`, true],
  ], "src/a.test.ts");
});

test("P-4.2 a quoted path with spaces and a selector is matched from the known folder", () => {
  assertRuns([
    [`pytest "my tests/test_x.py::TestA::test_b[case 1]"`, true],
    [`cd "my tests" && uv run pytest -q "test_x.py::test_b[case 1]"`, true],
    [`(cd pkg && pytest "my tests/test_x.py::test_one")`, true],
    [`python -m pytest "$ROOT/my tests/test_x.py::test_one"`, true],
  ], "my tests/test_x.py");
  assertRuns([[`pytest "tests/a.py::b c.py::test_one"`, true]], "tests/a.py::b c.py");
});

test("P-4.5 a quoted path with spaces and a selector does not name another file", () => {
  assertRuns([
    [`pytest "other tests/test_x.py::TestA::test_b[case 1]"`, false],
    [`cd tests && pytest "../other tests/test_x.py::test_one"`, false],
    [`uv run pytest -q "other tests/test_x.py::test_one"`, false],
    [`uv run python -m pytest tests/test_y.py "other tests/test_x.py::test_one"`, false],
    [`pytest "other/test_x.py::test_case[read tests/test_x.py:12 okay]"`, false],
    [`npx --no-install vitest run "other tests/test_x.py:12:3"`, false],
    [`node --test a.mjs "other tests/test_x.py:12"`, false],
    [`node "other tests/test_x.py:12"`, false],
  ], "tests/test_x.py");
  assertRuns([[`pytest "other/test x.py::test_one"`, false]], "tests/test x.py");
});

test("P-4.5 a selector on a different file with the same name in a known folder does not name the file", () => {
  assertRuns([
    ["pytest other/test_x.py::test_one", false],
    ["cd other && pytest tests/test_x.py::test_one", false],
    [`pytest "other/test_x.py::TestA::test_b[case 1]"`, false],
    ["pytest other/test_x.py::test_b[1]", false],
    ["pytest other/test_x.py::test_{a,b}", false],
    [`pytest "other/test_x.py::$TEST"`, false],
    ["pytest other/test_x.py:12", false],
    ["pytest tests/my_test_x.py::test_one", false],
    ["pytest tests/test_x.py:one", false],
  ], "tests/test_x.py");
});
