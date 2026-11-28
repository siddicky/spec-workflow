// guard-maintain.mjs (skills/spec-guard/scripts): drift and check on recorded guards. The recording is done by the real
// guard-record.mjs with the fake checker the other guard tests use (fixtures/tlc/fake-tlc.sh replaying captured TLC output),
// so every guard here is a real manifest entry. The sandbox is a copy of the one in spec-guard.test.mjs: a git repo with a
// committed src/checkout.ts that the tracker file names as `repo`, specs beside it, one model directory per entry.
// Temp directories are under os.tmpdir().
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const TD = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(TD, "../../skills/spec-guard/scripts");
const RECORD = path.join(SCRIPTS, "guard-record.mjs");
const MAINTAIN = path.join(SCRIPTS, "guard-maintain.mjs");
const FX = path.join(TD, "fixtures/tlc");
const TODAY = /\d{4}-\d{2}-\d{2}/;

const KI_FILE = [
  "# Known issues: demo",
  "",
  "| KI | From | Trigger | Signal in production | Fix if it happens | Status |",
  "|---|---|---|---|---|---|",
  "| KI-1 | plan F-009 | process dies between the row write and the Slack call | card still shows buttons | re-send the update | open |",
  "| KI-2 | plan F-011 | a retry after a timeout | two charges | send the same key | hit 2026-11-01: seen once |",
  "| KI-3 | wave 2 gate | a late response | stale total | recompute | open |",
  "",
].join("\n");
const COMPLETE = { kind: "implement", slug: "demo", status: "closed", outcome: "complete" };
const COVERED = "src/checkout.ts";
const SOURCE = "export function retryCharge(key) {\n  return provider.charge({ key });\n}\n";
const GUARD = {
  property: "A retry never charges twice",
  kind: "safety",
  coverage: [{ path: COVERED, symbols: ["retryCharge"] }],
  assumptions: ["The provider honours a key it has seen"],
  negative_control: { correspondence: "unverified" },
};
const PASS = ["Normal.cfg pass-normal", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];
const VIOLATED = ["Normal.cfg normal-violated", "Witness.cfg witness-reached", "Broken.cfg broken-violated"];

const gitIn = (cwd, ...args) => {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "spec-guard-maintain-"));
  const specs = path.join(root, "specs");
  fs.mkdirSync(specs);
  fs.writeFileSync(path.join(specs, "demo.known-issues.md"), KI_FILE);
  const repo = path.join(root, "repo");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, COVERED), SOURCE);
  gitIn(repo, "init", "-q");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-qm", "base");
  const tracker = path.join(root, "tracker.json");
  fs.writeFileSync(tracker, JSON.stringify({ ...COMPLETE, repo }));
  const log = path.join(root, "markers.log");
  const wrapper = path.join(root, "checker.sh");
  fs.writeFileSync(
    wrapper,
    `#!/bin/sh\nprintf '%s\\n' "$(cat entry.marker 2>/dev/null || echo NO-MARKER)" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(path.join(FX, "fake-tlc.sh"))} "$@"\n`,
    { mode: 0o755 },
  );
  // the checker's environment, for the recording script and for guard-maintain.mjs check, which passes its own on
  const env = { ...process.env, TLC_CMD: wrapper, FAKE_FIXTURES: path.join(FX, "captured"), TMPDIR: root };
  const model = (id, replay) => {
    const dir = path.join(specs, "demo.guards", id);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(path.join(FX, "checkout"))) fs.copyFileSync(path.join(FX, "checkout", f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "replay.map"), replay.join("\n") + "\n");
    fs.writeFileSync(path.join(dir, "entry.marker"), `${id}\n`);
    fs.writeFileSync(path.join(dir, "guard.json"), JSON.stringify(GUARD, null, 2));
    return dir;
  };
  // extraEnv: variables that replace the checker's environment for this one recording (TLC_CMD pointing nowhere, say)
  const record = (id, dir, extraEnv = {}) => {
    const r = spawnSync("node", [RECORD, specs, "demo", id, dir, tracker], { encoding: "utf8", env: { ...env, ...extraEnv } });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  // guard-maintain.mjs <args...> with the sandbox's specs directory, slug and tracker file
  const maintain = (cmd, ...flags) => {
    const r = spawnSync("node", [MAINTAIN, cmd, specs, "demo", tracker, ...flags], { encoding: "utf8", env });
    return { rc: r.status, out: r.stdout, err: r.stderr };
  };
  // a guard recorded and passing: the model directory and the manifest entry
  const recorded = (replay = PASS, id = "KI-2") => {
    const dir = model(id, replay);
    const r = record(id, dir);
    assert.equal(r.rc, replay === PASS ? 0 : 1, r.err);
    return dir;
  };
  const commit = (files, msg = "change") => {
    for (const [f, text] of Object.entries(files)) {
      if (text === null) fs.rmSync(path.join(repo, f));
      else {
        fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
        fs.writeFileSync(path.join(repo, f), text);
      }
    }
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-qm", msg);
    return gitIn(repo, "rev-parse", "HEAD");
  };
  const head = () => gitIn(repo, "rev-parse", "HEAD");
  const manifest = () => JSON.parse(fs.readFileSync(path.join(specs, "demo.guards.json"), "utf8"));
  const entry = (id = "KI-2") => manifest().guards.find((g) => g.known_issue === id);
  const read = (f) => fs.readFileSync(path.join(specs, f), "utf8");
  const markers = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []);
  return { root, specs, repo, tracker, model, record, maintain, recorded, commit, head, manifest, entry, read, markers, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

const section = (text, id) => {
  const m = new RegExp(`^## ${id}\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, "m").exec(text);
  return m ? m[0] : null;
};
const row = (text, id) => text.split("\n").find((l) => l.startsWith(`| ${id} |`));

test("P-31.1 drift right after a recording: every guard is current, exit 0, nothing written", () => {
  const s = sandbox();
  try {
    s.recorded();
    const manifest = fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8");
    const r = s.maintain("drift");
    assert.equal(r.rc, 0, r.out + r.err);
    assert.match(r.out, /^KI-2 current \(model_checked \d{4}-\d{2}-\d{2}\): A retry never charges twice$/m);
    assert.doesNotMatch(r.out, /stale/);
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8"), manifest);
  } finally { s.done(); }
});

test("P-31.2 a covered file edited and committed: drift exits 2 naming the file and what to read; without --write nothing is written", () => {
  const s = sandbox();
  try {
    s.recorded();
    const synced = s.head();
    s.commit({ [COVERED]: `${SOURCE}// retries are capped at 3\n` });
    const manifest = fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8");
    const ki = s.read("demo.known-issues.md");
    const r = s.maintain("drift");
    assert.equal(r.rc, 2, r.out + r.err);
    assert.match(r.out, /^KI-2 stale: src\/checkout\.ts changed$/m);
    assert.ok(r.out.includes(`  read: git -C ${s.repo} diff ${synced}..HEAD -- src/checkout.ts`), r.out);
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8"), manifest, "a drift report writes nothing");
    assert.equal(s.read("demo.known-issues.md"), ki);
  } finally { s.done(); }
});

test("P-31.3 drift --write marks the guard stale: the earlier result is kept, the synced revisions do not move, the Status cell and the section say so", () => {
  const s = sandbox();
  try {
    s.recorded();
    const before = s.entry();
    s.commit({ [COVERED]: `${SOURCE}// retries are capped at 3\n` });
    const r = s.maintain("drift", "--write");
    assert.equal(r.rc, 2, r.out + r.err);
    const g = s.entry();
    assert.equal(g.status, "stale");
    assert.match(g.stale_reason, /^drift: src\/checkout\.ts changed$/);
    assert.equal(g.last_verified.status, "model_checked", "the earlier pass is kept");
    assert.deepEqual(g.last_verified.synchronized_revisions, before.synchronized_revisions);
    assert.deepEqual(g.synchronized_revisions, before.synchronized_revisions, "the synced revisions are not advanced");
    assert.notEqual(g.synchronized_revisions["."], s.head());
    assert.deepEqual(g.coverage, before.coverage, "the recorded hashes are the ones from the recording");
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guard stale \d{4}-\d{2}-\d{2} \|$/);
    const sec = section(s.read("demo.guards.md"), "KI-2");
    assert.match(sec, /^- Result: stale$/m);
    assert.match(sec, /^- Stale: drift: src\/checkout\.ts changed$/m);
    assert.match(sec, /^- Last result: pass on \d{4}-\d{2}-\d{2}$/m);
    // a second --write of the same drift changes nothing
    const manifest = fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8");
    assert.equal(s.maintain("drift", "--write").rc, 2);
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8"), manifest);
    // the other rows of the known-issues file are as they were
    const others = (t) => t.split("\n").filter((l) => !l.startsWith("| KI-2 |"));
    assert.deepEqual(others(s.read("demo.known-issues.md")), others(KI_FILE));
  } finally { s.done(); }
});

test("P-31.4 a covered file that is deleted and committed is reported gone", () => {
  const s = sandbox();
  try {
    s.recorded();
    s.commit({ [COVERED]: null });
    const r = s.maintain("drift");
    assert.equal(r.rc, 2, r.out + r.err);
    assert.match(r.out, /^KI-2 stale: src\/checkout\.ts is gone$/m);
  } finally { s.done(); }
});

test("P-31.5 a covered symbol that is no longer in its file is reported", () => {
  const s = sandbox();
  try {
    s.recorded();
    s.commit({ [COVERED]: "export function chargeOnce(key) {\n  return provider.charge({ key });\n}\n" });
    const r = s.maintain("drift");
    assert.equal(r.rc, 2, r.out + r.err);
    assert.match(r.out, /src\/checkout\.ts no longer has retryCharge/);
    assert.match(r.out, /src\/checkout\.ts changed/);
  } finally { s.done(); }
});

test("P-31.6 a model file edited, or the model directory removed, is reported as the model changing", () => {
  const s = sandbox();
  try {
    const dir = s.recorded();
    fs.appendFileSync(path.join(dir, "Rules.tla"), "\\* a note\n");
    let r = s.maintain("drift");
    assert.equal(r.rc, 2, r.out + r.err);
    assert.match(r.out, /^KI-2 stale: the model in demo\.guards\/KI-2 changed since it was checked$/m);
    assert.doesNotMatch(r.out.split("\n")[0], /src\/checkout\.ts/, "the covered code is as it was: only the model is named as the reason");
    fs.rmSync(dir, { recursive: true });
    r = s.maintain("drift");
    assert.equal(r.rc, 2, r.out + r.err);
    assert.match(r.out, /the model directory demo\.guards\/KI-2 is gone/);
  } finally { s.done(); }
});

test("P-31.7 a stale guard's report lists the other tracked files that name a covered symbol, and the other files that changed", () => {
  const s = sandbox();
  try {
    s.commit({
      "src/ui.ts": "import { retryCharge } from \"./checkout\";\nexport const again = () => retryCharge(\"k\");\n",
      "src/unrelated.ts": "export const nothing = 1;\n",
    }, "a caller");
    s.recorded();
    const synced = s.head();
    s.commit({ [COVERED]: `${SOURCE}// retries are capped at 3\n`, "docs/notes.md": "notes\n" });
    const r = s.maintain("drift");
    assert.equal(r.rc, 2, r.out + r.err);
    assert.match(r.out, /^ {2}retryCharge is also named in: src\/ui\.ts$/m, "the caller outside the covered file is listed");
    assert.doesNotMatch(r.out, /src\/unrelated\.ts/);
    assert.match(r.out, new RegExp(`^ {2}also changed since ${synced.slice(0, 12)}: docs/notes\\.md$`, "m"));
    // a current guard has no such lines
    const s2 = sandbox();
    try {
      s2.commit({ "src/ui.ts": "retryCharge();\n" });
      s2.recorded();
      const ok = s2.maintain("drift");
      assert.equal(ok.rc, 0);
      assert.doesNotMatch(ok.out, /also named in/);
    } finally { s2.done(); }
  } finally { s.done(); }
});

test("P-31.8 check right after a recording: the guard is checked again and holds, exit 0", () => {
  const s = sandbox();
  try {
    s.recorded();
    const ran = s.markers().length;
    const r = s.maintain("check");
    assert.equal(r.rc, 0, r.out + r.err);
    assert.match(r.out, /^KI-2: holds: guard-record: KI-2 pass; Status: guarded \d{4}-\d{2}-\d{2}/m);
    assert.ok(s.markers().length > ran, "the checker ran again (with the environment check was given)");
    assert.equal(s.entry().status, "model_checked");
  } finally { s.done(); }
});

test("P-31.9 check after a drift: the guard is marked stale and not re-run, exit 2, the synced revisions do not advance", () => {
  const s = sandbox();
  try {
    s.recorded();
    const before = s.entry();
    const ran = s.markers().length;
    s.commit({ [COVERED]: `${SOURCE}// retries are capped at 3\n` });
    const r = s.maintain("check");
    assert.equal(r.rc, 2, r.out + r.err);
    assert.match(r.out, /^KI-2: stale \(re-record after updating the model: \/spec-guard demo --maintain\)$/m);
    assert.equal(s.markers().length, ran, "a drifted guard is not checked: its model no longer describes the code");
    const g = s.entry();
    assert.equal(g.status, "stale");
    assert.deepEqual(g.synchronized_revisions, before.synchronized_revisions);
    assert.notEqual(g.synchronized_revisions["."], s.head());
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guard stale \d{4}-\d{2}-\d{2} \|$/);
  } finally { s.done(); }
});

test("P-31.10 re-recording after the edit advances the synced revision to the new HEAD, and drift reports it current again", () => {
  const s = sandbox();
  try {
    const dir = s.recorded();
    const before = s.entry();
    const moved = s.commit({ [COVERED]: `${SOURCE}// retries are capped at 3\n` });
    assert.equal(s.maintain("check").rc, 2);
    assert.equal(s.entry().status, "stale");
    const r = s.record("KI-2", dir); // guard-record without --recheck: the operator has updated the model and records it again
    assert.equal(r.rc, 0, r.err);
    const g = s.entry();
    assert.equal(g.status, "model_checked");
    assert.equal(g.synchronized_revisions["."], moved);
    assert.notEqual(g.synchronized_revisions["."], before.synchronized_revisions["."]);
    assert.notEqual(g.coverage[0].sha256, before.coverage[0].sha256, "bound to the edited file");
    assert.equal(g.stale_reason, undefined, "no stale reason carried over");
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guarded \d{4}-\d{2}-\d{2} \|$/);
    assert.match(section(s.read("demo.guards.md"), "KI-2"), /^- Result: pass$/m);
    const d = s.maintain("drift");
    assert.equal(d.rc, 0, d.out + d.err);
    assert.match(d.out, /^KI-2 current \(model_checked /m);
  } finally { s.done(); }
});

test("P-31.11 check on a guard recorded as violated: the checker runs again, VIOLATED is reported, exit 1", () => {
  const s = sandbox();
  try {
    s.recorded(VIOLATED);
    assert.equal(s.entry().status, "violated");
    const ran = s.markers().length;
    const r = s.maintain("check");
    assert.equal(r.rc, 1, r.out + r.err);
    assert.match(r.out, /^KI-2: VIOLATED: /m);
    assert.ok(s.markers().length > ran, "the checker ran again");
    assert.equal(s.entry().status, "violated");
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guard failed \d{4}-\d{2}-\d{2}: demo-ki-2 \|$/);
  } finally { s.done(); }
});

test("P-31.12 check over two guards, one holding and one stale: one summary line each, exit 2", () => {
  const s = sandbox();
  try {
    s.recorded(PASS, "KI-2");
    // KI-3 covers another file, so it does not drift when the first one's file changes
    const dir3 = s.model("KI-3", PASS);
    fs.writeFileSync(path.join(dir3, "guard.json"), JSON.stringify({ ...GUARD, coverage: [{ path: "src/late.ts", symbols: ["lateResponse"] }] }));
    s.commit({ "src/late.ts": "export const lateResponse = () => 1;\n" });
    assert.equal(s.record("KI-3", dir3).rc, 0);
    s.commit({ [COVERED]: `${SOURCE}// retries are capped at 3\n` });
    const r = s.maintain("check");
    assert.equal(r.rc, 2, r.out + r.err);
    assert.match(r.out, /^KI-2: stale /m);
    assert.match(r.out, /^KI-3: holds: /m);
    assert.equal(s.entry("KI-2").status, "stale");
    assert.equal(s.entry("KI-3").status, "model_checked");
  } finally { s.done(); }
});

test("P-31.13 usage errors and an empty manifest exit 2", () => {
  const s = sandbox();
  try {
    let r = s.maintain("drift");
    assert.equal(r.rc, 2);
    assert.match(r.err, /no guards recorded for demo/);
    s.recorded();
    r = s.maintain("drift", "--bogus");
    assert.equal(r.rc, 2);
    assert.match(r.err, /usage: guard-maintain\.mjs/);
    r = s.maintain("check", "--write");
    assert.equal(r.rc, 2);
    assert.match(r.err, /usage: guard-maintain\.mjs/);
    r = s.maintain("mend");
    assert.equal(r.rc, 2);
    assert.match(r.err, /usage: guard-maintain\.mjs/);
    const spawned = spawnSync("node", [MAINTAIN, "drift", s.specs, "demo", path.join(s.root, "nope.json")], { encoding: "utf8" });
    assert.equal(spawned.status, 2);
    assert.match(spawned.stderr, /cannot read the tracker file/);
  } finally { s.done(); }
});

test("P-31.14 a guard left stale by a blocked re-record: drift says so and exits 2, and check re-runs it and puts it back to model_checked", () => {
  const s = sandbox();
  try {
    const dir = s.recorded();
    const before = s.entry();
    assert.equal(before.status, "model_checked");

    // the checker cannot start (TLC_CMD names a file that is not there), so the runner reports NOT CHECKED
    const ran = s.markers().length;
    const blocked = s.record("KI-2", dir, { TLC_CMD: path.join(s.root, "no-such-checker.sh") });
    assert.equal(blocked.rc, 2, blocked.out + blocked.err);
    assert.match(blocked.err, /guard-record: KI-2 NOT CHECKED: /);
    assert.equal(s.markers().length, ran, "the working checker did not run");
    let g = s.entry();
    assert.equal(g.status, "stale");
    assert.match(g.stale_reason, /^check blocked: /);
    assert.equal(g.last_verified.status, "model_checked", "the earlier pass is kept");
    assert.deepEqual(g.synchronized_revisions, before.synchronized_revisions);
    assert.deepEqual(g.coverage, before.coverage, "the code and the model are as recorded");
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guard stale \d{4}-\d{2}-\d{2} \|$/);

    // drift: the code and the model are unchanged, but the guard is not current. It says why and what to run; it writes nothing
    const manifest = fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8");
    const ki = s.read("demo.known-issues.md");
    const d = s.maintain("drift");
    assert.equal(d.rc, 2, d.out + d.err);
    assert.match(d.out, /^KI-2 stale \(check blocked: .+\); the code and the model are unchanged, check re-runs it$/m);
    assert.doesNotMatch(d.out, /current/, "not reported as current");
    assert.doesNotMatch(d.out, /read: git/, "there is no change to read: it is not a drift");
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8"), manifest, "drift wrote nothing");
    assert.equal(s.read("demo.known-issues.md"), ki);
    // --write has nothing to mark either: the guard is already stale for the same reason
    const w = s.maintain("drift", "--write");
    assert.equal(w.rc, 2, w.out + w.err);
    assert.equal(fs.readFileSync(path.join(s.specs, "demo.guards.json"), "utf8"), manifest, "drift --write does not rewrite a guard that is already stale");

    // check: the working checker runs it again, it holds, exit 0, and the guard is model_checked with no stale mark
    const c = s.maintain("check");
    assert.equal(c.rc, 0, c.out + c.err);
    assert.match(c.out, /^KI-2: holds: guard-record: KI-2 pass; Status: guarded \d{4}-\d{2}-\d{2}/m);
    assert.ok(s.markers().length > ran, "the checker ran again");
    g = s.entry();
    assert.equal(g.status, "model_checked");
    assert.equal(g.stale_reason, undefined, "no stale reason carried over");
    assert.equal(g.blocked, undefined, "no blocked mark carried over");
    assert.deepEqual(g.synchronized_revisions, before.synchronized_revisions);
    assert.match(row(s.read("demo.known-issues.md"), "KI-2"), /\| guarded \d{4}-\d{2}-\d{2} \|$/);
    assert.match(section(s.read("demo.guards.md"), "KI-2"), /^- Result: pass$/m);
    const after = s.maintain("drift");
    assert.equal(after.rc, 0, after.out + after.err);
    assert.match(after.out, /^KI-2 current \(model_checked /m);
  } finally { s.done(); }
});
