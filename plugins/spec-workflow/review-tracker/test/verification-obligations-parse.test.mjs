// Step 2 of the preflight-lifecycle plan: every non-manual Verification bullet with a backticked command becomes exactly
// one obligation {claim, cmd, bullet, state, waiting_on, named_paths, reason?}, with its producer inferred from the steps'
// `Files:` lines (spec D8, AC-7). Expected values come from the plan's pins P-7.1..P-7.7.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commandClaim } from "../server/orbstack.mjs";
import { namedPathsOf, parsePlan } from "../server/impl.mjs";
import { createNewRulesBuild, makeRepo, git, read, refused, runtimeFor, write } from "./helpers/realign.mjs";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rt-obligations-")));
const stateDir = path.join(root, "state");
const overrides = {
  HOME: path.join(root, "home"),
  TMPDIR: root,
  REVIEW_TRACKER_NO_STDIO: "1",
  REVIEW_TRACKER_STATE_DIR: stateDir,
  REVIEW_TRACKER_COMPANION_ROOT: fileURLToPath(new URL("../companions", import.meta.url)),
  TYPESAFE_API_KEY: undefined,
  REVIEW_TRACKER_JEV_FAKE: undefined,
  SPEC_RALPH_EXECUTOR_CMD: undefined,
};
const saved = Object.fromEntries(Object.keys(overrides).map((key) => [key, process.env[key]]));
for (const [key, value] of Object.entries(overrides)) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
fs.mkdirSync(overrides.HOME, { recursive: true });
process.on("exit", () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});
const { tools } = await import("../server/review-tracker.mjs");

// A plan whose step i declares the paths files[i - 1] on its own `Files:` line (the first one always declares its AC's
// file), with one AC per step and the given Verification bullets written verbatim.
function plan({ files = [[], []], bullets = [], repos = null } = {}) {
  const steps = files.map((extra, i) => {
    const n = i + 1;
    const alias = repos ? repos[i % repos.length] : null;
    const decl = [`src/f${n}.txt`, ...extra].map((f) => `\`${f}\``).join(", ");
    return `### Step ${n}. Add file ${n}\nDepends on: none\n${alias ? `Repo: ${alias}\n` : ""}Files: ${decl}\n`;
  });
  const rows = files.map((_, i) => `| AC-${i + 1} | ${i + 1} | [static_assertion] [new] \`test -f src/f${i + 1}.txt\` |`);
  const reposSection = repos ? `## Repos\n\n${repos.map((a) => `- \`${a}\` — the ${a} repo`).join("\n")}\n\n` : "";
  return `# obligations fixture\n> Status: APPROVED by user on 2026-12-04\n\n${reposSection}## Steps\n\n${steps.join("\n")}\n## AC trace table\n\n| AC | Delivering step | Verified by |\n|---|---|---|\n${rows.join("\n")}\n\n## Verification\n\n${bullets.map((b) => `- ${b}`).join("\n")}\n`;
}

let seq = 0;
const fresh = (name) => makeRepo(root, `${name}-${++seq}`, { stateDir });
const head = (repo) => git(repo, "rev-parse", "HEAD");
const parse = (repo, text) => parsePlan(text, process.env.PATH, repo, null, head(repo));
const acClaims = (n) => Array.from({ length: n }, (_, i) => `AC-${i + 1}`);

async function build(name, text, steps, { manual = [], params = {} } = {}) {
  const repo = fresh(name);
  const file = path.join(root, `${name}-${seq}.plan.md`);
  write(file, text);
  const parsed = parse(repo, text);
  const claims = [...acClaims(steps), ...parsed.verificationObligations.map((o) => o.claim), ...manual];
  const call = { plan_path: file, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null }, runtime: runtimeFor(claims, { manual }) };
  const run = await createNewRulesBuild(tools, root, { name, repo, plan: file, runtime: call.runtime, params });
  return { repo, run, call, state: () => read(run.state_file) };
}

test("P-7.1 a script operand declared by step 1's Files: is deferred on T-1 and kept out of verification", () => {
  const repo = fresh("p71");
  const parsed = parse(repo, plan({ files: [["scripts/x/check.sh"], []], bullets: ["`bash scripts/x/check.sh`"] }));
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.verificationObligations, [{
    claim: commandClaim("bash scripts/x/check.sh"),
    cmd: "bash scripts/x/check.sh",
    bullet: "`bash scripts/x/check.sh`",
    state: "deferred",
    waiting_on: ["T-1"],
    named_paths: ["scripts/x/check.sh"],
  }]);
  assert.ok(!parsed.verification.some((v) => v.cmd === "bash scripts/x/check.sh"));
});

test("P-7.2 a missing path declared by two steps is refused by preflight and creation, naming the path and both steps", async () => {
  const repo = fresh("p72");
  const file = path.join(root, "p72.plan.md");
  const text = plan({ files: [["scripts/x/check.sh"], ["scripts/x/check.sh"]], bullets: ["`bash scripts/x/check.sh`"] });
  write(file, text);
  const call = {
    plan_path: file, repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null },
    runtime: runtimeFor([...acClaims(2), commandClaim("bash scripts/x/check.sh")]),
  };
  const pre = await tools.preflight_impl_run.run(call);
  assert.equal(pre.ready, false);
  const problem = pre.problems.find((p) => p.includes("scripts/x/check.sh"));
  assert.ok(problem, JSON.stringify(pre.problems));
  assert.match(problem, /\bT-1\b/);
  assert.match(problem, /\bT-2\b/);
  const msg = await refused(tools.create_impl_run.run(call));
  assert.ok(msg.includes(problem), msg);
});

test("P-7.3 a missing path no step declares is blocked with the producer reason, stored and listed by impl_status", async () => {
  // a run with a blocked obligation is created with probing bypassed and the operator's reason (plan pin rule, review F-020)
  const bypass = { preflight_verification: false, preflight_bypass_reason: "tools/verify.sh is installed by hand on the build host" };
  const { run, state } = await build("p73", plan({ bullets: ["`./tools/verify.sh`"] }), 2, { params: bypass });
  const stored = state().verification_obligations;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].cmd, "./tools/verify.sh");
  assert.equal(stored[0].claim, commandClaim("./tools/verify.sh"));
  assert.equal(stored[0].state, "blocked");
  assert.equal(stored[0].reason, "no declared producer for tools/verify.sh");
  assert.ok(!state().verification.some((v) => v.cmd === "./tools/verify.sh"));
  assert.equal(state().skipped_verification, undefined);
  const status = await tools.impl_status.run({ run_id: run.run_id });
  const shown = status.verification_obligations.find((o) => o.claim === commandClaim("./tools/verify.sh"));
  assert.equal(shown.disposition, "blocked");
});

test("P-7.4 three command bullets, a manual bullet and a prose bullet give exactly three obligations that survive a resume", async () => {
  const bullets = [
    "`node --version` prints the version",
    "`bash scripts/x/check.sh`",
    "`./tools/verify.sh`",
    "[manual:look] Look at the page and confirm it renders.",
    "Read the report by hand; nothing to run.",
  ];
  const { run, call, state } = await build("p74", plan({ files: [["scripts/x/check.sh"], []], bullets }), 2, { manual: ["manual:look"], params: { preflight_verification: false, preflight_bypass_reason: "tools/verify.sh has no producer yet" } });
  const first = state().verification_obligations;
  assert.equal(first.length, 3);
  assert.equal(new Set(first.map((o) => o.claim)).size, 3);
  assert.deepEqual(first.map((o) => o.state), ["active", "deferred", "blocked"]);
  assert.deepEqual(state().verification, [{ cmd: "node --version" }]);
  const status = await tools.impl_status.run({ run_id: run.run_id });
  assert.deepEqual(status.verification_obligations.map((o) => o.disposition), ["pending", "deferred", "blocked"]);
  const again = await tools.create_impl_run.run(call);
  assert.equal(again.resumed, true);
  assert.deepEqual(state().verification_obligations, first);
});

test("P-7.5 a directly invoked script created by step 1 keeps its command and claim, deferred on T-1", async () => {
  const { state } = await build("p75", plan({ files: [["scripts/x/check.sh"], []], bullets: ["`./scripts/x/check.sh`"] }), 2);
  const [o] = state().verification_obligations;
  assert.equal(o.cmd, "./scripts/x/check.sh");
  assert.equal(o.claim, commandClaim("./scripts/x/check.sh"));
  assert.equal(o.state, "deferred");
  assert.deepEqual(o.waiting_on, ["T-1"]);
  assert.deepEqual(o.named_paths, ["scripts/x/check.sh"]);
});

test("P-7.6 a bare operand is a named path only when a Files: entry declares it", () => {
  const repo = fresh("p76");
  const declared = parse(repo, plan({ files: [["check.sh"], []], bullets: ["`bash check.sh`"] })).verificationObligations;
  assert.equal(declared.length, 1);
  assert.equal(declared[0].state, "deferred");
  assert.deepEqual(declared[0].waiting_on, ["T-1"]);
  assert.deepEqual(declared[0].named_paths, ["check.sh"]);
  const undeclared = parse(repo, plan({ bullets: ["`bash check.sh`"] })).verificationObligations;
  assert.equal(undeclared.length, 1);
  assert.equal(undeclared[0].state, "active");
  assert.deepEqual(undeclared[0].named_paths, []);
});

test("P-7.7 the same command in two repos gives two obligations with repo-qualified commands and distinct claims", () => {
  const api = fresh("api");
  const web = fresh("web");
  const text = plan({ repos: ["api", "web"], bullets: ["[api] `npm run typecheck`", "[web] `npm run typecheck`"] });
  const parsed = parsePlan(text, process.env.PATH, null, { repos: { api, web } }, { api: head(api), web: head(web) });
  const obs = parsed.verificationObligations;
  assert.equal(obs.length, 2);
  // the repo routing prefix itself is pinned, not just the alias somewhere in the command (review F-017)
  assert.equal(obs[0].cmd, "SR_REPO=api npm run typecheck");
  assert.equal(obs[1].cmd, "SR_REPO=web npm run typecheck");
  assert.equal(obs[0].claim, commandClaim("SR_REPO=api npm run typecheck"));
  assert.equal(obs[1].claim, commandClaim("SR_REPO=web npm run typecheck"));
  assert.notEqual(obs[0].claim, obs[1].claim);
});

test("a + list example inside a fenced code block or an HTML comment under Verification is not an obligation (review F-015)", () => {
  const repo = fresh("hidden");
  const text = plan({ bullets: ["`node --version`"] }) + [
    "+ `npm --version`",
    "",
    "```markdown",
    "+ `echo backtick-fenced-example`",
    "```",
    "",
    "~~~markdown",
    "+ `echo tilde-fenced-example`",
    "~~~",
    "",
    "<!--",
    "+ `echo commented-example`",
    "-->",
    "<!-- + `echo one-line-comment-example` -->",
    "",
  ].join("\n");
  const parsed = parse(repo, text);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.verificationObligations.map((o) => o.cmd), ["node --version", "npm --version"]);
  assert.ok(!parsed.verification.some((v) => /example/.test(v.cmd)), JSON.stringify(parsed.verification));
});

test("P-17.2 a setup-installed program and an expanded program path are active and runnable, and the build is created (review F-016)", async () => {
  // node_modules is not git-ignored in this fixture repo and absent from its checkout: the recipe's setup installs it
  const bullets = ["`./node_modules/.bin/eslint src`", "`$TOOLS/bin/check src`", "`$TOOLS/bin/true`"];
  const cmds = ["./node_modules/.bin/eslint src", "$TOOLS/bin/check src", "$TOOLS/bin/true"];
  const repo = fresh("p172");
  const parsed = parse(repo, plan({ bullets }));
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.verificationObligations.map((o) => [o.cmd, o.state]), cmds.map((c) => [c, "active"]));
  assert.deepEqual(parsed.verification.map((v) => v.cmd), cmds);
  const bypass = { preflight_verification: false, preflight_bypass_reason: "the approved environment runs these commands" };
  const { state } = await build("p172b", plan({ bullets }), 2, { params: bypass });
  assert.deepEqual(state().verification_obligations.map((o) => [o.cmd, o.state]), cmds.map((c) => [c, "active"]));
  for (const c of cmds) assert.ok(state().verification.some((v) => v.cmd === c), c);
  // a bare program name is active and runnable too: whether it resolves is the approved environment's call, never the parser's
  const bare = parse(repo, plan({ bullets: ["`no-such-program-f016 src`"] }));
  assert.equal(bare.verificationObligations[0].state, "active");
  assert.deepEqual(bare.verification, [{ cmd: "no-such-program-f016 src" }]);
});

test("an inline HTML comment and a fence nested in a list item hide their commands; the text around them stays (review F-015, N-2)", () => {
  const repo = fresh("hidden-n2");
  const text = plan({ bullets: ["`node --version` <!-- or `echo inline-comment-example` -->"] }) + [
    // an inline comment spans the item's continuation lines; the "+" line is indented past a list marker's reach, so it
    // continues the paragraph (an unindented one would start a new item and end the paragraph, as CommonMark reads it)
    "+ `npm --version` <!-- a comment that",
    "      + `echo spanning-inline-comment-example`",
    "  --> and `git --version`",
    "+ `npm --version` <!-- an inline comment still open",
    "<!-- a line starting a comment inside it -->",
    "+ `git --version`",
    "- Example of a bullet:",
    "  ```markdown",
    "  + `echo indented-fence-example`",
    "  ```",
    "- ```sh",
    "  echo list-item-fence-example",
    "  + `echo list-item-fence-bullet-example`",
    "  ```",
    "1. ~~~",
    "   + `echo ordered-list-fence-example`",
    "   ~~~",
    "+ `grep -c '<!--' README.md`",
    "",
  ].join("\n");
  const parsed = parse(repo, text);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.verificationObligations.map((o) => o.cmd), ["node --version", "npm --version", "npm --version", "git --version", "grep -c '<!--' README.md"]);
  assert.ok(!parsed.verification.some((v) => /example/.test(v.cmd)), JSON.stringify(parsed.verification));
});

test("a glob, an absolute tool and a gitignored tool path are never named, missing or blocked", () => {
  const repo = fresh("tools");
  fs.appendFileSync(path.join(repo, ".git", "info", "exclude"), "node_modules/\n");
  const parsed = parse(repo, plan({ bullets: ["`node --test test/*.test.mjs`", "`/usr/bin/env true --x`", "`node_modules/.bin/eslint .`"] }));
  const byCmd = Object.fromEntries(parsed.verificationObligations.map((o) => [o.cmd, o]));
  assert.equal(byCmd["node --test test/*.test.mjs"].state, "active");
  assert.deepEqual(byCmd["node --test test/*.test.mjs"].named_paths, []);
  assert.equal(byCmd["/usr/bin/env true --x"].state, "active");
  assert.equal(byCmd["node_modules/.bin/eslint ."].state, "active");
});

test("an `after step N` suffix defers on that step, and an unknown step is a plan problem", () => {
  const repo = fresh("after");
  const ok = parse(repo, plan({ bullets: ["`node --version` after step 1, step 2"] }));
  assert.deepEqual(ok.verificationObligations[0].waiting_on, ["T-1", "T-2"]);
  assert.equal(ok.verificationObligations[0].state, "deferred");
  const bad = parse(repo, plan({ bullets: ["`node --version` after step 9"] }));
  assert.ok(bad.problems.some((p) => p.includes("after step 9")), JSON.stringify(bad.problems));
});

test("a multi-repo plan resolves a named path and its producers in the bullet's own repo", () => {
  const api = makeRepo(root, `api-${++seq}`, { stateDir, files: { "scripts/x/check.sh": "exit 0\n" } });
  const web = fresh("web");
  const text = plan({
    repos: ["api", "web"],
    files: [["scripts/x/check.sh"], ["scripts/x/check.sh"]],
    bullets: ["[api] `bash scripts/x/check.sh`", "[web] `bash scripts/x/check.sh`"],
  });
  const parsed = parsePlan(text, process.env.PATH, null, { repos: { api, web } }, { api: head(api), web: head(web) });
  assert.ok(!parsed.problems.some((p) => p.includes("scripts/x/check.sh")), JSON.stringify(parsed.problems));
  const [onApi, onWeb] = parsed.verificationObligations;
  assert.equal(onApi.state, "active");
  assert.deepEqual(onApi.named_paths, ["scripts/x/check.sh"]);
  assert.equal(onWeb.state, "deferred");
  assert.deepEqual(onWeb.waiting_on, ["T-2"]);
});

// Named-path inference reads the first simple command through the shell parser: only a word with no quoted or escaped part,
// no expansion and no glob character names a path, and a line the parser cannot read names nothing; the program word must also contain "/" and not be absolute or ~-prefixed,
// and an operand must equal a declared `Files:` path. Quoted text is never inspected.
test("named paths come only from literal shell words of the first simple command", () => {
  const declared = new Set(["check.sh", "lib/a.js", "test/*.test.mjs", "scripts/x/check.sh"]);
  const table = [
    ["quoted program", `"./scripts/x/check.sh"`, []],
    ["$VAR program", `$DIR/scripts/x/check.sh`, []],
    ["glob program", `./scripts/*/check.sh`, []],
    ["declared glob operand", "node --test test/*.test.mjs", []],
    ["unquoted env assignment prefix", `MODE=strict ./scripts/x/check.sh`, ["scripts/x/check.sh"]],
    ["quoted env assignment prefix", `MODE="strict mode" ./scripts/x/check.sh`, ["scripts/x/check.sh"]],
    ["path inside a quoted argument", `node -e "require('./lib/a.js')"`, []],
    ["operator inside quotes does not end the command", `./run.sh "a && b" check.sh`, ["run.sh", "check.sh"]],
    ["cd first", "cd x && ./run.sh", []],
    ["plain declared operand", "bash check.sh", ["check.sh"]],
    ["quoted declared operand", `bash 'check.sh'`, []],
    ["escaped declared operand", `bash check\\.sh`, []],
    ["undeclared operand", "bash other.sh", []],
    ["leading redirection", ">log ./tools/verify.sh", ["tools/verify.sh"]],
    ["negated program", "! ./tools/verify.sh", ["tools/verify.sh"]],
    ["invalid ${x|y} leaves the line unparsed", "MODE=${x|y} ./scripts/x/check.sh", []],
    ["pipe inside a parameter expansion", "MODE=${x:-a|b} ./scripts/x/check.sh", ["scripts/x/check.sh"]],
    ["comment mentioning a declared file", "node --version # check.sh", []],
    ["here-document body", "cat <<EOF\ncheck.sh\nEOF", []],
    ["command substitution", "echo $(./scripts/x/check.sh) check.sh", ["check.sh"]],
    ["substitution in an assignment-only command", "X=$(./scripts/x/check.sh)", []],
    ["unparseable line", "./scripts/x/check.sh (", []],
    ["backtick substitution in an assignment", "MODE=`pwd` ./scripts/x/check.sh", ["scripts/x/check.sh"]],
    ["redundant ./ prefix", "././scripts/x/check.sh", ["scripts/x/check.sh"]],
    ["quoted cd", `"cd" dir && ./run.sh`, []],
  ];
  for (const [name, cmd, expected] of table) assert.deepEqual(namedPathsOf(cmd, declared), expected, name);
});

// A command span holding shell backticks is written with a longer backtick fence; the whole command reaches the parser.
test("a double-backtick command span keeps its shell backtick substitution, its claim and its producer", () => {
  const repo = fresh("backticks");
  const cmd = "MODE=`pwd` ./scripts/x/check.sh";
  const [o] = parse(repo, plan({ files: [["scripts/x/check.sh"], []], bullets: ["``" + cmd + "``"] })).verificationObligations;
  assert.equal(o.cmd, cmd);
  assert.equal(o.claim, commandClaim(cmd));
  assert.equal(o.state, "deferred");
  assert.deepEqual(o.waiting_on, ["T-1"]);
  assert.deepEqual(o.named_paths, ["scripts/x/check.sh"]);
});

// A Verification command is read from the plan as CommonMark reads it: a list item is any line opened by -, *, + or an
// ordered marker; a code span opens at an unescaped run of n backticks and closes at the next run of exactly n (backslashes
// inside a span are literal); one leading and one trailing space are stripped when both are present. Expected commands are
// what a CommonMark renderer shows inside <code> for each line.
test("Verification bullets and their code spans follow CommonMark", () => {
  const repo = fresh("commonmark");
  const cases = [
    { line: "- `node --version`", cmds: ["node --version"] },
    { line: "* `node --version`", cmds: ["node --version"] },
    { line: "+ `node --version`", cmds: ["node --version"] },
    { line: "1. `node --version`", cmds: ["node --version"] },
    { line: "2) `node --version`", cmds: ["node --version"] },
    { line: "- ``node --version``", cmds: ["node --version"] },
    { line: "- `` node -e 'console.log(`x`)' ``", cmds: ["node -e 'console.log(`x`)'"] },
    { line: "- Run the \\`check\\` with `node --version`", cmds: ["node --version"] },
    { line: "- Run \\`node --version\\` by hand.", cmds: [] },
    { line: "- \\\\`node --version`", cmds: ["node --version"] },
    { line: "- `node --version \\`", cmds: ["node --version \\"] },
    { line: "- `` has no closer, so the later `node --version` is the span", cmds: ["node --version"] },
  ];
  for (const { line, cmds } of cases) {
    const text = plan() + line + "\n";
    const parsed = parse(repo, text);
    assert.deepEqual(parsed.problems, [], line);
    assert.deepEqual(parsed.verificationObligations.map((o) => o.cmd), cmds, line);
    for (const o of parsed.verificationObligations) assert.equal(o.claim, commandClaim(o.cmd), line);
  }
});

test("an escaped backtick in prose is not a span end, so it cannot attach an `after step N` suffix", () => {
  const repo = fresh("escaped-after");
  const [o] = parse(repo, plan() + "- Run \\`x\\` after step 2, then `node --version`\n").verificationObligations;
  assert.equal(o.cmd, "node --version");
  assert.equal(o.state, "active");
  assert.deepEqual(o.waiting_on, []);
});

// A `Files:` continuation is a list like any other the plan holds: every CommonMark list marker (-, *, +, N. and N)) declares
// the path it names, so a directly invoked script it lists keeps its producer (deferred on T-1, P-7.5) instead of being blocked.
test("Files: continuations in every CommonMark list marker style declare their producer", () => {
  const repo = fresh("files-markers");
  const cmd = "./scripts/x/check.sh";
  for (const marker of ["-", "*", "+", "1.", "2)", "10."]) {
    const text = plan({ bullets: ["`" + cmd + "`"] }).replace(
      "Files: `src/f1.txt`\n",
      `Files: \`src/f1.txt\`\n  ${marker} \`scripts/x/check.sh\`\n`,
    );
    const parsed = parse(repo, text);
    assert.deepEqual(parsed.problems, [], marker);
    assert.deepEqual(
      parsed.verificationObligations.map(({ cmd, claim, state, waiting_on }) => ({ cmd, claim, state, waiting_on })),
      [{ cmd, claim: commandClaim(cmd), state: "deferred", waiting_on: ["T-1"] }],
      marker,
    );
  }
});
