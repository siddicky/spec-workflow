// Preflight dispositions and baseline capture (plan step 4, AC-1's preflight pins): the incident-shaped plan, a red-on-base
// typecheck beside a script its first step creates, preflights ready; the typecheck's red run is stored as a container
// baseline next to the pass record; a run that cannot execute is blocked. In-process, with the fake docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, read, git, makeRepo, checkFor, installFakeDocker } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";
import { loadRecipe } from "../server/environment.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-preflight-dispositions-");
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
const dock = installFakeDocker(root, {});

const TYPECHECK = "npm run typecheck";
const SCRIPT = "bash scripts/x/check.sh";
const RED_TSC = "src/a.ts(3,7): error TS2590: Expression produces a union type that is too complex to represent.\nFound 1 error.\n";
const S0 = ["Found <n> error.", "compiler:src/a.ts:TS2590:Expression produces a union type that is too complex to represent."];

// The incident's plan: one step that creates scripts/x/check.sh, and the two Verification commands.
function incidentPlan(name) {
  const text = `# incident fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n### Step 1. Add the check script\nDepends on: none\nFiles: \`src/f1.txt\`, \`scripts/x/check.sh\`\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] \`test -f src/f1.txt\` |\n\n## Verification\n\n- \`${TYPECHECK}\`\n- \`${SCRIPT}\`\n`;
  const file = path.join(root, `${name}.plan.md`);
  write(file, text);
  return file;
}
const callFor = (repo, plan) => ({
  plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, preflight_verification: true,
  runtime: { checks: Object.fromEntries(["AC-1", commandClaim(TYPECHECK), commandClaim(SCRIPT)].map((c) => [c, checkFor(c)])) },
});
const typecheckAnswers = (rule) => ({ exec: [{ when: `echo ${commandClaim(TYPECHECK)}: ok`, ...rule }] });
const verificationOf = (result, cmd) => result.environment.find((e) => e.kind === "verification" && e.item === cmd);
const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const canonical = (value) => Array.isArray(value) ? `[${value.map(canonical).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`
  : JSON.stringify(value);
// the pass record of a repo, found by the set of repos it records, and the baselines file of the same key beside it
const passFileOf = (repo) => fs.readdirSync(path.join(stateDir, "preflight")).filter((f) => f.endsWith(".json"))
  .map((f) => path.join(stateDir, "preflight", f)).find((f) => JSON.stringify(read(f).repos) === JSON.stringify([repo]));

let incident = null;
test("P-1.1 the incident-shaped plan preflights ready: the red-on-base typecheck is baseline-captured and the task-produced script is deferred on T-1 with no probe", async () => {
  const repo = makeRepo(root, "p11", { stateDir });
  const plan = incidentPlan("p11");
  dock.setControl(typecheckAnswers({ status: 2, stdout: RED_TSC }));
  const before = dock.calls().length;
  const result = await tools.preflight_impl_run.run(callFor(repo, plan));
  assert.equal(result.ready, true, JSON.stringify(result));
  const typecheck = verificationOf(result, TYPECHECK);
  assert.equal(typecheck.disposition, "baseline-captured");
  assert.equal(typecheck.ok, true);
  const script = verificationOf(result, SCRIPT);
  assert.equal(script.disposition, "deferred");
  assert.deepEqual(script.waiting_on, ["T-1"]);
  assert.equal(script.ok, true);
  const execs = dock.calls().slice(before).filter((c) => c.sub === "exec");
  assert.equal(execs.filter((c) => c.argv.join(" ").includes(commandClaim(SCRIPT))).length, 0, "the deferred script is not probed");
  assert.equal(execs.filter((c) => c.argv.join(" ").includes(commandClaim(TYPECHECK))).length, 1);
  incident = { repo, plan };
  dock.setControl({});
});

test("P-1.2 the baselines file beside the pass record holds the typecheck's record and the pass record carries the file's digest", () => {
  assert.ok(incident, "P-1.1 ran first");
  const { repo } = incident;
  const passFile = passFileOf(repo);
  assert.ok(passFile, "a pass record was written");
  const baselinesFile = path.join(stateDir, "baselines", path.basename(passFile));
  const { records } = read(baselinesFile);
  assert.equal(records.length, 1);
  const [record] = records;
  const environment = loadRecipe(repo).sha256;
  const fields = {
    claim: commandClaim(TYPECHECK), base_commit: git(repo, "rev-parse", "HEAD"), sigs: S0, capped: false, truncated: false,
    environment, comparator: 1,
  };
  assert.deepEqual(record, { ...fields, digest: sha256(canonical(fields)) });
  assert.match(record.base_commit, /^[0-9a-f]{40}$/);
  assert.equal(read(passFile).baselines_digest, sha256(fs.readFileSync(baselinesFile)));
});

test("a creation is refused once the baselines file changed after the preflight, and accepted with the file the preflight wrote", async () => {
  assert.ok(incident, "P-1.1 ran first");
  const { repo, plan } = incident;
  const baselinesFile = path.join(stateDir, "baselines", path.basename(passFileOf(repo)));
  const written = fs.readFileSync(baselinesFile);
  const edited = read(baselinesFile);
  edited.records[0].sigs = [];
  write(baselinesFile, edited);
  await assert.rejects(tools.create_impl_run.run(callFor(repo, plan)), /run preflight_impl_run/);
  fs.writeFileSync(baselinesFile, written);
  const build = await tools.create_impl_run.run(callFor(repo, plan));
  assert.match(build.run_id, /^i-/);
});

test("P-1.3 a typecheck run that refuses a connection, prints nothing on exit 2, or runs no test is blocked and the preflight is not ready", async () => {
  const repo = makeRepo(root, "p13", { stateDir });
  const plan = incidentPlan("p13");
  const cases = [
    ["infrastructure", { status: 1, stderr: "Error: connect ECONNREFUSED 127.0.0.1:5432\n" }, /execution-error/],
    ["no signature", { status: 2 }, null],
    ["no test ran", { status: 0, stdout: "# tests 0\n" }, /not-executed/],
  ];
  for (const [label, rule, detail] of cases) {
    dock.setControl(typecheckAnswers(rule));
    const result = await tools.preflight_impl_run.run(callFor(repo, plan));
    const typecheck = verificationOf(result, TYPECHECK);
    assert.equal(typecheck.disposition, "blocked", `${label}: ${JSON.stringify(typecheck)}`);
    assert.equal(typecheck.ok, false, label);
    assert.equal(result.ready, false, label);
    if (detail) assert.match(typecheck.detail, detail, label);
  }
  dock.setControl({});
});

// A plan whose Verification bullets are `bullets` (backticked as given) after one step declaring `files`.
function planWith(name, bullets, files = ["src/f1.txt"]) {
  const text = `# fixture\n> Status: APPROVED by user on 2026-12-04\n\n## Steps\n\n### Step 1. Add a file\nDepends on: none\nFiles: ${files.map((f) => `\`${f}\``).join(", ")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] \`test -f src/f1.txt\` |\n\n## Verification\n\n${bullets.map((b) => `- ${b}`).join("\n")}\n`;
  const file = path.join(root, `${name}.plan.md`);
  write(file, text);
  return file;
}
const baseCall = (repo, plan, runtime, extra = {}) => ({
  plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, preflight_verification: true, runtime, ...extra,
});

test("an active command covered only by a manual procedure, or only by an operator reason, is ready without a probe", async () => {
  const repo = makeRepo(root, "covered", { stateDir });
  const plan = planWith("covered", [`\`${TYPECHECK}\``]);
  const claim = commandClaim(TYPECHECK);
  dock.setControl(typecheckAnswers({ status: 127, stderr: "never asked\n" }));
  const covers = [
    ["manual procedure", { checks: { "AC-1": checkFor("AC-1") }, manual_checks: { [claim]: "run the typecheck by hand" } }, {}],
    ["operator reason", { checks: { "AC-1": checkFor("AC-1") } }, { unprovable: { [claim]: "the typecheck runs only on the release host" } }],
  ];
  for (const [detail, runtime, extra] of covers) {
    const before = dock.calls().length;
    const result = await tools.preflight_impl_run.run(baseCall(repo, plan, runtime, extra));
    const row = verificationOf(result, TYPECHECK);
    assert.equal(row.disposition, "ready", JSON.stringify(row));
    assert.equal(row.ok, true);
    assert.match(row.detail, new RegExp(detail));
    assert.equal(dock.calls().slice(before).filter((c) => c.sub === "exec").length, 0, `${detail}: no probe exec`);
    assert.equal(result.ready, true, JSON.stringify(result));
  }
  dock.setControl({});
});

test("a blocked obligation reports its reason and the preflight is not ready", async () => {
  const repo = makeRepo(root, "blocked", { stateDir });
  const cmd = "./tools/verify.sh";
  const plan = planWith("blocked", [`\`${cmd}\``]);
  const runtime = { checks: Object.fromEntries(["AC-1", commandClaim(cmd)].map((c) => [c, checkFor(c)])) };
  const before = dock.calls().length;
  const result = await tools.preflight_impl_run.run(baseCall(repo, plan, runtime));
  const row = verificationOf(result, cmd);
  assert.ok(row, JSON.stringify(result));
  assert.equal(row.disposition, "blocked");
  assert.equal(row.ok, false);
  assert.match(row.detail, /no declared producer for tools\/verify\.sh/);
  assert.equal(result.ready, false);
  assert.equal(dock.calls().slice(before).filter((c) => c.sub === "exec").length, 0);
});

test("a deferred command whose probe ran red at the base gets no baseline record", async () => {
  const repo = makeRepo(root, "deferred-red", { stateDir, files: { "scripts/existing.sh": "exit 0\n" } });
  const cmd = "bash scripts/existing.sh";
  const claim = commandClaim(cmd);
  const plan = planWith("deferred-red", [`\`${TYPECHECK}\``, `\`${cmd}\` after step 1`]);
  const runtime = { checks: Object.fromEntries(["AC-1", commandClaim(TYPECHECK), claim].map((c) => [c, checkFor(c)])) };
  dock.setControl({ exec: [
    { when: `echo ${commandClaim(TYPECHECK)}: ok`, status: 2, stdout: RED_TSC },
    { when: `echo ${claim}: ok`, status: 1, stdout: "# tests 1\n# pass 0\n# fail 1\n" },
  ] });
  const result = await tools.preflight_impl_run.run(baseCall(repo, plan, runtime));
  assert.equal(result.ready, true, JSON.stringify(result));
  assert.equal(verificationOf(result, cmd).disposition, "deferred");
  const { records } = read(path.join(stateDir, "baselines", path.basename(passFileOf(repo))));
  assert.deepEqual(records.map((r) => r.claim), [commandClaim(TYPECHECK)]);
  dock.setControl({});
});
