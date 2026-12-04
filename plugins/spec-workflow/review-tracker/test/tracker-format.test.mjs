// A run's saved state is read only by the state format that wrote it (operator ruling of 2026-12-04). Every tracker the
// server writes carries `tracker_format: TRACKER_FORMAT` (the first value is 1); a tracker whose format is absent or
// different is refused by every tool call that loads it, with one error, before anything is read from it or changed in it.
// Expected values come from that ruling: the field, the number 1, the error's words and an unchanged tracker file.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resetRouting } from "./routing-fixtures.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tracker-format-")));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
resetRouting();
delete process.env.SPEC_RALPH_EXECUTOR_CMD;
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_COMPANION_ROOT = path.join(HERE, "..", "companions");
const { tools, setLegacyRules, TRACKER_FORMAT } = await import(path.join(SERVER, "review-tracker.mjs"));
setLegacyRules(true);

const write = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, v);
};
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const PLAN = `# format plan
> Status: APPROVED by user on 2026-12-04

## Steps

1. **Touch a file.** Files: \`src/a.mjs\`.
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |

## Verification

- \`test -f README.md\`
`;
const fixture = (name) => {
  const repo = path.join(root, name);
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "fixture@localhost");
  git(repo, "config", "user.name", "fixture");
  write(path.join(repo, "README.md"), "base");
  write(path.join(repo, ".gitignore"), ".spec-ralph/\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "base");
  const planFile = path.join(root, `${name}.plan.md`);
  write(planFile, PLAN);
  return { repo, planFile };
};
const args = (f) => ({ plan_path: f.planFile, repo: f.repo, path_env: process.env.PATH, setup_cmds: [], qa_mcp_servers: { playwright: null } });

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// the error the ruling asks for, for a tracker file written by `found` ("none" when the field is absent)
const refusal = (file, found, serverVersion) =>
  new RegExp(
    `tracker ${escape(file)} was written by state format ${found} \\(server ${escape(serverVersion)}\\); this server reads format ${TRACKER_FORMAT} only\\. ` +
      `The run is incompatible with this version: go back to the plugin version that created this run \\(${escape(serverVersion)}\\) to continue it, or start a new run\\.`,
  );

// rewrite the tracker's format field the way an older or newer server would have left it; absent when `format` is undefined
const restamp = (file, format) => {
  const s = read(file);
  if (format === undefined) delete s.tracker_format;
  else s.tracker_format = format;
  fs.writeFileSync(file, JSON.stringify(s, null, 2));
};

test("TRACKER_FORMAT is the integer 1, the first value", () => {
  assert.equal(TRACKER_FORMAT, 1);
});

test("create_impl_run stamps tracker_format on the tracker it writes", async () => {
  const out = await tools.create_impl_run.run(args(fixture("stamp-impl")));
  assert.equal(read(out.state_file).tracker_format, 1);
});

test("create_run stamps tracker_format on the tracker it writes", () => {
  const out = tools.create_run.run({ name: "stamp-review", lanes: ["codex"], base_dir: path.join(root, "stamp-review") });
  assert.equal(read(out.tracker_file).tracker_format, 1);
});

for (const [label, format, shown] of [["absent", undefined, "none"], ["older", 0, "0"], ["newer", 2, "2"]]) {
  test(`impl tools refuse a tracker with ${label} tracker_format and leave the file unchanged`, async () => {
    const out = await tools.create_impl_run.run(args(fixture(`impl-${label}`)));
    const file = out.state_file;
    restamp(file, format);
    const before = fs.readFileSync(file);
    const version = read(file).server_version;
    const calls = {
      impl_status: { run_id: out.run_id },
      route_wave: { run_id: out.run_id, candidates: [{ task_id: "T-1" }] },
      assign_lane_iteration: { run_id: out.run_id, task_id: "T-1" },
      pause_impl_run: { run_id: out.run_id, reason: "x" },
      close_impl_run: { run_id: out.run_id, outcome: "aborted" },
    };
    for (const [name, params] of Object.entries(calls)) {
      await assert.rejects(async () => tools[name].run(params), refusal(file, shown, version), `${name} refuses`);
    }
    assert.deepEqual(fs.readFileSync(file), before, "the tracker file is byte for byte unchanged");
  });

  test(`create_impl_run refuses to resume an open run whose tracker_format is ${label}, and leaves the file unchanged`, async () => {
    const f = fixture(`resume-${label}`);
    const out = await tools.create_impl_run.run(args(f));
    restamp(out.state_file, format);
    const before = fs.readFileSync(out.state_file);
    await assert.rejects(async () => tools.create_impl_run.run(args(f)), refusal(out.state_file, shown, read(out.state_file).server_version));
    assert.deepEqual(fs.readFileSync(out.state_file), before);
  });

  test(`review tools refuse a tracker with ${label} tracker_format and leave the file unchanged`, () => {
    const out = tools.create_run.run({ name: `review-${label}`, lanes: ["codex"], base_dir: path.join(root, `review-${label}`) });
    const file = out.tracker_file;
    restamp(file, format);
    const before = fs.readFileSync(file);
    const version = read(file).server_version;
    for (const name of ["get_run", "gate_status", "next_cycle", "close_run"]) {
      assert.throws(() => tools[name].run({ run_id: out.run_id, snapshot: "s2", reason: "x" }), refusal(file, shown, version), `${name} refuses`);
    }
    assert.deepEqual(fs.readFileSync(file), before);
  });
}

test("a tracker with the current format is read", async () => {
  const out = await tools.create_impl_run.run(args(fixture("current")));
  assert.equal((await tools.impl_status.run({ run_id: out.run_id })).run_id, out.run_id);
  const review = tools.create_run.run({ name: "current-review", lanes: ["codex"], base_dir: path.join(root, "current-review") });
  assert.equal(tools.get_run.run({ run_id: review.run_id }).run_id, review.run_id);
});
