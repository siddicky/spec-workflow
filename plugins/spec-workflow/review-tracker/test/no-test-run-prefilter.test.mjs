import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { tmpRoot, write } from "./helpers/realign.mjs";
import { NO_TEST_RUN_HOOK, NO_TEST_RUN_HOOK_NODE, blockedReason } from "../companions/_shared/no-test-run.mjs";

const SH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "companions", "_shared", "no-test-run.sh");
const root = tmpRoot("rt-no-test-prefilter-");
write(path.join(root, "a.test.mjs"), "");
write(path.join(root, "test-b.mjs"), "");
write(path.join(root, "plain.mjs"), "");
fs.mkdirSync(path.join(root, "dir"));

const event = (command, extra = {}) => JSON.stringify({ tool_name: "Bash", cwd: root, tool_input: { command }, ...extra });
const hook = (cmd, input) => {
  const r = spawnSync("/bin/sh", ["-c", cmd], { input, encoding: "utf8" });
  return { status: r.status, stderr: r.stderr, stdout: r.stdout };
};
// the same event through the old path (always Node) and the new one (prefilter first)
const both = (input) => [hook(NO_TEST_RUN_HOOK_NODE, input), hook(NO_TEST_RUN_HOOK, input)];

const CORPUS = [
  // refused
  "node-tests.sh --all", "./scripts/node-tests.sh --all", "bash /x/y/node-tests.sh --all 2>&1 | tail", "cd dir && node-tests.sh --all",
  "node --test", "node --test dir", "node --test 'test/*.test.mjs'", "node --test missing.test.mjs", "node --test plain.mjs",
  "cd dir && node --test", "node --test --test-name-pattern x", "/usr/local/bin/node --test", "env FOO=1 node --test",
  "(cd dir; node --test)", "echo hi; node --test", "true || node --test", "echo $(node --test)", "echo `node --test`",
  "node  --test\n", "x\nnode --test", "node --test a.test.mjs b-missing.test.mjs",
  "node-te\"sts.sh\" --a'l'l", "no\"de\" --te\"st\"", "n'o'de --test", "\"node\" '--test'",
  // allowed
  "node --test a.test.mjs", "node --test test-b.mjs 2>&1", "node --test --test-concurrency=4 a.test.mjs", "node-tests.sh", "node-tests.sh --default",
  "node-tests.sh --regression", "ls -la", "git status", "echo node --test", "npm test", "pnpm test", "yarn test", "npx vitest", "pytest -x", "go test ./...", "cargo test",
  "make test", "bun test", "jest", "mocha", "NODE --TEST", "NODE-TESTS.SH --ALL", "node\\\n --test", "node \\\n--test", "echo $(ls)", "env FOO=1 npm test",
  "node script.mjs --tests", "node --tes", "node --te st", "node-tests .sh --all", "node-tests.sh --al", "",
];

test("the prefiltered hook decides exactly as the always-Node hook on a corpus of commands", () => {
  let denied = 0;
  for (const command of CORPUS) {
    const [old, now] = both(event(command));
    assert.deepEqual(now, old, `command ${JSON.stringify(command)}`);
    if (old.status === 2) denied++;
  }
  assert.ok(denied >= 15, `only ${denied} refusals in the corpus`);
});

test("the prefiltered hook matches the Node hook on odd events: other tools, bad JSON, escapes, empty input", () => {
  const raw = event("node --test");
  const inputs = [
    "", "\n", "{}", "not json", raw.slice(0, 20), event("node --test", { tool_name: "Read" }).replace('"Bash"', '"Read"'),
    // \u escapes spell the command without showing it
    raw.replace("node", "\\u006eode"), raw.replace("--test", "\\u002d\\u002dtest"), raw.replace("--test", "--\\u0074est"),
    event("node-tests.sh --all").replace("node-tests.sh", "node-tests\\u002esh"), event("node-tests.sh --all").replace("--all", "\\u002d-all"),
    raw.replace("/", "\\/"), event("node-tests.sh --all").replace(/\//g, "\\/"), raw.replace("node", "NODE"),
    // key order, extra fields, whitespace around JSON
    `  ${raw}\n\n`, JSON.stringify({ cwd: root, tool_input: { command: "node --test" }, tool_name: "Bash" }), JSON.stringify({ tool_name: "Bash", tool_input: { command: "node --test", description: "x" } }),
    JSON.stringify({ tool_name: "Bash", tool_input: { command: ["node --test"] } }), JSON.stringify({ tool_name: "Bash", tool_input: {} }),
    JSON.stringify({ tool_name: "Bash", tool_input: { command: "node --test" }, cwd: path.join(root, "dir") }),
    event("echo " + "x".repeat(200000) + "; node --test"), event("a".repeat(300000)),
  ];
  for (const input of inputs) {
    const [old, now] = both(input);
    assert.deepEqual(now, old, `input ${JSON.stringify(input.slice(0, 120))}`);
  }
});

test("an event holding none of the words the Node script reacts to never starts Node", () => {
  const fake = path.join(root, "fakenode");
  const log = path.join(root, "fakenode.log");
  write(fake, `#!/bin/sh\necho started >> ${log}\ncat >/dev/null\n`);
  fs.chmodSync(fake, 0o755);
  const calls = (input) => {
    fs.rmSync(log, { force: true });
    const r = spawnSync("/bin/sh", [SH, fake, "unused.mjs"], { input, encoding: "utf8" });
    assert.equal(r.status, 0);
    return fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").length : 0;
  };
  for (const c of ["ls -la", "git status", "npm test", "pytest", "go test ./...", "make test", "node app.mjs", "node-tests.sh --default", "echo --all"])
    assert.equal(calls(event(c)), 0, c);
  for (const c of ["node --test", "node-tests.sh --all", "NODE --TEST", "no\"de\" --te\"st\""]) assert.equal(calls(event(c)), 1, c);
  assert.equal(calls(event("ls").replace("ls", "\\u006cs")), 1, "any \\u escape goes to Node");
});

// Property: whenever the Node script could refuse a command, the prefilter hands the event to Node. Random commands are built
// from the words it reacts to, joined by separators, with quotes, backslashes and case changes inserted inside the words.
test("the prefilter hands every command blockedReason refuses to Node (randomised)", () => {
  const fake = path.join(root, "fakenode2");
  const log = path.join(root, "fakenode2.log");
  write(fake, `#!/bin/sh\necho started >> ${log}\ncat >/dev/null\n`);
  fs.chmodSync(fake, 0o755);
  let seed = 12345;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
  const pick = (a) => a[rnd(a.length)];
  const WORDS = ["node", "/usr/bin/node", "--test", "--all", "node-tests.sh", "./node-tests.sh", "a.test.mjs", "dir", "plain.mjs", "test-b.mjs", "npm", "test", "vitest", "2>&1", ">", "out", "x", "env", "FOO=1", "cd", "-"];
  const SEPS = [" ", " ", " ", " && ", " ; ", " | ", " || ", "\n", " $(", " `", ") ", " \\\n"];
  const mangle = (w) => {
    let out = w;
    if (rnd(5) === 0) { const i = rnd(out.length); out = out.slice(0, i) + pick(["'", '"', "`", "\\"]) + out.slice(i); }
    if (rnd(6) === 0) out = pick(["'", '"']) + out + (rnd(2) ? pick(["'", '"']) : "");
    if (rnd(8) === 0) out = out.toUpperCase();
    return out;
  };
  let refused = 0;
  for (let n = 0; n < 1500; n++) {
    let command = "";
    // half of the commands are built around a refusing pair, the rest are random words
    const seedWords = rnd(2) ? pick([["node", "--test"], ["/usr/bin/node", "--test"], ["node-tests.sh", "--all"], ["./node-tests.sh", "--all"]]) : [];
    const len = 1 + rnd(5);
    const ws = [...Array.from({ length: len }, () => pick(WORDS))];
    if (seedWords.length) { ws.splice(rnd(ws.length + 1), 0, seedWords[0]); ws.splice(ws.indexOf(seedWords[0]) + 1 + rnd(2), 0, seedWords[1]); }
    for (let i = 0; i < ws.length; i++) command += (i ? pick(SEPS) : "") + mangle(ws[i]);
    const why = blockedReason(command, root);
    if (!why) continue;
    refused++;
    fs.rmSync(log, { force: true });
    spawnSync("/bin/sh", [SH, fake, "unused.mjs"], { input: event(command), encoding: "utf8" });
    assert.ok(fs.existsSync(log), `refused (${why}) but never reached Node: ${JSON.stringify(command)}`);
  }
  assert.ok(refused >= 40, `only ${refused} refused commands generated`);
});

test("the hook command runs the prefilter first, then the Node script; the Node-only command stays available", () => {
  assert.match(NO_TEST_RUN_HOOK, /no-test-run\.sh/);
  assert.match(NO_TEST_RUN_HOOK, /no-test-run\.mjs/);
  assert.ok(!/no-test-run\.sh/.test(NO_TEST_RUN_HOOK_NODE));
});

// The whole suite however it is spelled: run-all.sh, or node --test naming the files one by one.
const big = path.join(root, "big");
const half = path.join(root, "half");
for (let i = 0; i < 40; i++) write(path.join(big, `t${i}.test.mjs`), "");
for (let i = 0; i < 6; i++) write(path.join(half, `h${i}.test.mjs`), "");
const named = (d, n) => Array.from({ length: n }, (_, i) => `${path.basename(d)}/${d === big ? "t" : "h"}${i}.test.mjs`).join(" ");
const refusedWith = (command, why) => {
  const r = hook(NO_TEST_RUN_HOOK, event(command));
  assert.equal(r.status, 2, `${command}: ${r.stderr}`);
  assert.match(r.stderr, why);
  assert.match(r.stderr, /Run only the test files your change touches/);
};

test("run-all.sh is refused, however it is called", () => {
  for (const c of ["run-all.sh", "bash test/run-all.sh 2>&1 | tail", "cd x && ./r\"un-all.sh\"", "./run\\-all.sh", "env CI=1 zsh -x test/run-all.sh"]) refusedWith(c, /run-all\.sh runs the whole suite/);
});

test("a redirection touching its word, or a shell -c string, does not hide a suite run", () => {
  refusedWith("node --test>/tmp/x.log", /no test file/);
  refusedWith("./test/run-all.sh>/tmp/x.log", /run-all\.sh runs the whole suite/);
  refusedWith("bash -lc 'node --test'", /no test file/);
  refusedWith("(node --test)", /no test file/);
  refusedWith("true & ./run-all.sh", /run-all\.sh runs the whole suite/);
  for (const c of ["bash -o pipefail test/run-all.sh", "env -i bash test/run-all.sh", "if true; then ./test/run-all.sh; fi"]) refusedWith(c, /run-all\.sh runs the whole suite/);
  refusedWith("bash -e -c 'node --test'", /no test file/);
  refusedWith("bash -c -- 'node --test'", /no test file/);
  refusedWith("\"./run-all.sh\">out", /run-all\.sh runs the whole suite/);
  refusedWith("sleep 1& ./run-all.sh", /run-all\.sh runs the whole suite/);
  refusedWith("timeout --signal TERM 60 ./test/run-all.sh", /run-all\.sh runs the whole suite/);
  refusedWith("nodejs --test", /no test file/);
  refusedWith("npx node@22 --test", /no test file/);
  refusedWith("cat <<EOF > x.txt\nnotes\nEOF\nnode --test", /no test file/);
  refusedWith("zsh test/ordinary-suite.sh", /ordinary-suite\.sh runs the whole suite/);
  refusedWith("node --test a.test.mjs $(find . -name '*.test.mjs')", /command substitution/);
  refusedWith("node --test a.test.mjs \\\n $(find . -name '*.test.mjs')", /command substitution/);
  refusedWith("bash --noprofile --norc -c 'node --test'", /no test file/);
  refusedWith("node --test>\"$log\"", /no test file/);
  refusedWith("node \\\n --test", /no test file/);
  for (const c of ["caffeinate -i ./test/run-all.sh", "env -u NODE_OPTIONS ./test/run-all.sh", "timeout 600 ./test/run-all.sh"]) refusedWith(c, /run-all\.sh runs the whole suite/);
});

test("2>&1 before a named file does not swallow the file", () => {
  assert.equal(hook(NO_TEST_RUN_HOOK, event("node --test 2>&1 a.test.mjs")).status, 0);
});

test("node --test naming more than 15 test files is refused", () => {
  refusedWith(`node --test --test-concurrency=6 ${named(big, 16)}`, /names 16 test files, more than 15/);
});

test("node --test naming more than half of a directory's test files is refused", () => {
  refusedWith(`node --test ${named(half, 4)}`, /names 4 of the 6 test files in .*half, more than half/);
});

test("node --test with a few named test files is allowed", () => {
  for (const c of [`node --test --test-concurrency=6 ${named(big, 3)}`, `node --test ${named(half, 2)}`, "node --test a.test.mjs ./test-b.mjs",
    "node --test --test-concurrency 1 a.test.mjs", "node --test -- a.test.mjs", "node --test --experimental-test-coverage a.test.mjs",
    "node --test --experimental-test-coverage --test-coverage-lines 90 a.test.mjs", "node --test --test-name-pattern=\"hold policy\" a.test.mjs", "node --test --env-file-if-exists .env a.test.mjs", "node --test a.test.mjs # focused check", "grep -E 'node-tests.sh|run-all.sh' README.md",
    "git commit -m 'Document the workflow; run-all.sh is for CI'", "node --test a.test.mjs > \"$(mktemp)\"", "node --test a.test.mjs > $(mktemp)", "node --test a.test.mjs > /tmp/test-$(date +%s).log", "git commit -F - <<'EOF'\nrun-all.sh runs CI checks.\nnode --test\nEOF", "command -v run-all.sh", "git grep -F -e nodejs -e --test", "git grep -F -e bash -e -c -e run-all.sh",
    "git status # check the tree; run-all.sh runs in CI", "grep -rn \"node --test\\|npm test\" .", "node --test --inspect-port 9230 a.test.mjs", "git diff -- test/run-all.sh", "cat run-all.sh"]) {
    const r = hook(NO_TEST_RUN_HOOK, event(c));
    assert.equal(r.status, 0, `${c}: ${r.stderr}`);
  }
});

test("cd ~/... is read as the home directory, so named files there are not taken for missing paths", () => {
  const home = path.join(root, "home");
  write(path.join(home, "proj", "x.test.mjs"), "");
  const cmd = ["cd ~/proj", "&&", "node", "--test", "x.test.mjs"].join(" ");
  const r = spawnSync("/bin/sh", ["-c", NO_TEST_RUN_HOOK], { input: event(cmd), encoding: "utf8", env: { ...process.env, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
});
