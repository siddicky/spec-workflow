// Preflight of deferred Verification obligations (plan step 4, AC-8): an `after step N` suffix and a missing named path both
// defer a bullet on its producers; a deferred bullet whose script exists at the base is probed for executability only, and
// one covered only by a manual procedure or an operator reason is never probed. In-process, with the fake docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tmpRoot, write, makeRepo, checkFor, installFakeDocker, refused } from "./helpers/realign.mjs";
import { commandClaim } from "../server/orbstack.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TRACKER = path.join(HERE, "..");
const root = tmpRoot("rt-preflight-deferral-");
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

// A plan of `steps` steps; step i declares src/f<i>.txt and the paths in extraFiles[i]; `bullets` are written as given.
function writePlanWith(name, { steps, extraFiles = {}, bullets }) {
  const lines = [];
  const rows = [];
  for (let i = 1; i <= steps; i++) {
    const files = [`src/f${i}.txt`, ...(extraFiles[i] ?? [])].map((f) => `\`${f}\``).join(", ");
    lines.push(`### Step ${i}. Add file ${i}\nDepends on: none\nFiles: ${files}\n`);
    rows.push(`| AC-${i} | ${i} | [static_assertion] [new] \`test -f src/f${i}.txt\` |`);
  }
  const text = `# fixture plan\n> Status: APPROVED by user on 2026-11-20\n\n## Steps\n\n${lines.join("\n")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows.join("\n")}\n\n## Verification\n\n${bullets.map((b) => `- ${b}`).join("\n")}\n`;
  const file = path.join(root, `${name}.plan.md`);
  write(file, text);
  return file;
}

const acClaims = (steps) => Array.from({ length: steps }, (_, i) => `AC-${i + 1}`);
const callFor = (repo, plan, { steps, commands, manual = [], reasons = {} }) => {
  const checked = [...acClaims(steps), ...commands.map(commandClaim)].filter((c) => !manual.includes(c) && !Object.hasOwn(reasons, c));
  return {
    plan_path: plan, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, preflight_verification: true,
    runtime: {
      checks: Object.fromEntries(checked.map((c) => [c, checkFor(c)])),
      ...(manual.length ? { manual_checks: Object.fromEntries(manual.map((c) => [c, `run the procedure for ${c}`])) } : {}),
    },
    ...(Object.keys(reasons).length ? { unprovable: reasons } : {}),
  };
};
const verificationOf = (result, cmd) => result.environment.find((e) => e.kind === "verification" && e.item === cmd);
const execsSince = (before, claim) => dock.calls().slice(before).filter((c) => c.sub === "exec" && (claim === undefined || (c.argv ?? []).join(" ").includes(claim)));
const answer = (claim, rule) => ({ when: `echo ${claim}: ok`, ...rule });

test("P-8.1 an `after step 1, step 3` suffix defers an existing script on T-1 and T-3, and a missing path step 2 produces adds T-2", async () => {
  const repo = makeRepo(root, "p81", { stateDir, files: { "scripts/existing.sh": "exit 0\n" } });
  const existing = "bash scripts/existing.sh";
  const made = "bash scripts/made.sh";
  const plan = writePlanWith("p81", {
    steps: 4, extraFiles: { 2: ["scripts/made.sh"] },
    bullets: [`\`${existing}\` after step 1, step 3`, `\`${made}\` after step 1, step 3`],
  });
  dock.setControl({ exec: [
    answer(commandClaim(existing), { status: 0, stdout: `${commandClaim(existing)}: ok\n` }),
    answer(commandClaim(made), { status: 127, stderr: "bash: scripts/made.sh: No such file or directory\n" }),
  ] });
  const before = dock.calls().length;
  const result = await tools.preflight_impl_run.run(callFor(repo, plan, { steps: 4, commands: [existing, made] }));
  assert.equal(result.ready, true, JSON.stringify(result));

  const onExisting = verificationOf(result, existing);
  assert.equal(onExisting.disposition, "deferred");
  assert.deepEqual(onExisting.waiting_on, ["T-1", "T-3"]);
  assert.equal(onExisting.ok, true, JSON.stringify(onExisting));

  const onMade = verificationOf(result, made);
  assert.equal(onMade.disposition, "deferred");
  assert.deepEqual(onMade.waiting_on, ["T-1", "T-2", "T-3"]);
  assert.equal(onMade.ok, true);
  assert.equal(execsSince(before, commandClaim(made)).length, 0, "a bullet whose script is missing at the base is not probed");
  dock.setControl({});
});

test("P-8.2 `bash scripts/x.sh` after step 9 in a 4-step plan is a problem from preflight and from creation", async () => {
  const repo = makeRepo(root, "p82", { stateDir });
  const cmd = "bash scripts/x.sh";
  const plan = writePlanWith("p82", { steps: 4, bullets: [`\`${cmd}\` after step 9`] });
  const call = callFor(repo, plan, { steps: 4, commands: [cmd] });
  const result = await tools.preflight_impl_run.run(call);
  assert.equal(result.ready, false);
  assert.ok(result.problems.some((p) => p.includes("Verification bullet names unknown step 9")), JSON.stringify(result.problems));
  assert.match(await refused(tools.create_impl_run.run(call)), /Verification bullet names unknown step 9/);
});

test("P-8.3 a suffixed existing script is blocked when its probe cannot run and deferred when it ran red; manual or reason coverage defers it with no probe", async () => {
  const repo = makeRepo(root, "p83", { stateDir, files: { "scripts/existing.sh": "exit 0\n" } });
  const cmd = "bash scripts/existing.sh";
  const claim = commandClaim(cmd);
  const plan = writePlanWith("p83", { steps: 2, bullets: [`\`${cmd}\` after step 1`] });
  const call = callFor(repo, plan, { steps: 2, commands: [cmd] });
  const probedAs = async (rule) => {
    dock.setControl({ exec: [answer(claim, rule)] });
    const before = dock.calls().length;
    const result = await tools.preflight_impl_run.run(call);
    assert.equal(execsSince(before, claim).length, 1, "the deferred bullet is probed once for executability");
    return { result, row: verificationOf(result, cmd) };
  };

  const notFound = await probedAs({ status: 127, stderr: "bash: scripts/existing.sh: command not found\n" });
  assert.equal(notFound.row.disposition, "blocked");
  assert.equal(notFound.row.ok, false);
  assert.equal(notFound.result.ready, false);

  const refusedConnection = await probedAs({ status: 1, stderr: "Error: connect ECONNREFUSED 127.0.0.1:5432\n" });
  assert.equal(refusedConnection.row.disposition, "blocked");
  assert.equal(refusedConnection.row.ok, false);

  const red = await probedAs({ status: 1, stdout: "# tests 1\n# pass 0\n# fail 1\n" });
  assert.equal(red.row.disposition, "deferred");
  assert.equal(red.row.ok, true);
  assert.deepEqual(red.row.waiting_on, ["T-1"]);
  assert.equal(red.result.ready, true, JSON.stringify(red.result));

  dock.setControl({ exec: [answer(claim, { status: 127, stderr: "never asked\n" })] });
  for (const [label, cover] of [["manual", { manual: [claim] }], ["reason", { reasons: { [claim]: "runs only on the release host" } }]]) {
    const before = dock.calls().length;
    const result = await tools.preflight_impl_run.run(callFor(repo, plan, { steps: 2, commands: [cmd], ...cover }));
    const row = verificationOf(result, cmd);
    assert.equal(row.disposition, "deferred", `${label}: ${JSON.stringify(row)}`);
    assert.deepEqual(row.waiting_on, ["T-1"]);
    assert.equal(execsSince(before).length, 0, `${label}: no probe exec`);
    assert.equal(result.ready, true, `${label}: ${JSON.stringify(result)}`);
  }
  dock.setControl({});
});
