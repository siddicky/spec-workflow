// The tracker stores remote ref DIFFS, not snapshots: each distinct ls-remote text is written once beside tracker.json
// (remote-refs/<sha256>.txt) and the tracker keeps a compact ref { sha256, refs, file }, or null when ls-remote failed.
// Offline: the remote is a local bare repository.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rt-ref-diffs-"));
process.env.REVIEW_TRACKER_NO_STDIO = "1";
process.env.REVIEW_TRACKER_STATE_DIR = path.join(root, "state");
process.env.REVIEW_TRACKER_JEV_FAKE = "1";
const { tools, setLegacyRules } = await import("../server/review-tracker.mjs");
setLegacyRules(true); // these builds have no runtime and no recipe: old rules (PD-1)
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v)); };
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`PASS: ${name}`); };
const call = async (name, args) => tools[name].run(args);
const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");
const SHA = /^[0-9a-f]{64}$/;
// what the server stores for a remote: the sorted ls-remote lines, no trailing newline
const lsRemote = (url) => git(root, "ls-remote", url).split("\n").filter(Boolean).sort().join("\n");

const plan = (name, body = "") => {
  const file = path.join(root, `${name}.plan.md`);
  write(file, `# fixture\n> Status: APPROVED by user\n\n${body}## Steps\n\n1. **Preserve existing readme.** Files: \`README.md\`.\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] \`test -f README.md\` |\n\n## Verification\n\n- \`test -f README.md\`\n`);
  return file;
};
const mkrepo = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.email", "fixture@localhost"); git(dir, "config", "user.name", "fixture");
  write(path.join(dir, "README.md"), "base"); git(dir, "add", "."); git(dir, "-c", "commit.gpgsign=false", "commit", "-qm", "base");
};
const mkremote = (repo, remotePath) => { fs.mkdirSync(remotePath, { recursive: true }); git(remotePath, "init", "--bare", "-q"); git(remotePath, "fetch", repo, "main:main"); git(repo, "remote", "add", "origin", remotePath); };
const makeBuild = async (name, { remote = true } = {}) => {
  const repo = path.join(root, name); mkrepo(repo);
  const remotePath = path.join(root, `${name}-remote`);
  if (remote) mkremote(repo, remotePath);
  const build = await call("create_impl_run", { plan_path: plan(name), repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } });
  await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
  await call("route_wave", { run_id: build.run_id, candidates: [] });
  return { build, repo, remotePath, dir: path.dirname(build.state_file), sidecars: path.join(path.dirname(build.state_file), "remote-refs") };
};
const runMerge = async (build, assignment = null) => {
  const a = assignment ?? await call("assign_wave_merge", { run_id: build.run_id });
  const run = spawnSync("/bin/sh", ["-c", a.command], { encoding: "utf8", timeout: 60000 });
  assert.equal(run.status, 0, fs.readFileSync(path.join(path.dirname(a.result_path), "wave-merge.err"), "utf8"));
  return { assignment: a, recorded: await call("record_wave_merge", { run_id: build.run_id }) };
};
const merge = async (build, first = false) => runMerge(build, first ? null : await call("retry_wave_verification", { run_id: build.run_id }));
// a commit no run owns, published to the remote under a branch name
let seq = 0;
const publish = (b, branch) => {
  const tree = git(b.repo, "rev-parse", "HEAD^{tree}");
  const sha = git(b.repo, "-c", "commit.gpgsign=false", "commit-tree", tree, "-p", b.build.base_sha, "-m", `external ${++seq}`);
  git(b.repo, "update-ref", `refs/heads/${branch}`, sha); git(b.remotePath, "fetch", b.repo, `${branch}:${branch}`);
  return sha;
};
// every string in the tracker, wherever it sits
const strings = (v, out = []) => { if (typeof v === "string") out.push(v); else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out); return out; };
const inline = (state) => strings(state).filter((s) => s.includes("\trefs/") || s.includes(" refs/heads/"));
const compact = (ref) => { assert.ok(ref && typeof ref === "object", `not a compact ref: ${JSON.stringify(ref)}`); assert.match(ref.sha256, SHA); assert.equal(typeof ref.refs, "number"); assert.equal(ref.file, `remote-refs/${ref.sha256}.txt`); return ref; };
const sidecarOf = (b, ref) => fs.readFileSync(path.join(b.sidecars, `${ref.sha256}.txt`));
const observed = (state, alias = "null") => state.remote_observed[alias];

try {
  const ctx = {};
  await test("a snapshot is written once beside the tracker, content-addressed, and never inline", async () => {
    const b = ctx.a = await makeBuild("diffs");
    const state = read(b.build.state_file);
    const ref = compact(state.remote_refs.origin);
    const bytes = sidecarOf(b, ref);
    assert.equal(bytes.toString("utf8"), lsRemote(b.remotePath)); // exact text: no added newline
    assert.equal(sha256(bytes), ref.sha256); // the name and the field are the hash of the content
    assert.equal(ref.refs, lsRemote(b.remotePath).split("\n").length);
    assert.match(bytes.toString("utf8"), /\trefs\/heads\/main$/m);
    assert.deepEqual(inline(state), []);
    assert.deepEqual(fs.readdirSync(b.sidecars), [`${ref.sha256}.txt`]);
    const noRemote = await makeBuild("no-remote", { remote: false });
    assert.deepEqual(read(noRemote.build.state_file).remote_refs, {});
    assert.equal(fs.existsSync(noRemote.sidecars), false); // nothing to store, nothing written
  });

  await test("an unchanged remote adds no incident and keeps the compact observation", async () => {
    const b = ctx.a, s0 = compact(read(b.build.state_file).remote_refs.origin);
    await merge(b.build, true);
    const state = read(b.build.state_file);
    assert.deepEqual(state.remote_incidents, []);
    assert.deepEqual(observed(state).origin, s0);
    assert.deepEqual(fs.readdirSync(b.sidecars), [`${s0.sha256}.txt`]);
    assert.deepEqual(inline(state), []);
  });

  await test("a ref change records an incident with the per-ref diff and compact before/after", async () => {
    const b = ctx.a, s0 = compact(read(b.build.state_file).remote_refs.origin);
    const external = publish(b, "external");
    const out = await merge(b.build);
    assert.equal(out.recorded.abort, false);
    const state = read(b.build.state_file);
    assert.equal(state.remote_incidents.length, 1);
    const incident = state.remote_incidents[0];
    assert.equal(incident.classification, "possible_publication");
    assert.deepEqual(incident.changes, [{ ref: "refs/heads/external", before: null, after: external }]);
    assert.deepEqual(incident.before, s0);
    const s1 = compact(incident.after);
    assert.notEqual(s1.sha256, s0.sha256);
    assert.equal(s1.sha256, sha256(lsRemote(b.remotePath)));
    assert.equal(sha256(sidecarOf(b, s1)), s1.sha256);
    assert.ok(fs.existsSync(path.join(b.sidecars, `${s0.sha256}.txt`))); // the old snapshot stays: the next diff needs it
    assert.deepEqual(observed(state).origin, s1);
    assert.equal(incident.id, sha256(JSON.stringify([null, "origin", s0.sha256, s1.sha256]))); // hash over the snapshot hashes
    assert.deepEqual(incident.evidence, { run_ref_match: false, matched_run_commits: [] });
    assert.deepEqual(inline(state), []);
    assert.equal(out.recorded.remote_incidents[0].before.sha256, s0.sha256); // the tool output carries the refs, not the text
    assert.ok(!JSON.stringify(out.recorded).includes("\trefs/"));
    assert.equal(out.recorded.remote_holds.length, 1);
    await call("resolve_remote_hold", { run_id: b.build.run_id, incident_id: incident.id, resolution: "external_movement", evidence: "fixture branch published by another actor" });
    assert.equal(read(b.build.state_file).remote_incidents[0].resolution.kind, "external_movement");
  });

  await test("a missing sidecar still records the incident, with changes null and a reason", async () => {
    const b = ctx.a, s1 = compact(observed(read(b.build.state_file)).origin);
    fs.rmSync(path.join(b.sidecars, `${s1.sha256}.txt`));
    const second = publish(b, "second");
    const out = await merge(b.build); // the third merge of this wave: no throw
    assert.equal(out.recorded.abort, false);
    const state = read(b.build.state_file);
    assert.equal(state.remote_incidents.length, 2);
    const incident = state.remote_incidents[1];
    assert.equal(incident.changes, null);
    assert.match(incident.changes_unavailable, /previous snapshot unreadable/);
    assert.equal(incident.classification, "possible_publication"); // still held: the movement is not hidden
    assert.deepEqual(incident.before, s1);
    assert.equal(incident.after.sha256, sha256(lsRemote(b.remotePath)));
    assert.equal(incident.evidence.run_ref_match, null);
    assert.ok(second);
    assert.ok(fs.existsSync(path.join(b.sidecars, `${incident.after.sha256}.txt`)));
    assert.deepEqual(inline(state), []);
  });

  await test("an unavailable remote is null and verification_unavailable; restore compares sha256 values", async () => {
    const b = await makeBuild("outage");
    const s0 = compact(read(b.build.state_file).remote_refs.origin);
    fs.renameSync(b.remotePath, `${b.remotePath}-offline`);
    await merge(b.build, true);
    let state = read(b.build.state_file);
    assert.equal(state.remote_incidents.length, 1);
    const incident = state.remote_incidents[0];
    assert.equal(incident.classification, "verification_unavailable");
    assert.deepEqual(incident.before, s0);
    assert.equal(incident.after, null);
    assert.equal(incident.changes, null);
    assert.equal(incident.changes_unavailable, "remote refs unavailable");
    assert.equal(observed(state).origin, null); // null is kept: it is the unavailable marker
    assert.deepEqual(inline(state), []);
    await assert.rejects(call("resolve_remote_hold", { run_id: b.build.run_id, incident_id: incident.id, resolution: "verification_restored", evidence: "still offline" }), /unavailable/);
    // back online, but a ref moved while it was away: not the pre-outage refs
    fs.renameSync(`${b.remotePath}-offline`, b.remotePath);
    publish(b, "while-away");
    await assert.rejects(call("resolve_remote_hold", { run_id: b.build.run_id, incident_id: incident.id, resolution: "verification_restored", evidence: "back" }), /differ from pre-outage/);
    assert.equal(read(b.build.state_file).remote_incidents[0].resolution, undefined);
    // the ref is gone again: same refs as before the outage
    git(b.remotePath, "update-ref", "-d", "refs/heads/while-away");
    const resolved = await call("resolve_remote_hold", { run_id: b.build.run_id, incident_id: incident.id, resolution: "verification_restored", evidence: "same refs available again" });
    assert.equal(resolved.incident.resolution.kind, "verification_restored");
    state = read(b.build.state_file);
    assert.deepEqual(state.remote_incidents[0].restored_snapshot.origin, s0);
    assert.deepEqual(observed(state).origin, s0);
    assert.deepEqual(inline(state), []);
    await merge(b.build);
    assert.equal(read(b.build.state_file).remote_incidents.length, 1);
  });

  // a tracker an older server wrote: every snapshot inline as text
  const legacyState = (b, text) => {
    const state = read(b.build.state_file);
    const grown = `${text}\n${"c".repeat(40)}\trefs/heads/old-branch`;
    state.remote_refs.origin = text;
    state.remote_observed = { null: { origin: text } };
    state.remote_incidents = [{ id: "legacy-incident", repo: null, remote: "origin", before: text, after: grown, changes: [{ ref: "refs/heads/old-branch", before: null, after: "c".repeat(40) }], classification: "possible_publication", observed_at: "2026-11-01T00:00:00.000Z", evidence: { run_ref_match: false, matched_run_commits: [] }, resolution: { kind: "external_movement", evidence: "known", at: "2026-11-01T00:00:00.000Z", retained_risk: false }, restored_snapshot: { origin: text } }];
    write(b.build.state_file, state);
    fs.rmSync(b.sidecars, { recursive: true, force: true });
    return grown;
  };
  const stateText = (b) => fs.readFileSync(b.build.state_file, "utf8");

  await test("a legacy tracker with an unchanged remote adds no incident and migrates to compact refs", async () => {
    const b = await makeBuild("legacy-same");
    const text = lsRemote(b.remotePath), grown = legacyState(b, text);
    assert.ok(stateText(b).includes("\\trefs/heads/main")); // the fixture really is inline
    await call("impl_status", { run_id: b.build.run_id }); // any read normalises the run, and moves the text to sidecars
    assert.ok(fs.existsSync(path.join(b.sidecars, `${sha256(text)}.txt`)));
    await merge(b.build, true);
    const state = read(b.build.state_file);
    assert.equal(state.remote_incidents.length, 1); // the remote did not move: no new incident
    const legacy = state.remote_incidents[0];
    assert.equal(legacy.id, "legacy-incident"); // ids are not recomputed
    assert.equal(compact(legacy.before).sha256, sha256(text));
    assert.equal(compact(legacy.after).sha256, sha256(grown));
    assert.deepEqual(legacy.changes, [{ ref: "refs/heads/old-branch", before: null, after: "c".repeat(40) }]);
    assert.equal(compact(legacy.restored_snapshot.origin).sha256, sha256(text));
    assert.equal(compact(state.remote_refs.origin).sha256, sha256(text));
    assert.equal(compact(observed(state).origin).sha256, sha256(text));
    assert.equal(sidecarOf(b, legacy.after).toString("utf8"), grown);
    assert.deepEqual(inline(state), []);
    assert.ok(!stateText(b).includes("\\trefs/")); // no snapshot text anywhere in tracker.json
    // and a real change is still caught, diffed against the migrated text
    const external = publish(b, "external");
    await merge(b.build);
    const after = read(b.build.state_file);
    assert.equal(after.remote_incidents.length, 2);
    assert.deepEqual(after.remote_incidents[1].changes, [{ ref: "refs/heads/external", before: null, after: external }]);
    assert.equal(after.remote_incidents[1].before.sha256, sha256(text));
    assert.deepEqual(inline(after), []);
  });

  await test("inline snapshots that cannot be migrated are still read: diffed as text, then stored compact", async () => {
    const b = await makeBuild("legacy-blocked");
    const text = lsRemote(b.remotePath);
    legacyState(b, text);
    fs.writeFileSync(b.sidecars, "a file where the directory belongs: no sidecar can be written");
    const external = publish(b, "external");
    const out = await merge(b.build, true); // no throw
    assert.equal(out.recorded.abort, false);
    const state = read(b.build.state_file);
    assert.equal(state.remote_incidents.length, 2);
    const incident = state.remote_incidents[1];
    assert.deepEqual(incident.changes, [{ ref: "refs/heads/external", before: null, after: external }]); // from the string
    assert.deepEqual(incident.before, { sha256: sha256(text), refs: text.split("\n").length, file: `remote-refs/${sha256(text)}.txt` });
    compact(incident.after);
    assert.deepEqual(observed(state).origin, incident.after); // remote_observed is compact on its next write
    assert.equal(typeof state.remote_refs.origin, "string"); // the creation-time text stays until a sidecar can be written
  });

  await test("a workspace run keeps its sidecars in the run directory", async () => {
    const ws = path.join(root, "ws");
    for (const alias of ["api", "web"]) { mkrepo(path.join(ws, alias)); mkremote(path.join(ws, alias), path.join(root, `ws-${alias}-remote`)); }
    write(path.join(ws, ".spec-workspace.json"), { id: "fixture", repos: {} });
    const planPath = path.join(ws, ".claude", "specs", "ws.plan.md");
    write(planPath, "# ws\n> Status: APPROVED by user\n\n## Repos\n- `api` — backend\n- `web` — frontend\n\n## Steps\n\n1. **Keep api readme.** Files: `README.md`.\n   Repo: api\n   Depends on: none\n2. **Keep web readme.** Files: `README.md`.\n   Repo: web\n   Depends on: none\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [existing] `test -f README.md` |\n| AC-2 | 2 | [static_assertion] [existing] `test -f README.md` |\n\n## Verification\n\n- [api] `test -f README.md`\n");
    const build = await call("create_impl_run", { plan_path: planPath, workspace: ws, path_env: process.env.PATH });
    const dir = path.dirname(build.state_file), sidecars = path.join(dir, "remote-refs");
    assert.equal(fs.realpathSync(dir), fs.realpathSync(path.join(ws, ".spec-ralph", "runs", build.run_id.slice(2, 10))));
    const state = read(build.state_file);
    for (const alias of ["api", "web"]) {
      const ref = compact(state.repos[alias].remote_refs.origin);
      assert.equal(sha256(fs.readFileSync(path.join(sidecars, `${ref.sha256}.txt`))), ref.sha256);
      assert.equal(ref.sha256, sha256(lsRemote(path.join(root, `ws-${alias}-remote`))));
    }
    assert.deepEqual(inline(state), []);
    // the same snapshot in two repos is one file
    assert.equal(fs.readdirSync(sidecars).length, new Set(["api", "web"].map((a) => state.repos[a].remote_refs.origin.sha256)).size);
    await call("resolve_task", { run_id: build.run_id, task_id: "T-1", resolution: "on_base", reason: "existing behavior" });
    await call("resolve_task", { run_id: build.run_id, task_id: "T-2", resolution: "on_base", reason: "existing behavior" });
    await call("route_wave", { run_id: build.run_id, candidates: [] });
    const web = { repo: path.join(ws, "web"), remotePath: path.join(root, "ws-web-remote"), build: { base_sha: state.repos.web.base_sha } };
    const external = publish(web, "external");
    await runMerge(build);
    const after = read(build.state_file);
    assert.equal(after.remote_incidents.length, 1);
    assert.equal(after.remote_incidents[0].repo, "web");
    assert.deepEqual(after.remote_incidents[0].changes, [{ ref: "refs/heads/external", before: null, after: external }]);
    assert.deepEqual(after.remote_observed.api.origin, state.repos.api.remote_refs.origin);
    compact(after.remote_observed.web.origin);
    assert.deepEqual(inline(after), []);
  });

  console.log(`${passed} passed, 0 failed`);
} finally { if (!process.env.RT_KEEP) fs.rmSync(root, { recursive: true, force: true }); else console.log(`kept ${root}`); }
