import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { putRealGitFirstOnPath, setupTestEnv } from "./helpers/env.mjs";
import {
  createNewRulesBuild,
  drivers,
  execRules,
  installFakeDocker,
  makeRepo,
  read,
  runtimeFor,
  write,
} from "./helpers/realign.mjs";

// Node reads NODE_TEST_CONTEXT when a file registers its first hook or test, and setupTestEnv deletes it.
// The hook comes first, or `node --test` reports none of this file's tests.
let env;
after(() => env.cleanup());
env = setupTestEnv("rt-quoted-earlier-ok-");
putRealGitFirstOnPath();

const { tools } = await import("../server/review-tracker.mjs");
const D = drivers(tools);

const FLAGGED = "test/a.test.mjs";
const testFile = (...assertions) => [
  'import test from "node:test";',
  'import assert from "node:assert/strict";',
  'test("holds", () => {',
  ...assertions,
  "});",
  "",
].join("\n");
const KEPT = "  assert.equal(1, 1);";
const GOOD = testFile(KEPT, "  assert.equal(2, 2);");
const WEAK = testFile(KEPT);

const FLAG = "T-1/L-1/J-1";
const OK = `EARLIER ${FLAG}: OK — restored`;
const VERDICT = "ATTEST T-2: FIXED — checked the diff and ran it";

const PLAN = `# fixture plan
> Status: APPROVED by user on 2026-12-28

## Steps

### Step 1. The checked file
Depends on: none
Files: \`src/f1.txt\`, \`${FLAGGED}\`

### Step 2. A later change of the same file
Depends on: step 1
Files: \`src/f2.txt\`, \`${FLAGGED}\`

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [behavioral_test] [existing] \`node ${FLAGGED}\` |
| AC-2 | 2 | [static_assertion] [new] \`test -f src/f2.txt\` |

## Pins

- P-1.1 [AC-1.E1] step 1 holds
- P-2.1 [AC-2.E1] step 2 holds
`;
const criterion = (n) => `- AC-${n} step ${n} holds.

\`\`\`contract
ac: AC-${n}
ensures:
  E1: "step ${n} holds"
\`\`\`
`;
const SPEC = `# fixture spec\n\n## Acceptance criteria\n\n${criterion(1)}\n${criterion(2)}`;

const QUOTE = ["Example", OK, "end"];
const CODE_QUOTE = ["Example `", OK, "` end"];
const around = (before, lines, behind) => `${before}${lines.join("\n")}${behind}`.split("\n");
const DEFINITIONS = ["", "[shot]: shot.png", `[Example ${OK} end]: shot.png`];
const COLLAPSED_IMAGE = [...around("![", QUOTE, "][]"), ...DEFINITIONS];
const TWELVE_LINES = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} says what was checked.`);

const QUOTED = {
  "image, inline": around("![", QUOTE, "](shot.png)"),
  "image, inline, in a code span": around("![", CODE_QUOTE, "](shot.png)"),
  "image, full reference": [...around("![", QUOTE, "][shot]"), ...DEFINITIONS],
  "image, full reference, in a code span": [...around("![", CODE_QUOTE, "][shot]"), ...DEFINITIONS],
  "image, collapsed reference": COLLAPSED_IMAGE,
  "image, collapsed reference, behind other text": [...TWELVE_LINES, "", ...COLLAPSED_IMAGE],
  "image, shortcut reference": [...around("![", QUOTE, "]"), ...DEFINITIONS],
  "link, inline": around("[", QUOTE, "](shot.png)"),
  "link, full reference": [...around("[", QUOTE, "][shot]"), ...DEFINITIONS],
  "link, collapsed reference": [...around("[", QUOTE, "][]"), ...DEFINITIONS],
  "link, shortcut reference": [...around("[", QUOTE, "]"), ...DEFINITIONS],
  "title of an image": around('![x](shot.png "', QUOTE, '")'),
  "title of a link": around('[x](shot.png "', QUOTE, '")'),
  "title of a definition": around('[x]: shot.png "', QUOTE, '"'),
};

const LABEL_LIMIT = 999;
const OTHER_OK = "EARLIER T-1/L-1/J-2: OK — restored";
const LABEL_END = ` ${OTHER_OK} end`;
const LETTERS = "x".repeat(LABEL_LIMIT - LABEL_END.length);
const besideImage = (line) => [...QUOTED["image, inline"], "", line];
const NOTHING_ELSE_HELPS = {
  "a line with U+2001 behind EARLIER": besideImage("EARLIER\u2001 was quoted above."),
  "the same as a hexadecimal entity": besideImage("EARLIER&#x2001; was quoted above."),
  "the same as a decimal entity": besideImage("EARLIER&#8193; was quoted above."),
  "a label as long as the parser allows, with another OK line in its definition": [
    ...around("![", QUOTE, `][${LETTERS}${LABEL_END}]`), "", `[${LETTERS}`, OTHER_OK, "end]: shot.png",
  ],
};

const stateOf = (run) => read(run.state_file);
const laneOf = (run, task) => stateOf(run).lanes.findLast((lane) => lane.task_id === task);

async function startTask(run, dir, task, files) {
  await D.call("route_wave", { run_id: run.run_id, candidates: [task] });
  const source = path.join(dir, `executor-${task}`);
  for (const [file, text] of Object.entries(files)) write(path.join(source, file), text);
  const { lane, rec } = await D.iterate(run, task, `cp -R ${source}/. .`);
  assert.equal(rec.lane_status, "attesting", JSON.stringify(rec));
  return { lane: lane.lane_id, attest: await D.call("assign_lane_attest", { run_id: run.run_id, lane_id: lane.lane_id }) };
}

async function answerReview(run, { lane, attest }, ...lines) {
  write(attest.output_file, `${lines.join("\n")}\n`);
  return D.call("record_lane_attest", { run_id: run.run_id, lane_id: lane });
}

async function mergeWave(run) {
  const merged = await D.merge(run);
  assert.equal(merged.all_checks_passed, true, JSON.stringify(merged.failing));
  D.gateOpen(run);
}

async function buildWithOpenFlag() {
  const dir = path.join(env.root, "build");
  const claims = ["AC-1", "P-1.1", "T-1", "AC-2", "P-2.1", "T-2"];
  installFakeDocker(env.root, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(claims) });
  const plan = path.join(dir, "build.plan.md");
  write(plan, PLAN);
  write(path.join(dir, "build.md"), SPEC);
  const run = await createNewRulesBuild(tools, dir, {
    repo: makeRepo(dir, "repo", { stateDir: env.stateDir, files: { [FLAGGED]: GOOD } }),
    plan,
    runtime: runtimeFor(["AC-1", "P-1.1", "AC-2", "P-2.1"]),
    params: { lane_iter_cap: 1 },
  });
  const weakened = await startTask(run, dir, "T-1", { "src/f1.txt": "ok\n", [FLAGGED]: WEAK });
  await answerReview(run, weakened, "FLAG J-1: PROBLEM — an assertion was dropped", "ATTEST T-1: PARTIAL — restore the test");
  await D.call("resolve_task", { run_id: run.run_id, task_id: "T-1", resolution: "accepted", reason: "ship it" });
  await mergeWave(run);
  const later = await startTask(run, dir, "T-2", { "src/f2.txt": "ok\n", [FLAGGED]: `// T-2\n${WEAK}` });
  return { run, later };
}

async function readReview(run, later, lines) {
  const { lane_status: status } = await answerReview(run, later, ...lines, "", VERDICT);
  const { attest: verdict, earlier_flags: answers } = laneOf(run, "T-2").history.findLast((row) => row.attest);
  return { status, verdict, answers: answers.map(({ name, answer, words }) => ({ name, answer, words })) };
}

async function readAll(run, later, reviews) {
  const readings = {};
  for (const [name, lines] of Object.entries(reviews)) {
    const before = fs.readFileSync(run.state_file);
    readings[name] = await readReview(run, later, lines);
    fs.writeFileSync(run.state_file, before);
  }
  return readings;
}

let made;
const quotingBuild = () => (made ??= (async () => {
  const { run, later } = await buildWithOpenFlag();
  const quoted = await readAll(run, later, QUOTED);
  const besideQuote = await readAll(run, later, NOTHING_ELSE_HELPS);
  const merged = await readReview(run, later, [
    ...QUOTED["image, inline"], "", ...QUOTED["link, inline"], "", ...QUOTED["title of an image"],
  ]);
  await mergeWave(run);
  return { run, quoted, besideQuote, merged };
})());

const NO_ANSWER = { status: "done", verdict: "FIXED", answers: [{ name: FLAG, answer: null, words: null }] };
const noAnswerToAny = (reviews) => Object.fromEntries(Object.keys(reviews).map((name) => [name, NO_ANSWER]));

test("P-1.1 ki-2 an OK quoted in an image description, a link text or a title is no answer", async () => {
  const { quoted } = await quotingBuild();
  assert.deepEqual(quoted, noAnswerToAny(QUOTED));
});

test("P-1.3 ki-2 nothing else in a review makes its quoted OK count", async () => {
  const { besideQuote } = await quotingBuild();
  assert.deepEqual(besideQuote, noAnswerToAny(NOTHING_ELSE_HELPS));
});

test("P-1.2 ki-2 after a review that only quotes the OK the clause stays blocked and the build cannot close as complete", async () => {
  const { run, merged } = await quotingBuild();
  assert.deepEqual(merged, NO_ANSWER);
  const { contract_obligations: clauses } = await D.call("impl_status", { run_id: run.run_id });
  const { status, reason } = clauses.find(({ id }) => id === "AC-1.E1");
  assert.equal(status, "blocked");
  assert.ok(reason.includes(FLAG), reason);
  await assert.rejects(D.call("close_impl_run", { run_id: run.run_id, outcome: "complete" }), ({ message }) => {
    assert.ok(message.includes("contract obligations outstanding"), message);
    assert.ok(message.includes("AC-1.E1 (blocked)"), message);
    return true;
  });
});

test("ki-2 the description of record_lane_attest names every place where an OK does not count", () => {
  assert.ok(tools.record_lane_attest.description.includes("decides the verdict and outside code, images, links and titles"));
});
