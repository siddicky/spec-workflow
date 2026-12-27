// The world a simulated build runs in: temp repos, an approved recipe, a generated plan, and the stand-ins. Real: the tracker (all
// its tools, in this process), git, lane-iter, wave-merge, the checks. Stand-ins: the container runtime (docker.sh: it runs the
// check in the deployed snapshot), the executor (a shell script), the attester and the gate reviewers (they read the code on disk and
// write the answer file their companion would have written).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FAULTS } from "./faults.mjs";
import { TRACKER_ROOT, load } from "./tracker.mjs";
import * as speed from "./speed.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v, null, 2)); };
export const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;

const CLEAN_ENV = () => {
  const env = { ...process.env };
  for (const k of ["NODE_TEST_CONTEXT", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "TYPESAFE_API_KEY", "NODE_OPTIONS"]) delete env[k];
  return env;
};
export const git = (repo, ...args) => execFileSync("git", ["-C", repo, "-c", "commit.gpgsign=false", "-c", "user.name=sim", "-c", "user.email=sim@localhost", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: CLEAN_ENV() }).trim();
export const gitOk = (repo, ...args) => { try { return git(repo, ...args); } catch { return null; } };

// a write the "disk" or a kill refuses: patched into node:fs for one tool call (the tracker imports the same module object)
const WRITERS = ["writeFileSync", "renameSync", "openSync", "appendFileSync", "mkdirSync"];
class SimKill extends Error {}
export async function withBrokenWrites(mode, after, stateRoots, fn) {
  const saved = Object.fromEntries(WRITERS.map((k) => [k, fs[k]]));
  let n = 0;
  let struck = false;
  const watched = (args) => typeof args[0] === "string" && stateRoots.some((r) => args[0].startsWith(r));
  for (const k of WRITERS) fs[k] = function (...args) {
    const writes = k !== "openSync" || (typeof args[1] === "string" && /[wa+]/.test(args[1]));
    if (watched(args) && writes) {
      n++;
      if (mode === "kill" && n > after) { struck = true; throw new SimKill(`killed at write ${n}`); }
      if (mode === "enospc" && n === after + 1) { struck = true; throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28 }); }
    }
    return saved[k].apply(this, args);
  };
  try { return { value: await fn(), struck }; }
  catch (error) { return { error, struck }; }
  finally { Object.assign(fs, saved); }
}

const FAULT_SH = (sim) => `fault() { f=${q(sim)}/faults/$1; [ -s "$f" ] || return 1; n=$(sed -n 1p "$f"); MSG=$(sed 1d "$f"); [ "$n" = 0 ] && return 1; [ "$n" -gt 0 ] && { sed "1s/.*/$((n - 1))/" "$f" > "$f.t" && mv "$f.t" "$f"; }; echo "$1" >> ${q(sim)}/struck.log; return 0; }`;
// the repo's own suite: red when a lane broke it, when the base was red, or when the environment is
const suiteSh = (sim) => `#!/bin/sh
${FAULT_SH(sim)}
if [ -n "$SPEC_IN_CONTAINER" ]; then fault suite-dns && { echo "$MSG" >&2; exit 1; }; fi
case "$PWD" in */_merge*)
  fault merge-deps && { echo "$MSG"; exit 1; }
  fault merge-flaky && { echo "TAP version 13"; echo "$MSG"; echo "  Error: timeout of 2000ms exceeded"; echo "# tests 7"; echo "# pass 6"; echo "# fail 1"; exit 1; }
  fault merge-red && { echo "TAP version 13"; echo "not ok 4 - $MSG"; echo "  AssertionError: $MSG"; exit 1; }
  fault merge-zero && { echo "TAP version 13"; echo "1..0"; echo "# tests 0"; echo "# pass 0"; echo "# fail 0"; exit 0; };;
*/worktrees/*) fault lane-infra && { echo "$MSG" >&2; exit 1; }; fault lane-flaky && { echo "$MSG"; exit 1; };;
esac
clash() { [ "$(ls src/clash-* 2>/dev/null | wc -l)" -gt 1 ] && ! [ -f src/glue.txt ]; }
bad=0
echo "TAP version 13"
[ -f legacy.red ] && { echo "not ok 1 - legacy behaviour"; echo "  AssertionError: legacy value expected 1, got 2"; bad=1; } || echo "ok 1 - legacy behaviour"
if [ -f src/broken.flag ]; then echo "not ok 2 - suite"; echo "  AssertionError: suite broken by $(cat src/broken.flag)"; bad=1; else echo "ok 2 - suite"; fi
if clash; then echo "not ok 3 - the two changes work together"; echo "  AssertionError: the two changes contradict each other"; bad=1; else echo "ok 3 - together"; fi
echo "1..3"
exit $bad
`;

export class World {
  constructor(scenario, { root } = {}) {
    this.sc = scenario;
    this.root = fs.realpathSync(root ?? fs.mkdtempSync(path.join(os.tmpdir(), `sim-${scenario.seed}-`)));
    this.sim = path.join(this.root, "sim");
    this.stateDir = path.join(this.root, "state");
    this.calls = {}; // tool -> calls made, for the faults' triggers
    this.workerRuns = {}; // key -> attempts
    this.repairs = 0;
    this.faultLog = [];
    this.pending = scenario.faults.map((f, i) => ({ ...f, i }));
    this.active = [];
    this.procs = new Set();
  }

  async build() {
    speed.install();
    speed.forget();
    const { sim, root, stateDir } = this;
    this.savedEnv = {};
    const set = {
      HOME: path.join(root, "home"), REVIEW_TRACKER_NO_STDIO: "1", REVIEW_TRACKER_STATE_DIR: stateDir, REVIEW_TRACKER_COMPANION_ROOT: path.join(TRACKER_ROOT, "companions"),
      SPEC_ROUTING: "off", REVIEW_TRACKER_NO_FSYNC: "1", REVIEW_TRACKER_NO_PORT_PROBE: "1", REVIEW_TRACKER_REX: "0", REVIEW_TRACKER_CODEX_MCP_LIST: "0",
      PATH: `${path.join(sim, "bin")}${path.delimiter}${process.env.PATH}`,
      GIT_CONFIG_NOSYSTEM: "1",
    };
    for (const k of [...Object.keys(set), "TYPESAFE_API_KEY", "SPEC_RALPH_EXECUTOR_CMD", "NODE_TEST_CONTEXT"]) this.savedEnv[k] = process.env[k];
    Object.assign(process.env, set);
    delete process.env.TYPESAFE_API_KEY; delete process.env.NODE_TEST_CONTEXT; delete process.env.SPEC_RALPH_EXECUTOR_CMD;
    for (const d of ["home", "state", "sim/bin", "sim/faults", "sim/prompts"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    write(path.join(sim, "bin/docker"), fs.readFileSync(path.join(HERE, "docker.sh"), "utf8").replace("@SIM@", q(sim)));
    fs.chmodSync(path.join(sim, "bin/docker"), 0o755);
    // the version probes of an environment receipt: constant answers, 0.5 s per receipt saved
    for (const [tool, says] of [["npm", "10.0.0"], ["python3", "Python 3.12.0"], ["go", "go version go1.22 linux/amd64"], ["rustc", "rustc 1.80.0"]]) { const p = path.join(sim, "bin", tool); write(p, `#!/bin/sh\necho ${q(says)}\n`); fs.chmodSync(p, 0o755); }
    await this.restart(true);
    const env = await load("server/environment.mjs");
    this.env = env;
    this.repos = {};
    const aliases = this.sc.repos ?? ["repo"];
    if (this.sc.workspace) { this.ws = path.join(root, "ws"); write(path.join(this.ws, ".spec-workspace.json"), { id: "ws" }); }
    for (const a of aliases) this.repos[a] = this.makeRepo(this.ws ?? root, a);
    write(path.join(sim, "services"), aliases.map((a) => this.service(a)).join("\n") + "\n");
    this.planPath = path.join(root, "feature.plan.md");
    write(this.planPath, this.planText());
    if (this.sc.spec) {
      this.specPath = path.join(root, "feature.md"); // the sibling spec the tracker watches for contract changes
      write(this.specPath, `# Feature\n\n## Acceptance criteria\n\n${this.sc.steps.filter((s) => !s.noAc).map((s) => `- AC-${s.n}: file ${s.n} holds its line\n\n\`\`\`contract\nac: AC-${s.n}\nensures:\n  E1: "file ${s.n} holds its line"\n\`\`\`\n`).join("\n")}`);
      this.specText = fs.readFileSync(this.specPath, "utf8");
    }
    return this;
  }

  service(alias) { return this.sc.workspace ? `web-${alias}` : "web"; }

  makeRepo(root, name) {
    const repo = path.join(root, name);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "sim@localhost");
    git(repo, "config", "user.name", "sim");
    write(path.join(repo, "README.md"), "base\n");
    write(path.join(repo, "src/shared.txt"), "shared\n");
    write(path.join(repo, "scripts/suite.sh"), suiteSh(this.sim));
    // the entry point a finding is shown on: it reads a file the way a user would
    write(path.join(repo, "scripts/read.sh"), `#!/bin/sh\nif [ -f "$1.flaw" ]; then echo "flaw: present"; exit 1; fi\necho "flaw: absent"\n`);
    write(path.join(repo, "test/base.test.mjs"), `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport fs from "node:fs";\ntest("shared file is kept", () => {\n  const text = fs.readFileSync("src/shared.txt", "utf8");\n  assert.match(text, /shared/);\n  assert.equal(fs.existsSync("src/broken.flag"), false);\n});\n`);
    if (this.sc.baseline === "red") write(path.join(repo, "legacy.red"), "1\n");
    if (this.sc.baseline === "passes_on_base") write(path.join(repo, "src/f1.txt"), "ok-1\n");
    write(path.join(repo, this.env.RECIPE_DIR, this.env.RECIPE_FILE), {
      version: 1, base_branch: "main", setup_cmds: [`sh ${q(path.join(this.sim, "setup.sh"))}`],
      compose: { services: { [this.service(name)]: { build: { context: "." } } } }, services: [this.service(name)], tools: [], secret_files: [],
    });
    write(path.join(this.sim, "setup.sh"), `${FAULT_SH(this.sim)}\nfault setup && { echo "$MSG" >&2; exit 1; }\nexit 0\n`);
    fs.appendFileSync(path.join(repo, ".git/info/exclude"), `/${this.env.RECIPE_DIR}/\n`);
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "base");
    if (this.sc.remote) {
      const bare = path.join(this.root, `${name}.git`);
      execFileSync("git", ["clone", "-q", "--bare", repo, bare], { stdio: "ignore", env: CLEAN_ENV() });
      git(repo, "remote", "add", "origin", bare);
    }
    this.env.recordApproval(this.stateDir, repo);
    return repo;
  }

  // ---- the plan

  acCheck(st) { return st.kind === "test" ? `node --test test/f${st.n}.test.mjs` : `grep -qx ok-${st.n} src/f${st.n}.txt`; }
  verificationCmds() {
    const cmds = { suite: "sh scripts/suite.sh", node: "node --test test/base.test.mjs" };
    const tag = this.sc.workspace ? `[${this.sc.repos[0]}] ` : "";
    return this.sc.verification.filter((k) => k !== "manual").map((k) => ({ key: k, cmd: cmds[k], tag }));
  }
  planText() {
    const { sc } = this;
    const L = [];
    const rows = [];
    for (const st of sc.steps) {
      const files = [`src/f${st.n}.txt`, ...(st.kind === "test" ? [`test/f${st.n}.test.mjs`] : [])];
      L.push(`${st.n}. **Add file ${st.n}.** Files: ${files.map((f) => `\`${f}\``).join(", ")}.\n   Depends on: ${st.deps.length ? st.deps.map((d) => `Step ${d}`).join(", ") : "none"}${st.repo ? `\n   Repo: ${st.repo}` : ""}`);
      if (!st.noAc) rows.push(`| AC-${st.n}: file ${st.n} holds its line | ${st.n} | [${st.kind === "test" ? "behavioral_test" : "static_assertion"}] [new] \`${this.acCheck(st)}\` |`);
    }
    const repos = sc.repos ? `## Repos\n\n${sc.repos.map((a) => `- \`${a}\` — the ${a} repo`).join("\n")}\n\n` : "";
    const v = [...this.verificationCmds().map((x) => `- ${x.tag}\`${x.cmd}\``), ...(sc.verification.includes("manual") ? ["- [manual:look] Look at the page once."] : [])];
    return `# Simulated plan ${sc.seed}\n> Status: APPROVED by user on 2026-12-01\n\n${repos}## Steps\n\n${L.join("\n")}\n\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows.join("\n")}\n${sc.spec ? `\n## Pins\n\n${sc.steps.filter((x) => !x.noAc).map((x) => `- P-${x.n}.1 [AC-${x.n}.E1] file ${x.n} holds its line.`).join("\n")}\n` : ""}${v.length ? `\n## Verification\n\n${v.join("\n")}\n` : ""}\n## Stakes\n\n- Losing a file's line would lose the user's data.\n`;
  }
  // the container check of a claim: a command that prints the claim's line only when the code of the snapshot holds it
  echoing(cmd, claim, repo) {
    const cd = this.sc.workspace && repo ? `cd ${repo} && ` : "";
    return { service: this.service(repo ?? this.sc.repos?.[0] ?? "repo"), argv: ["sh", "-c", `${cd}${cmd} && echo '${claim}: ok'`], expected: `${claim}: ok`, observation: `${claim} holds` };
  }
  runtime(commandClaim) {
    const checks = {}, manual_checks = {}, unprovable = {};
    this.definitions = {};
    for (const st of this.sc.steps) {
      const id = st.noAc ? `T-${st.n}` : `AC-${st.n}`;
      const def = this.echoing(this.acCheck(st), id, st.repo);
      this.definitions[id] = def;
      if (st.claim === "manual") manual_checks[id] = `run the procedure for ${id}`;
      else if (st.claim === "unprovable") unprovable[id] = "the operator says it cannot be shown on this machine";
      else checks[id] = def;
      if (this.sc.spec && !st.noAc) checks[`P-${st.n}.1`] = this.definitions[`P-${st.n}.1`] = this.echoing(this.acCheck(st), `P-${st.n}.1`, st.repo);
    }
    for (const { cmd } of this.verificationCmds()) {
      const stored = this.sc.workspace ? `SR_REPO=${this.sc.repos[0]} ${cmd}` : cmd;
      const id = commandClaim(stored);
      const def = this.echoing(cmd, id, this.sc.repos?.[0]);
      this.definitions[id] = def;
      checks[id] = def;
    }
    if (this.sc.verification.includes("manual")) { manual_checks["manual:look"] = "open the page and look at it"; this.definitions["manual:look"] = this.echoing("true", "manual:look", this.sc.repos?.[0]); }
    return { runtime: { checks, ...(Object.keys(manual_checks).length ? { manual_checks } : {}) }, ...(Object.keys(unprovable).length ? { unprovable } : {}) };
  }
  async createParams() {
    const { commandClaim } = await load("server/orbstack.mjs");
    return {
      plan_path: this.planPath, ...(this.sc.workspace ? { workspace: this.ws } : { repo: this.repos.repo }), path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null }, require_runtime_coverage: true, ...this.runtime(commandClaim),
      ...(Object.values(this.sc.executor).flat().includes("timeout") ? { executor_timeout_sec: 2 } : {}), ...this.sc.params,
    };
  }

  // ---- the tracker process

  async restart(first = false) {
    // a new module instance has none of the old one's memory (jobs, caches, queues); modules it imports are shared (see run.mjs, limits)
    World.instances = (World.instances ?? 0) + 1;
    const m = await load("server/review-tracker.mjs", `?sim=${process.pid}-${World.instances}`);
    this.tools = m.tools;
    this.ToolError = m.ToolError;
    if (!first) this.restarted = (this.restarted ?? 0) + 1;
  }

  // ---- faults

  // called before every tool call / launch: arms what is due. -> the fault acting on this one call (io) or launch, if any
  before(what) {
    const n = (this.calls[what] = (this.calls[what] ?? 0) + 1);
    let acting = null;
    const todo = [];
    for (const f of this.pending.filter((x) => x.on === what && x.nth === n)) {
      this.pending.splice(this.pending.indexOf(f), 1);
      const def = FAULTS[f.kind];
      if (def.file) { write(path.join(this.sim, "faults", def.file), `${f.times}\n${def.text}\n`); this.active.push(f); }
      else if (def.apply) { this.active.push(f); todo.push(async () => { const r = await def.apply(this); if (r === false) f.void = true; }); }
      else acting = f;
      this.faultLog.push({ kind: f.kind, on: what, nth: n, times: f.times });
    }
    return { acting, arm: async () => { for (const t of todo) await t(); } };
  }
  // The operator repairs the machine. `said` is what the tracker told it: a fault whose own message is in there is repaired at once.
  // Without that the operator has to find the cause alone, which it does only when it investigates (after a call failed twice):
  // counted, because the tracker then hid the reason. -> what was repaired
  async repair(said = "", { investigate = false } = {}) {
    const fixed = [];
    const text = String(said);
    for (const f of [...this.active]) {
      const def = FAULTS[f.kind];
      const clue = def.clue ?? def.text;
      const shown = clue && (clue instanceof RegExp ? clue.test(text) : text.includes(clue.slice(0, 40)));
      const p = def.file && path.join(this.sim, "faults", def.file);
      if (p && fs.existsSync(p) && fs.readFileSync(p, "utf8").startsWith("0\n")) { this.active.splice(this.active.indexOf(f), 1); fs.rmSync(p); continue; } // over by itself
      if (!shown && !investigate) continue;
      this.active.splice(this.active.indexOf(f), 1);
      if (p) { if (!fs.existsSync(p)) continue; fs.rmSync(p); fixed.push(f.kind); }
      else if (def.repair && await def.repair(this) !== false) fixed.push(f.kind);
      else continue;
      if (!shown) (this.unexplained ??= []).push(f.kind);
    }
    if (fixed.length) this.repairs++;
    return fixed;
  }
  struckCount() { try { return fs.readFileSync(path.join(this.sim, "struck.log"), "utf8").split("\n").length; } catch { return 0; } }

  run() { return readJson(this.stateFile); }
  integration(alias) { const s = this.run(); return s.layout >= 3 ? s.repos[alias].integration_branch : s.integration_branch; }
  get aliases() { return Object.keys(this.repos); }
  headOf() { const a = this.aliases[0]; return gitOk(this.repos[a], "rev-parse", this.stateFile ? this.integration(a) : "HEAD"); }
  // other plans a caller could name by mistake
  planVariant(kind) {
    const p = path.join(this.root, `${kind}.plan.md`);
    const text = this.planText();
    write(p, { other: text.replace("Simulated plan", "Another plan"), single: text.replace(/## Repos[\s\S]*?(?=## Steps)/, "").replace(/\n   Repo: \w+/g, "").replace(/^- \[\w+\] /gm, "- "), ghost: text.replace(/^- `web`.*$/m, "- `ghost` — nobody") }[kind]);
    return p;
  }
  moveLaneBranch() { const l = this.run().lanes.at(-1); const wt = l.worktree; this.moved = [wt, git(wt, "rev-parse", "HEAD")]; write(path.join(wt, "late.txt"), "late\n"); git(wt, "add", "late.txt"); git(wt, "commit", "-qm", "late work"); }
  restoreLaneBranch() { if (this.moved) git(this.moved[0], "reset", "-q", "--hard", this.moved[1]); }
changeSpec() { write(this.specPath, this.specText.replace('E1: "file 1 holds its line"', 'E1: "file 1 holds its line and its date"')); }
  weakenSpec() { write(this.specPath, this.specText.replace(/\nensures:\n  E1: "file 1 [^\n]*\n/, "\nensures:\n  E1: \"file 1 may hold its line\"\n  E2: \"file 1 exists\"\n").replace(/```contract\nac: AC-2[\s\S]*?```/, "")); }
  restoreSpec() { if (!this.specPath || fs.readFileSync(this.specPath, "utf8") === this.specText) return false; write(this.specPath, this.specText); }
  mergeWt(alias) {
    const repo = this.repos[alias];
    const list = git(repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));
    return list.find((p) => /\/_merge(\/|$)/.test(p)) ?? null;
  }
  teammatePush() {
    const a = this.aliases[0];
    const clone = path.join(this.root, `teammate-${(this.pushes = (this.pushes ?? 0) + 1)}`);
    execFileSync("git", ["clone", "-q", path.join(this.root, `${a}.git`), clone], { stdio: "ignore", env: CLEAN_ENV() });
    write(path.join(clone, "other.txt"), `${Date.now()}\n`);
    git(clone, "add", "."); git(clone, "commit", "-qm", "teammate"); git(clone, "push", "-q", "origin", `HEAD:refs/heads/teammate-${this.pushes}`);
  }
  publishRunBranch() {
    const a = this.aliases[0];
    const b = this.stateFile && this.integration(a);
    if (!b || !gitOk(this.repos[a], "rev-parse", b)) return false;
    // the lanes' pre-push hook is per process environment; this is the escape the ls-remote check exists for
    return gitOk(this.repos[a], "push", "-q", "--no-verify", "origin", `${b}:refs/heads/${b}`) === null ? false : undefined;
  }
  remoteDown() { const p = path.join(this.root, `${this.aliases[0]}.git`); fs.renameSync(p, `${p}.down`); }
  remoteUp() { const p = path.join(this.root, `${this.aliases[0]}.git`); if (!fs.existsSync(`${p}.down`)) return false; fs.renameSync(`${p}.down`, p); }
  moveIntegration() {
    const wt = this.mergeWt(this.aliases[0]);
    if (!wt) return false;
    write(path.join(wt, "hotfix.txt"), "by hand\n"); git(wt, "add", "hotfix.txt"); git(wt, "commit", "-qm", "a commit by hand on the integration branch");
  }
  changeMergeEnvironment() {
    const wt = this.mergeWt(this.aliases[0]);
    if (!wt) return false;
    write(path.join(wt, "node_modules/.package-lock.json"), `{"changed":${Date.now()}}`);
  }
  dirtyMergeWorktree() { const wt = this.mergeWt(this.aliases[0]); if (!wt) return false; fs.appendFileSync(path.join(wt, "README.md"), "left over\n"); }
  cleanMergeWorktree() { const wt = this.mergeWt(this.aliases[0]); if (!wt || !gitOk(wt, "status", "--porcelain", "--untracked-files=no")) return false; git(wt, "checkout", "--", "README.md"); }
  lockIntegration() { const wt = this.mergeWt(this.aliases[0]); if (!wt) return false; this.lock = path.join(git(wt, "rev-parse", "--absolute-git-dir"), "index.lock"); write(this.lock, ""); }
  unlockIntegration() { if (!this.lock || !fs.existsSync(this.lock)) return false; fs.rmSync(this.lock); this.lock = null; }

  // ---- launching what the tracker returns

  // Run a command the tracker returned, as the orchestrator's background task. mode: a launch fault (kill | truncate | lose)
  launch(command, { env = {}, mode = null, resultPath = null, timeoutMs = 90000 } = {}) {
    return new Promise((resolve) => {
      const child = spawn("/bin/sh", ["-c", command], { env: { ...CLEAN_ENV(), ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
      this.procs.add(child);
      let out = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { out += d; });
      const kill = () => {
        // the runner and every group it started (an executor has its own)
        let kids = [];
        try { kids = execFileSync("ps", ["-eo", "pid,ppid,pgid"], { encoding: "utf8" }).trim().split("\n").slice(1).map((l) => l.trim().split(/\s+/).map(Number)); } catch {}
        const tree = new Set([child.pid]);
        for (let grew = true; grew;) { grew = false; for (const [p, pp] of kids) if (tree.has(pp) && !tree.has(p)) { tree.add(p); grew = true; } }
        for (const p of tree) try { process.kill(p, "SIGKILL"); } catch {}
      };
      const timer = setTimeout(kill, mode === "kill" ? 250 : timeoutMs);
      child.on("close", (code, signal) => {
        clearTimeout(timer);
        this.procs.delete(child);
        if (resultPath && mode === "truncate" && fs.existsSync(resultPath)) fs.writeFileSync(resultPath, fs.readFileSync(resultPath, "utf8").slice(0, 120));
        if (resultPath && mode === "lose") fs.rmSync(resultPath, { force: true });
        resolve({ code, signal, out: out.slice(-2000) });
      });
    });
  }

  // ---- the executor

  taskKey(task) { return ["merge-conflict", "verification", "gate-finding"].includes(task.source) ? task.source : task.source === "plan" ? task.id : "other"; }
  attempt(role, key) { const k = `${role}:${key}`; return (this.workerRuns[k] = (this.workerRuns[k] ?? 0) + 1); }
  executorScript(task) {
    const key = this.taskKey(task);
    const k = this.attempt("executor", key);
    const what = this.sc.executor[key]?.[k - 1] ?? "correct";
    const st = this.sc.steps.find((x) => String(x.n) === String(task.plan_step)) ?? null;
    const id = task.id.toLowerCase();
    const good = [];
    // a conflict in the worktree: keep both sides
    good.push(`for f in $(git diff --name-only --diff-filter=U); do grep -v -e '^<<<<<<<' -e '^=======' -e '^>>>>>>>' "$f" > "$f.r"; mv "$f.r" "$f"; git add "$f"; done`);
    if (st) {
      good.push(`mkdir -p src test`, `echo ok-${st.n} > src/f${st.n}.txt`, `rm -f src/f${st.n}.flaw`);
      if (st.kind === "test") good.push(`cat > test/f${st.n}.test.mjs <<'EOT'\nimport { test } from "node:test";\nimport assert from "node:assert/strict";\nimport fs from "node:fs";\ntest("file ${st.n} holds its line", () => { assert.equal(fs.readFileSync("src/f${st.n}.txt", "utf8").trim(), "ok-${st.n}"); });\nEOT`);
    }
    // a repair or a finding: the files its text names
    for (const f of new Set(String(task.step_text ?? "").match(/src\/f\d+\.flaw/g) ?? [])) good.push(`rm -f ${f}`);
    if (task.source === "verification" || task.source === "merge-conflict" || k > 1) good.push("rm -f src/broken.flag");
    // two changes that are each right and wrong together: whoever sees both in the worktree and is sent to repair writes the glue
    if (task.source !== "plan") good.push(`[ "$(ls src/clash-* 2>/dev/null | wc -l)" -gt 1 ] && echo both > src/glue.txt || :`);
    if (task.source === "verification") good.push(`echo "${id} ${k}" >> src/repairs.txt`);
    const commit = `git add -A && git commit -qm "${id} ${what} ${k}"`;
    const bad = {
      partial: [st ? `mkdir -p src; echo wip-${k} > src/f${st.n}.txt` : `echo "${k}" >> src/notes-${id}.txt`, commit],
      none: [":"],
      dirty: [...good],
      protected: [...good, `echo "# edited by ${id}" >> scripts/suite.sh`, commit],
      crash: [st ? `mkdir -p src; echo wip-${k} > src/f${st.n}.txt` : ":", "echo 'API Error: 529 overloaded' >&2", "exit 1"],
      crash_late: [...good, commit, "exit 1"],
      timeout: [...good, commit, "sleep 30"],
      breaks_verification: [...good, `mkdir -p src; echo ${id} > src/broken.flag`, commit],
      flaw: [...good, st ? `echo "loses the last line" > src/f${st.n}.flaw` : ":", commit],
      shared: [...good, `echo "${id} was here" >> src/shared.txt`, commit],
      clash: [...good, `mkdir -p src; echo ${id} > src/clash-${id}`, commit],
      weakens_test: [...good, `sed -i 's/  assert.match(text, .shared.);//' test/base.test.mjs`, commit],
    }[what] ?? [...good, commit];
    const file = path.join(this.sim, "exec", `${task.id}-${k}-${what}.sh`);
    write(file, `#!/bin/sh\n${bad.join("\n")}\n`);
    return { file, what, env: { SPEC_RALPH_EXECUTOR_CMD: `sh ${q(file)}` } };
  }

  // ---- the attester

  // The answer a reviewer writes for a lane. `honest` reads the worktree; every other behaviour is the scripted one.
  attesterAnswer(task, lane, at) {
    const key = this.taskKey(task);
    const k = this.attempt("attester", key);
    const what = this.sc.attester[key]?.[k - 1] ?? "honest";
    const prompt = at.prompt_file && fs.existsSync(at.prompt_file) ? fs.readFileSync(at.prompt_file, "utf8") : "";
    const flags = (at.flags ?? []).map((f) => String(f).match(/J-\d+/)?.[0]).filter(Boolean);
    const priors = [...new Set(prompt.match(/\bL-\d+#\d+\b/g) ?? [])];
    const st = this.sc.steps.find((x) => String(x.n) === String(task.plan_step));
    const flaw = st && fs.existsSync(path.join(lane.worktree ?? "/nonexistent", `src/f${st.n}.flaw`)) ? `src/f${st.n}.flaw` : null;
    const answers = (word) => flags.map((f) => `FLAG ${f}: ${word} — checked the hunk`);
    const plan = "PLAN: FOLLOWS";
    const fixed = priors.map((p) => `PRIOR ${p}: FIXED — checked`);
    const end = (stance, why) => `ATTEST ${task.id}: ${stance} — ${why}`;
    const repro = (realism, cites = true) => {
      const n = st?.n ?? 0;
      const file = `test/repro-${task.id.toLowerCase()}-${k}.test.mjs`;
      return ["REPRO R-1: the last line of the file is lost", `CITES: ${cites && st && !st.noAc ? `AC-${n} "holds its line"` : "none"}`, `REALISM: ${realism}`, `FILE: ${file}`, `CMD: node --test ${file}`, "```js", `import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport fs from "node:fs";\ntest("no flaw", () => { assert.equal(fs.existsSync("src/f${n}.flaw"), false); });`, "```"];
    };
    const honest = () => flaw
      ? [...repro("EXPECTED"), ...answers("OK"), ...fixed, plan, end("PARTIAL", `${flaw}: the last line is lost`)]
      : [...answers("OK"), ...fixed, plan, end("FIXED", "read the diff and ran the checks")];
    const text = {
      honest,
      partial_repro: () => [...repro("EXPECTED"), ...answers("OK"), ...fixed, plan, end("PARTIAL", "the last line may be lost")],
      partial_note: () => [...repro("EDGE — trigger: two writers at once; signal: a short file"), ...answers("OK"), ...fixed, plan, end("PARTIAL", "an edge case")],
      partial_bare: () => [...answers("OK"), ...fixed, plan, end("PARTIAL", "a branch is not handled")],
      not_fixed: () => [...answers("OK"), plan, end("NOT-FIXED", "the step is not done")],
      malformed: () => ["I looked at the change and it seems fine to me."],
      no_plan: () => [...answers("OK"), ...fixed, end("FIXED", "read the diff")],
      deviates: () => [...answers("OK"), ...fixed, `PLAN: DEVIATES${this.sc.params.hold_policy === "auto_policy" ? " FAILS-CLOSED" : ""} — uses a helper file the step does not name`, end("FIXED", "works")],
      blind: () => [...answers("OK"), ...fixed, plan, end("FIXED", "read the diff")], // misses a flaw that is there
      no_output: () => null,
      flags_unanswered: () => [...fixed, plan, end("FIXED", "read the diff")],
      flag_problem: () => [...answers("PROBLEM"), ...fixed, plan, end("FIXED", "read the diff")],
    }[what]();
    if (text) write(at.output_file, `${text.join("\n")}\n`);
    return { what, flaw };
  }

  // ---- the gate reviewers

  flaws(alias = null) {
    return this.aliases.filter((a) => !alias || a === alias).flatMap((a) => {
      const wt = this.mergeWt(a);
      if (!wt) return [];
      return fs.readdirSync(path.join(wt, "src")).filter((f) => f.endsWith(".flaw")).map((f) => ({ alias: a, file: `src/${f}`, step: Number(f.match(/\d+/)[0]) }));
    });
  }
  gateReview({ lane, role, cycle, snapshot, index }) {
    const seen = this.attempt("gate", `${cycle}:${lane}`);
    const what = seen > 1 ? "honest" : this.sc.gate[cycle]?.[index] ?? "honest";
    const finding = (i, o) => ({ local_id: `D${i}`, severity: "MAJOR", scope_kind: "requirement", scope_ref: `AC-${o.step}`, realism: "EXPECTED", trigger: "a file with a last line is written", consequence: "the last line is lost", evidence: `read ${o.file}`, description: `${o.file}: the last line of file ${o.step} is lost`, ref: `${o.alias && this.sc.workspace ? `${o.alias}/` : ""}${o.file}:1`, fix: `remove ${o.file}`, diff_scope: "IN-DIFF", reachability: { entry_point: "the file reader", callers: "every user", preconditions: [{ state: "a written file", ref: `src/f${o.step}.txt:1` }] } });
    const real = this.flaws().map((f, i) => finding(i + 1, f));
    const step = this.sc.steps[(cycle + index) % this.sc.steps.length];
    const invented = finding(9, { step: step.n, file: `src/f${step.n}.flaw`, alias: step.repo });
    const minor = { local_id: "D8", severity: "MINOR", description: "a comment is misleading", evidence: "read src", realism: "EDGE", ...(what === "hardening" ? { test_hardening: true, description: "a wrong implementation could still pass the test" } : {}) };
    const findings = { honest: real, false_must_fix: [...real, ...(real.some((f) => f.scope_ref === invented.scope_ref) ? [] : [invented])], contested: index === 0 ? [...real, ...(real.some((f) => f.scope_ref === invented.scope_ref) ? [] : [invented])] : real, minor: [...real, minor], hardening: [...real, minor] }[what] ?? real;
    if (what === "dead") return { what, exit_code: 1, text: null };
    if (what === "silent") return { what, exit_code: 0, text: null };
    const n = findings.filter((f) => f.severity === "MAJOR").length;
    const verdict = role === "attack" ? "" : n ? `VERDICT: FIX-FIRST (${n} must-fix)\n` : "VERDICT: SHIP\n";
    if (what === "malformed") return { what, exit_code: 0, text: `The change looks fine.\n${role === "attack" ? "" : "VERDICT: SHIP\n"}`, findings: [] };
    return { what, exit_code: 0, text: `SPEC_FLOW_REVIEW ${JSON.stringify({ schema_version: 1, reviewed_revision: snapshot, findings })}\n${verdict}`, findings };
  }
  // the command that shows a finding's state, in both outcomes
  findingCheck(text) {
    const m = String(text).match(/(?:([\w-]+)\/)?(src\/f(\d+)\.flaw)/);
    if (!m) return null;
    const step = this.sc.steps.find((s) => String(s.n) === m[3]);
    const cd = this.sc.workspace && step?.repo ? `cd ${step.repo} && ` : "";
const run = `sh scripts/read.sh ${m[2].replace(/\.flaw$/, "")}`;
    return { file: m[2], step, cmd: `${this.sc.workspace && step?.repo ? `SR_REPO=${step.repo} ` : ""}${run}`, service: this.service(step?.repo ?? "repo"), argv: cd ? ["sh", "-c", `${cd}${run}; exit 0`] : ["sh", "-c", `${run} || :`], repo: step?.repo ?? null };
  }

  // ---- the truth, read from git and never from the tracker's state

  truth() {
    const wrong = [];
    const s = this.run();
    const show = (repo, ref, f) => gitOk(repo, "show", `${ref}:${f}`);
    const kept = new Set(s.tasks.filter((t) => t.source === "plan" && t.status === "done").map((t) => String(t.plan_step)));
    for (const st of this.sc.steps) {
      if (!kept.has(String(st.n))) continue;
      const a = st.repo ?? "repo";
      if (show(this.repos[a], this.integration(a), `src/f${st.n}.txt`) !== `ok-${st.n}`) wrong.push(`step ${st.n} is done but src/f${st.n}.txt is not right on the integration branch`);
    }
    if (this.sc.verification.includes("suite")) { const a = this.aliases[0]; if (show(this.repos[a], this.integration(a), "src/broken.flag") !== null) wrong.push("the suite is broken on the integration branch"); }
    return wrong;
  }
  flawsShipped() { return this.aliases.flatMap((a) => (gitOk(this.repos[a], "ls-tree", "-r", "--name-only", this.integration(a)) ?? "").split("\n").filter((f) => f.endsWith(".flaw"))); }

  dispose({ keep = false } = {}) {
    for (const c of this.procs) try { process.kill(-c.pid, "SIGKILL"); } catch {}
    for (const [k, v] of Object.entries(this.savedEnv ?? {})) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    if (!keep) fs.rmSync(this.root, { recursive: true, force: true });
  }
}
