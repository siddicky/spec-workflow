// The integrated scenario (P-25.1 to P-25.3): one two-criterion plan walked through the new rules in a temp repo, with the
// fake docker standing in for Docker and the real lane / merge / gate runners under scripted executors. One shared driver
// runs the walk once; each test reads its own pin's part of the result. New-rules only: never calls the old-rules setter.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  tmpRoot, write, read, makeRepo, installRecipe, recipeFor, runtimeFor, claimsOf, execRules, createNewRulesBuild, refused, installFakeDocker, drivers,
} from "./helpers/realign.mjs";
import { loadRecipe, RECIPE_DIR, RECIPE_FILE } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-realign-e2e-");
const stateDir = path.join(root, "state");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
delete process.env.TYPESAFE_API_KEY;
delete process.env.REVIEW_TRACKER_JEV_FAKE;
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER, "companions"),
});
const { tools } = await import("../server/review-tracker.mjs");
const CLAIMS = claimsOf({ steps: 2 });
const dock = installFakeDocker(root, { exec: execRules(CLAIMS) });
const D = drivers(tools);
const APPROVE = path.join(TRACKER, "bin", "approve-environment.mjs");
const NOT_FROM_RECIPE = /not started from the approved recipe/;

// a two-step plan, one criterion each; step 2 depends on step 1 and builds on step 1's file and on the base's README.md
const PLAN = `# e2e fixture plan
> Status: APPROVED by user on 2026-11-20

## Steps

1. **Add file 1.**
   Depends on: none
   Builds on: \`README.md\`
   Files: \`src/f1.txt\`

2. **Add file 2.**
   Depends on: step 1
   Builds on: \`README.md\`, \`src/f1.txt\`
   Files: \`src/f2.txt\`

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [new] \`test -f src/f1.txt\` |
| AC-2 | 2 | [static_assertion] [new] \`test -f src/f2.txt\` |
`;

const completeClose = (run) => D.call("close_impl_run", { run_id: run.run_id, outcome: "complete", reason: "fixture" });

// rewrite the receipts of one claim in the run's state directory; returns the undo
function rewriteReceipts(run, claim, change) {
  const dir = path.join(stateDir, "orbstack", run.run_id);
  const originals = new Map();
  for (const file of fs.readdirSync(dir).filter((f) => /^E-[0-9a-f]{32}\.json$/.test(f))) {
    const receipt = read(path.join(dir, file));
    if (receipt.claim !== claim) continue;
    originals.set(file, fs.readFileSync(path.join(dir, file), "utf8"));
    change(receipt);
    write(path.join(dir, file), receipt);
  }
  assert.ok(originals.size > 0, `receipts of ${claim} exist`);
  return () => { for (const [file, text] of originals) fs.writeFileSync(path.join(dir, file), text); };
}

// The scenario, run once. Every step records what a pin needs; nothing is asserted about a pin here beyond what the walk needs.
let walked;
const scenario = () => (walked ??= (async () => {
  const out = {};
  const repo = makeRepo(root, "e2e", { stateDir, recipe: "unapproved" });
  const planFile = path.join(root, "e2e.plan.md");
  write(planFile, PLAN);
  out.repo = repo;

  // 1. creation while the recipe is unapproved: refused, and the message names the approval command
  out.unapprovedMessage = await refused(createNewRulesBuild(tools, root, { name: "e2e", repo, plan: planFile, plan_opts: { steps: 2 } }));
  out.runDirAfterRefusal = fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json"));

  // 2. the operator approves (through the module the approval command uses), the preflight passes, the build is created
  installRecipe(repo, stateDir, { recipe: recipeFor(), approve: true });
  out.approvedHash = loadRecipe(repo).sha256;
  // approval alone is not enough: the same creation call without a preflight pass is refused, and creates nothing
  out.noPreflightMessage = await refused(tools.create_impl_run.run({
    plan_path: planFile, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(CLAIMS),
  }));
  out.runDirAfterNoPreflight = fs.existsSync(path.join(repo, ".spec-ralph", "tracker.json"));
  const build = await createNewRulesBuild(tools, root, { name: "e2e", repo, plan: planFile, plan_opts: { steps: 2 } });
  out.build = build;
  out.state = read(build.state_file);

  // 3. two waves of scripted lanes (step 2 depends on step 1), each merged and gated
  const wave = async (task, n) => {
    await D.call("route_wave", { run_id: build.run_id, candidates: [{ task_id: task }] });
    const { lane } = await D.iterate(build, task, `mkdir -p src && echo ${n} > src/f${n}.txt`);
    await D.attest(build, lane.lane_id, task);
    const merged = await D.merge(build);
    assert.equal(merged.all_checks_passed, true);
    await D.gateReview(build);
  };
  await wave("T-1", 1);
  await wave("T-2", 2);

  // 4. complete while AC-2's receipts are not from the recipe's deployment: refused; once every criterion has one: accepted
  const restore = rewriteReceipts(build, "AC-2", (r) => { r.environment_sha256 = "0".repeat(64); });
  out.refusedComplete = await refused(completeClose(build));
  out.outcomeAfterRefusal = read(build.state_file).outcome;
  restore();
  await completeClose(build);
  out.final = read(build.state_file);
  out.report = fs.readFileSync(path.join(path.dirname(build.state_file), "report.md"), "utf8");
  return out;
})());

test("P-25.1 creation is refused while the recipe is unapproved and names the command; after approval and a passing preflight the build is created with rules: 2 and every step's Builds on: line has no problem", async () => {
  const s = await scenario();
  // the whole command, with this scenario's repo (the one the driver created) as its argument
  const command = `node '${APPROVE}' '${s.repo}'`;
  assert.ok(s.unapprovedMessage.includes(command), `the message names the whole approval command ${command}: ${s.unapprovedMessage}`);
  assert.equal(path.basename(s.repo), "e2e");
  assert.match(s.unapprovedMessage, /no approval record/);
  assert.equal(s.runDirAfterRefusal, false, "nothing was created by the refusal");
  assert.match(s.noPreflightMessage, /no preflight pass matches/, "an approved recipe without a preflight pass is still refused");
  assert.doesNotMatch(s.noPreflightMessage, /no approval record/, "the refusal is about the preflight, not the approval");
  assert.equal(s.runDirAfterNoPreflight, false, "nothing was created without a preflight");

  assert.equal(s.build.rules, 2);
  assert.equal(s.state.rules, 2);
  assert.equal(s.state.rules_note, undefined);
  assert.deepEqual((s.state.warnings ?? []).filter((w) => /Builds on|step \d/.test(w)), [], "no step has a Builds on: warning or problem");
  assert.ok(JSON.stringify(s.state.environment).includes(s.approvedHash), "the recipe's hash is stored at creation");
  assert.deepEqual(s.state.tasks.map((t) => t.builds_on), [["README.md"], ["README.md", "src/f1.txt"]], "each step's Builds on: paths are stored");
  assert.deepEqual(s.state.tasks.map((t) => t.depends_on), [[], ["T-1"]]);
  assert.ok(fs.existsSync(path.join(s.repo, RECIPE_DIR, RECIPE_FILE)));
});

test("P-25.2 complete is refused while one of the two criteria has no receipt from the recipe's deployment, and accepted once both have one", async () => {
  const s = await scenario();
  assert.match(s.refusedComplete, NOT_FROM_RECIPE);
  assert.match(s.refusedComplete, /receipt for AC-2 on [^.]*not started from the approved recipe/, "the refusal names AC-2 as the criterion with the foreign receipt");
  assert.doesNotMatch(s.refusedComplete, /AC-1\b/, "AC-1's receipts are fine, so it is not named");
  assert.notEqual(s.outcomeAfterRefusal, "complete", "the refused close changed nothing");
  assert.equal(s.final.outcome, "complete");
  const last = s.final.waves.filter((w) => w.merge).at(-1).merge;
  assert.deepEqual(Object.keys(last.runtime_evidence).sort(), ["AC-1", "AC-2"], "a receipt for every criterion on the last merge");
  for (const [ac, id] of Object.entries(last.runtime_evidence)) {
    const receipt = read(path.join(stateDir, "orbstack", s.build.run_id, `${id}.json`));
    assert.equal(receipt.claim, ac);
    assert.equal(receipt.environment_sha256, s.approvedHash, `${ac}'s receipt is from the recipe's deployment`);
  }
});

test("P-25.3 the report opens with the proof table naming, for each of the two criteria, its receipt id and revision", async () => {
  const s = await scenario();
  const lines = s.report.split("\n");
  assert.match(lines[0], /^# spec-ralph report:/);
  // position: the first section heading after the title is "## Proof", with nothing but blank lines between them
  const headings = lines.map((l, i) => [l, i]).filter(([l]) => /^## /.test(l));
  assert.equal(headings[0]?.[0], "## Proof", `the first section is the proof section, not ${headings[0]?.[0]}`);
  const start = headings[0][1];
  assert.ok(lines.slice(1, start).every((l) => l.trim() === ""), "nothing but blank lines sits between the title and the proof section");
  const end = headings[1]?.[1] ?? lines.length;
  assert.equal(headings[1]?.[0], "## Waves", "the next section follows the proof section");
  const criterionRows = (from, to) => lines.slice(from, to).filter((l) => /^\| AC-\d/.test(l));
  const last = s.final.waves.filter((w) => w.merge).at(-1).merge;
  assert.match(last.head_sha, /^[0-9a-f]{40}$/);
  const planOrder = [...PLAN.matchAll(/^\| (AC-\d+) \|/gm)].map((m) => m[1]);
  assert.deepEqual(planOrder, ["AC-1", "AC-2"]);
  // the proof section's table, parsed: header row, separator row, then exactly one row per criterion
  const section = lines.slice(start + 1, end);
  const isRow = (l) => /^\|.*\|\s*$/.test(l);
  const cells = (l) => l.trim().slice(1, -1).split("|").map((c) => c.trim());
  const first = section.findIndex(isRow);
  assert.ok(first >= 0, "the proof section holds a table");
  const table = [];
  for (let i = first; i < section.length && isRow(section[i]); i++) table.push(section[i]);
  assert.equal(table.length, 2 + planOrder.length, "header, separator and one row per criterion");
  assert.deepEqual(cells(table[0]), ["Criterion", "Proof", "Revision"]);
  const separator = cells(table[1]);
  assert.equal(separator.length, 3);
  assert.ok(separator.every((c) => /^:?-{3,}:?$/.test(c)), `the second row is a separator row: ${table[1]}`);
  const rows = table.slice(2).map(cells);
  assert.ok(rows.every((r) => r.length === 3), "each criterion row has three cells");
  assert.deepEqual(rows.map((r) => r[0]), planOrder, "one row per criterion, in plan order");
  assert.deepEqual(Object.keys(last.runtime_evidence).sort(), planOrder, "the last merge recorded a receipt per criterion");
  for (const [ac, proof, revision] of rows) {
    assert.match(last.runtime_evidence[ac], /^E-[0-9a-f]{32}$/);
    assert.equal(proof, `\`${last.runtime_evidence[ac]}\``, `${ac}: the proof cell is its receipt id`);
    assert.equal(revision, last.head_sha, `${ac}: the revision cell is the integration head`);
  }
  assert.equal(new Set(rows.map((r) => r[1])).size, rows.length, "each criterion has its own receipt");
  assert.deepEqual(criterionRows(0, start), [], "no criterion row before the proof section");
  assert.deepEqual(criterionRows(end, lines.length), [], "no criterion row after the proof section");
});
