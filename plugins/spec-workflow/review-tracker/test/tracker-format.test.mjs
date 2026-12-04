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

// ---- the rule: the format check is the first thing done with a loaded tracker; every path that loads one refuses before it
// reads a field, migrates, archives, adopts or writes, and leaves the file (and the runs index) byte for byte unchanged.
const INDEX = path.join(root, "state", "runs-index.json");
const bytesOf = (...files) => files.map((f) => fs.readFileSync(f));

for (const [label, format, shown] of [["absent", undefined, "none"], ["older", 0, "0"], ["newer", 2, "2"]]) {
  for (const status of ["open", "closed"]) {
    test(`create_run refuses an existing ${status} review tracker with ${label} tracker_format: not migrated, archived, adopted or replaced`, () => {
      const baseDir = path.join(root, `cr-${status}-${label}`);
      const out = tools.create_run.run({ name: `cr-${status}-${label}`, lanes: ["codex"], base_dir: baseDir });
      if (status === "closed") tools.close_run.run({ run_id: out.run_id, reason: "x" });
      const file = out.tracker_file;
      restamp(file, format);
      const version = read(file).server_version;
      const before = bytesOf(file, INDEX);
      assert.throws(() => tools.create_run.run({ name: "again", lanes: ["codex"], base_dir: baseDir }), refusal(file, shown, version));
      assert.deepEqual(bytesOf(file, INDEX), before, "tracker and runs index are byte for byte unchanged");
      assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f !== "tracker.json" && !f.endsWith(".lock")), [], "nothing was archived beside it");
    });
  }

  test(`create_run carry_from refuses a source run whose tracker_format is ${label} and leaves it unchanged`, () => {
    const src = tools.create_run.run({ name: `carry-src-${label}`, lanes: ["codex"], base_dir: path.join(root, `carry-src-${label}`) });
    tools.close_run.run({ run_id: src.run_id, reason: "x" });
    restamp(src.tracker_file, format);
    const before = bytesOf(src.tracker_file, INDEX);
    assert.throws(
      () => tools.create_run.run({ name: "carry", lanes: ["codex"], base_dir: path.join(root, `carry-dst-${label}`), carry_from: src.run_id }),
      refusal(src.tracker_file, shown, read(src.tracker_file).server_version),
    );
    assert.deepEqual(bytesOf(src.tracker_file, INDEX), before);
  });

  test(`lane_stats all_runs skips a tracker with ${label} tracker_format without reading it as a run, and leaves it unchanged`, async () => {
    const review = tools.create_run.run({ name: `stats-${label}`, lanes: ["codex"], base_dir: path.join(root, `stats-${label}`) });
    const impl = await tools.create_impl_run.run(args(fixture(`stats-impl-${label}`)));
    const index = read(INDEX);
    delete index[impl.run_id].kind; // an index entry from before `kind` was recorded: the tracker itself has to be read to tell what it is
    fs.writeFileSync(INDEX, JSON.stringify(index, null, 2));
    restamp(review.tracker_file, format);
    restamp(impl.state_file, format);
    const before = bytesOf(review.tracker_file, impl.state_file);
    const out = tools.lane_stats.run({ all_runs: true });
    for (const [id, file] of [[review.run_id, review.tracker_file], [impl.run_id, impl.state_file]]) {
      const why = out.skipped_runs.find((r) => r.startsWith(`${id}:`));
      assert.match(why ?? "", refusal(file, shown, read(file).server_version), `${id} is refused, not counted`);
    }
    assert.deepEqual(bytesOf(review.tracker_file, impl.state_file), before);
  });

  test(`list_runs does not read a closed tracker with ${label} tracker_format to hide it as empty`, () => {
    const out = tools.create_run.run({ name: `list-${label}`, lanes: ["codex"], base_dir: path.join(root, `list-${label}`) });
    tools.close_run.run({ run_id: out.run_id, reason: "x" });
    const index = read(INDEX);
    delete index[out.run_id].empty; // an index entry from before `empty` was recorded: the tracker would have to be read
    fs.writeFileSync(INDEX, JSON.stringify(index, null, 2));
    restamp(out.tracker_file, format);
    const before = bytesOf(out.tracker_file, INDEX);
    assert.ok(tools.list_runs.run({}).runs.some((r) => r.run_id === out.run_id), "listed as indexed, not hidden from a read of the incompatible tracker");
    assert.deepEqual(bytesOf(out.tracker_file, INDEX), before);
  });

  test(`create_impl_run refuses a closed tracker with ${label} tracker_format instead of archiving it, and leaves the file unchanged`, async () => {
    const f = fixture(`impl-closed-${label}`);
    const out = await tools.create_impl_run.run(args(f));
    const closed = read(out.state_file);
    closed.status = "closed";
    fs.writeFileSync(out.state_file, JSON.stringify(closed, null, 2));
    restamp(out.state_file, format);
    const before = bytesOf(out.state_file, INDEX);
    await assert.rejects(async () => tools.create_impl_run.run(args(f)), refusal(out.state_file, shown, closed.server_version));
    assert.deepEqual(bytesOf(out.state_file, INDEX), before);
    assert.deepEqual(fs.readdirSync(path.dirname(out.state_file)).filter((n) => /^tracker-.*\.json$/.test(n)), [], "nothing was archived");
  });

  test(`reservePort does not read a lane's tracker with ${label} tracker_format: only the grace window holds its port`, async () => {
    const { reservePort } = await import(path.join(SERVER, "ports.mjs"));
    const stateDir = path.join(root, `ports-${label}`);
    const tracker = path.join(root, `ports-${label}.tracker.json`);
    fs.writeFileSync(tracker, JSON.stringify({ tracker_format: format, status: "open", lanes: [{ id: "L-1", status: "running" }] }));
    const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    fs.mkdirSync(stateDir);
    const registry = { version: 1, ports: { 41010: { run_id: "x", lane_id: "L-1", tracker, at: old } } };
    fs.writeFileSync(path.join(stateDir, "ports.json"), JSON.stringify(registry));
    process.env.REVIEW_TRACKER_NO_PORT_PROBE = "1";
    const before = bytesOf(tracker);
    reservePort(stateDir, { run_id: "y", lane_id: "L-2", tracker: "none", trackerFormat: TRACKER_FORMAT });
    const after = JSON.parse(fs.readFileSync(path.join(stateDir, "ports.json"), "utf8"));
    assert.equal(after.ports[41010]?.run_id, "y", "an hour-old entry of an incompatible tracker no longer holds its port, so the next lane gets it");
    assert.deepEqual(bytesOf(tracker), before);
  });
}

// ---- check first, then write: a refused call leaves every file of the run byte for byte unchanged.
const tree = (dir) => {
  const out = {};
  for (const ent of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (ent.isFile() && !ent.name.endsWith(".lock")) {
      const file = path.join(ent.parentPath ?? ent.path, ent.name);
      out[file] = fs.readFileSync(file).toString("base64");
    }
  }
  return out;
};

for (const [label, format, shown] of [["absent", undefined, "none"], ["older", 0, "0"], ["newer", 2, "2"]]) {
  test(`create_run with an artifact_path refuses an existing review tracker with ${label} tracker_format before it writes a plan snapshot`, async () => {
    const baseDir = path.join(root, `snap-${label}`);
    const out = tools.create_run.run({ name: `snap-${label}`, lanes: ["codex"], base_dir: baseDir });
    restamp(out.tracker_file, format);
    const version = read(out.tracker_file).server_version;
    const plan = path.join(root, `snap-${label}.md`);
    fs.writeFileSync(plan, "# plan\n");
    const snapshot = (await import("node:crypto")).createHash("sha256").update(fs.readFileSync(plan)).digest("hex");
    const before = { review: tree(path.join(baseDir, "review-run")), index: bytesOf(INDEX) };
    assert.throws(
      () => tools.create_run.run({ name: "again", lanes: ["codex"], base_dir: baseDir, snapshot, artifact_path: plan }),
      refusal(out.tracker_file, shown, version),
    );
    assert.deepEqual(tree(path.join(baseDir, "review-run")), before.review, "no snapshot or other file was written into the review directory");
    assert.deepEqual(bytesOf(INDEX), before.index);
  });

  for (const [name, params] of [
    ["start_deployment", {}],
    ["run_claim_check", { deployment_id: "a".repeat(32), claim: "check-x", service: "web", argv: ["true"], expected: "ok", observation: "ok" }],
    ["get_deployment_status", {}],
    ["get_deployment_status", { deployment_id: "a".repeat(32) }],
    ["stop_deployment", { deployment_id: "a".repeat(32) }],
  ]) {
    test(`${name}${params.deployment_id ? " (one deployment)" : ""} refuses a run with ${label} tracker_format and leaves the run's deployment files unchanged`, async () => {
      const out = tools.create_run.run({ name: `dep-${name}-${label}`, lanes: ["codex"], base_dir: path.join(root, `dep-${name}-${label}-${params.deployment_id ? 1 : 0}`) });
      restamp(out.tracker_file, format);
      const version = read(out.tracker_file).server_version;
      const dir = path.join(root, "state", "orbstack", out.run_id, "a".repeat(32));
      write(path.join(dir, "deployment.json"), JSON.stringify({ status: "ready", deployment_id: "a".repeat(32), run_id: out.run_id }));
      write(path.join(dir, "source", "file.txt"), "source snapshot");
      const before = { deployments: tree(path.join(root, "state", "orbstack", out.run_id)), tracker: bytesOf(out.tracker_file, INDEX) };
      await assert.rejects(() => tools[name].run({ run_id: out.run_id, ...params }), refusal(out.tracker_file, shown, version));
      assert.deepEqual(tree(path.join(root, "state", "orbstack", out.run_id)), before.deployments);
      assert.deepEqual(bytesOf(out.tracker_file, INDEX), before.tracker);
    });
  }
}
