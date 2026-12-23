// Step 15, release hygiene (pins P-24.1 to P-24.8). Every directory is made under os.tmpdir(); nothing depends on the host's
// Node version, on the checkout being writable, or (P-24.4's second form) on a .git directory.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..");
const PLUGIN = path.resolve(RT, "..");
const REPO = path.resolve(PLUGIN, "..", "..");
const read = (p) => fs.readFileSync(p, "utf8");
const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const cleanEnv = (extra = {}) => {
  const env = { ...process.env, ...extra };
  for (const k of ["NODE_TEST_CONTEXT", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete env[k];
  return env;
};

const root = tmp("rt-release-");
fs.mkdirSync(path.join(root, "home"));
process.env.HOME = path.join(root, "home");
Object.assign(process.env, {
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: path.join(root, "state"),
  REVIEW_TRACKER_COMPANION_ROOT: path.join(RT, "companions"),
});
const { parsePlan, planRepos } = await import("../server/impl.mjs");
const { tools, laneTools } = await import("../server/review-tracker.mjs");

test("P-24.1 an alias with an underscore survives planRepos and a step's Repo: line", () => {
  const plan = `# p\n> Status: APPROVED by user on 2026-11-20\n\n## Repos\n\n- \`admin_v2\` — the admin app\n\n## Steps\n\n1. **Add file.** Files: \`src/a.txt\`.\n   Depends on: none\n   Repo: admin_v2\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n| AC-1 | 1 | [static_assertion] [new] \`test -f src/a.txt\` |\n`;
  assert.deepEqual(planRepos(plan), { aliases: ["admin_v2"], problems: [] });
  const ws = path.join(root, "ws");
  const dir = path.join(ws, "admin_v2");
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["-C", dir, "init", "-q"], { env: cleanEnv() });
  const parsed = parsePlan(plan, process.env.PATH, null, { root: ws, repos: { admin_v2: dir } }, null);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.repos, ["admin_v2"]);
  assert.deepEqual(parsed.tasks.map((t) => t.repo), ["admin_v2"]);
  // bold markers around the alias are still dropped, underscores inside it are not
  assert.deepEqual(planRepos("## Repos\n\n- **admin_v2** — the admin app\n- `web_app`: the web app\n").aliases, ["admin_v2", "web_app"]);
});

test("P-24.2 the plan preview outside a git repository exits non-zero with one line on standard error and no stack trace", () => {
  const dir = tmp("rt-release-nogit-");
  const plan = path.join(dir, "p.plan.md");
  fs.writeFileSync(plan, "# p\n\n## Steps\n\n1. **Do it.** Files: `a.txt`.\n   Depends on: none\n");
  const script = path.join(PLUGIN, "skills", "spec-flow", "scripts", "preview_plan.mjs");
  const ran = spawnSync(process.execPath, [script, plan], { cwd: dir, encoding: "utf8", env: cleanEnv({ GIT_CEILING_DIRECTORIES: path.dirname(dir) }) });
  assert.notEqual(ran.status, 0, "exits non-zero");
  const lines = ran.stderr.split("\n").filter((l) => l.trim());
  assert.equal(lines.length, 1, ran.stderr);
  assert.doesNotMatch(ran.stderr, /^\s+at |node:internal|Error:/m, "no stack trace");
  assert.equal(ran.stdout, "", "nothing on standard output");
});

test("P-24.3 no tracker tool description mentions red_first", () => {
  const all = { ...tools, ...(laneTools ?? {}) };
  assert.ok(Object.keys(all).length > 20, "the tool table was read");
  for (const [name, tool] of Object.entries(all)) {
    assert.doesNotMatch(String(tool.description ?? ""), /red_first/, `${name}'s description`);
    assert.doesNotMatch(JSON.stringify(tool.schema ?? {}), /red_first/, `${name}'s schema`);
  }
});

test("P-24.4 error.log is not tracked and is ignored", () => {
  const topLevel = (() => {
    if (!fs.existsSync(path.join(REPO, ".git"))) return null;
    const r = spawnSync("git", ["-C", REPO, "rev-parse", "--show-toplevel"], { encoding: "utf8", env: cleanEnv() });
    return r.status === 0 && fs.realpathSync(r.stdout.trim()) === fs.realpathSync(REPO) ? REPO : null;
  })();
  if (topLevel) {
    const git = (...args) => spawnSync("git", ["-C", REPO, ...args], { encoding: "utf8", env: cleanEnv() });
    assert.equal(git("ls-files", "error.log").stdout, "", "error.log is not tracked");
    assert.equal(git("check-ignore", "error.log").status, 0, "error.log is ignored");
  } else {
    assert.equal(fs.existsSync(path.join(REPO, "error.log")), false, "error.log is absent from a tree with no git directory");
    assert.ok(read(path.join(REPO, ".gitignore")).split("\n").map((l) => l.trim()).includes("error.log"), "the ignore file has it as a line of its own");
  }
});

test("P-24.5 manifest, marketplace entry, SERVER_VERSION and every server floor a skill states agree on this release", () => {
  assert.equal(JSON.parse(read(path.join(PLUGIN, ".claude-plugin", "plugin.json"))).version, "0.42.1");
  assert.equal(JSON.parse(read(path.join(PLUGIN, ".antigravity-plugin", "plugin.json"))).version, "0.42.1");
  const entry = JSON.parse(read(path.join(REPO, ".claude-plugin", "marketplace.json"))).plugins.find((p) => p.name === "spec-workflow");
  assert.equal(entry.version, "0.42.1");
  const codexManifest = JSON.parse(read(path.join(PLUGIN, "plugin.json")));
  const codexOverlay = JSON.parse(read(path.join(PLUGIN, ".codex-plugin", "plugin.json")));
  assert.equal(codexManifest.version, entry.version);
  assert.equal(codexOverlay.version, entry.version);
  const codexMarket = JSON.parse(read(path.join(REPO, ".agents", "plugins", "marketplace.json")));
  assert.equal(codexMarket.name, "spec-workflow-local");
  assert.equal(path.resolve(REPO, codexMarket.plugins.find((p) => p.name === entry.name).source.path), PLUGIN);
  assert.equal(read(path.join(RT, "server", "review-tracker.mjs")).match(/^const SERVER_VERSION = "([^"]+)";/m)?.[1], "1.42.1");
  const V = "(\\d+\\.\\d+\\.\\d+)";
  const forms = [
    new RegExp(`min_server_version\`?:?\\s*"?\`?${V}`, "g"),
    new RegExp(`server_version\\s*>=\\s*\`?${V}`, "g"),
    new RegExp(`\\bneeds\\s+\\*{0,2}${V}`, "g"),
    new RegExp(`Required:\\s*\`${V}\``, "g"),
    new RegExp(`\`${V}\` for stage [23]`, "g"),
    new RegExp(`\\*\\*Server\\*\\*:\\s*${V}`, "g"),
    new RegExp(`same \\*\\*${V}\\*\\* minimum`, "g"),
    new RegExp(`below \`${V}\``, "g"),
  ];
  const skills = path.join(PLUGIN, "skills");
  const floors = {};
  for (const dir of fs.readdirSync(skills)) {
    const file = path.join(skills, dir, "SKILL.md");
    if (!fs.existsSync(file)) continue;
    const text = read(file);
    floors[dir] = forms.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]));
  }
  for (const dir of ["spec-flow", "spec-ralplan", "spec-ralph", "spec-pr-review", "spec-deep-dive"]) assert.ok(floors[dir]?.length, `${dir} states a floor`);
  for (const [dir, versions] of Object.entries(floors)) for (const v of versions) assert.equal(v, "1.29.0", `${dir} states a floor of ${v}`);
});

test("P-24.6 the live OrbStack test reaches the gate finding's receipt through a second wave's merge, without writing build state", () => {
  const src = read(path.join(HERE, "orbstack.mjs"));
  assert.doesNotMatch(src, /recordUnderMerge/);
  assert.doesNotMatch(src, /\bruntime_evidence\s*(?:\[[^\]]*\]|\.\w+)?\s*=(?!=)/, "no assignment to a runtime_evidence");
  assert.doesNotMatch(src, /state_path|tracker\.json|buildPath/, "the build's state file is never opened");
  // the build is a new-rules build: an approved recipe written through the recipe module, a preflight, no recipe or setup in the call
  assert.match(src, /installRecipe/);
  assert.match(src, /preflight_impl_run/);
  assert.equal((src.match(/call\("create_impl_run"/g) ?? []).length, 1, "builds are created only through the preflight helper");
  assert.doesNotMatch(src, /setup_cmds/);
  // the finding-check path, in the order a build takes it: the gate records the finding with its check, the next wave's task
  // carries it, that wave's merge records the receipt, and the result of that merge is what the test asserts on
  const at = (re, from = 0) => { const i = src.slice(from).search(re); assert.ok(i >= 0, `${re} is in the live test after offset ${from}`); return from + i; };
  const gate = at(/call\("record_wave_gate",\s*\{[^}]*finding_checks:/);
  const route = at(/call\("route_wave",[^)]*fixTask/, gate);
  const iterate = at(/call\("assign_lane_iteration",[^)]*fixTask/, route);
  const merge = at(/call\("assign_wave_merge", laneScope\);\s*execFileSync\([^;]*secondMerge\.command/, iterate);
  const recorded = at(/const secondMerged = await call\("record_wave_merge", laneScope\)/, merge);
  const asserted = at(/assert\.equal\(secondMerged\.runtime_evidence\[gateFinding\.id\],\s*findingCheck\.evidence_id/, recorded);
  const head = at(/receipt\.source\.heads\["\."\],\s*mergeHead/, asserted);
  const fixedAttest = at(/await fixed\(findingCheck\.evidence_id\)/, head);
  at(/console\.log\(`finding receipt \$\{findingCheck\.evidence_id\}[^`]*\$\{mergeHead\}/, fixedAttest - 2000);
});

test("P-24.7 the known-issues file and the plugin README tell this release", () => {
  const issues = read(path.join(RT, "KNOWN-ISSUES.md"));
  assert.doesNotMatch(issues, /fakes? the finding-check merge/i, "the faked gate-test merge");
  assert.doesNotMatch(issues, /passes at the merge without running a test/i, "the merge reproduction that runs no test");
  assert.doesNotMatch(issues, /does not hand its reproductions/i, "reproductions not handed over");
  assert.doesNotMatch(issues, /Remote attribution needs evidence/, "the remote-attribution entry was reworded to the new scope");
  assert.match(issues, /Remote attribution has a scope/);
  assert.match(issues, /another clone/);

  const readme = read(path.join(PLUGIN, "README.md"));
  const at = readme.search(/^## 0\.22\.0\b[^\n]*tracker 1\.26\.0/m);
  assert.ok(at >= 0, "a ## 0.22.0 section that names tracker 1.26.0");
  assert.ok(at < readme.search(/^## 0\.21\.0\b/m), "above the 0.21.0 section");
  const rest = readme.slice(at + 4);
  const notes = rest.slice(0, rest.search(/^## /m)).toLowerCase();
  for (const term of ["local proof gate", "environment recipe", "approve-environment", "builds on:", "spec-guard", "cap rule", "remote-ref scope",
    "legacy test rules (pd-1)", "a run opened before 1.26.0 resumes under its old rules"]) assert.ok(notes.includes(term), `the 0.22.0 notes name "${term}"`);
});

test("P-5.1 the plugin README tells the 0.37.0 release: permission profile and full-access fallback", () => {
  const readme = read(path.join(PLUGIN, "README.md"));
  const at = readme.search(/^## 0\.37\.0\b[^\n]*1\.37\.0/m);
  assert.ok(at >= 0, "a ## 0.37.0 section that names tracker 1.37.0");
  assert.ok(at < readme.search(/^## 0\.36\.1\b/m), "above the 0.36.1 section");
  const rest = readme.slice(at + 4);
  const notes = rest.slice(0, rest.search(/^## /m)).toLowerCase();
  for (const term of ["permission profile", "full access", "network on", "write-nothing rule"]) assert.ok(notes.includes(term), `the 0.37.0 notes name "${term}"`);
});

test("P-24.8 the tlc-check shard reports 0 failed under a long temp root", () => {
  // the root of a macOS temp directory (/private/var/folders/xx/<28 characters>/T, 56 characters): the length at which the
  // runner's per-shard path made the checksum case's expected text longer than the checker's clipped message
  const base = fs.realpathSync(os.tmpdir());
  const longRoot = path.join(base, "p".repeat(Math.max(1, 55 - base.length)));
  fs.mkdirSync(longRoot, { recursive: true });
  const logs = tmp("rt-release-logs-");
  const env = cleanEnv({ TMPDIR: longRoot, RT_ONLY: "tlc-check", RT_LOGS: logs });
  for (const k of Object.keys(env)) if (/^RT_/.test(k) && !["RT_ONLY", "RT_LOGS"].includes(k)) delete env[k];
  const ran = spawnSync("zsh", [path.join(HERE, "run-all.sh")], { encoding: "utf8", env, timeout: 300000 });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /^tlc-check\s+ok\s+\d+s\s+\d+ passed, 0 failed$/m, ran.stdout);
});
