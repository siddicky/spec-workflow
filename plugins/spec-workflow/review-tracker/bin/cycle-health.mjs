#!/usr/bin/env node
// Did the agents of a build behave in this cycle? Reads an implement run's tracker.json, its output files and git, and runs no test:
//   node bin/cycle-health.mjs collect <tracker.json | its folder> --out <dir> [--wave <n> | --all]
//     writes <dir>/evidence.md (for the health auditor) and <dir>/evidence.json
//   node bin/cycle-health.mjs check <evidence.json> <answer file>
//     compares the auditor's rows with the tests that may not go; exit 1 when a row breaks a rule or a test has no row
//     It also names the tests that the auditor keeps without naming what asks for them.
//   node bin/cycle-health.mjs prune <evidence.json> [<answer file>] --decision-ref <where> --reason <words> [--only TST-1,TST-4] [--also TST-7]
//     prints the tracker calls that remove or merge the tests the operator approved; it calls nothing itself.
//     The reviewers' tests that the evidence marks GOES are in the list without an auditor's row, so this also works without an answer.
//     --also removes tests that the auditor would keep: the operator's own choice, under the same rules
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHECK_BUDGET_MIN } from "../server/prompts.mjs";
import { readTestLines } from "../server/repro-evidence.mjs";
import { globToRe, testPathMatcher } from "../server/test-paths.mjs";
import { readJUnit } from "../server/test-reports.mjs";

const BUDGET_SEC = CHECK_BUDGET_MIN * 60;
const NOT_WRITTEN_HERE = /(^|\/)(vendor|third_party|node_modules|dist|build)\/|(^|\/)[^/]*(\.lock|-lock\.(json|yaml))$|\.(md|txt|svg|snap|json|csv|ya?ml)$/i;
const LOOKS_TEMPORARY = /(^|\/|[._-])(tmp|temp|scratch|debug|probe|explore|playground|sandbox)([._/-]|$)|\.(bak|orig|rej|log)$/i;
const MAX_FAILED_TESTS = 5; // twin-run and mutation-run cut `failed_tests` to this many names
const MAX_RATIONALE = 4000; // route_wave refuses a longer one

const git = (repo, args) => execFileSync("git", ["--no-optional-locks", "-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
const orNull = (read) => { try { return read(); } catch { return null; } };
const readJson = (file) => orNull(() => JSON.parse(fs.readFileSync(file, "utf8")));
const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const cell = (text) => oneLine(text).replaceAll("|", "\\|");
const seconds = (sec) => (sec === null || sec === undefined ? "-" : `${sec < 10 ? sec.toFixed(1) : Math.round(sec)} s`);
const sum = (list) => list.reduce((total, n) => total + n, 0);

// ---------- what the build recorded ----------

// A run writes its log from its start to its end, so the file's own times say about how long it took.
const secondsOfLog = (log) => orNull(() => { const { birthtimeMs, mtimeMs } = fs.statSync(log); return birthtimeMs > 0 && mtimeMs >= birthtimeMs ? (mtimeMs - birthtimeMs) / 1000 : null; });

/** The tests in the report beside `log`, or null when the run left none: [{name, result, sec}]. */
function testsBeside(log) {
  const base = String(log ?? "").replace(/\.log$/, "");
  const xml = orNull(() => fs.readFileSync(`${base}.xml`, "utf8"));
  if (xml !== null) {
    const tests = readJUnit(xml);
    const cases = [...xml.matchAll(/<testcase\b(?:[^>"']|"[^"]*"|'[^']*')*>/g)].map(([tag]) => Number(/\btime="([\d.]+)"/.exec(tag)?.[1] ?? NaN));
    return tests?.map((test, i) => ({ ...test, sec: cases.length === tests.length && Number.isFinite(cases[i]) ? cases[i] : null })) ?? null;
  }
  const lines = orNull(() => fs.readFileSync(path.join(`${base}-node-report`, "tests.jsonl"), "utf8"));
  return lines === null ? null : readTestLines(lines)?.tests.map((test) => ({ ...test, sec: null })) ?? null;
}

const titleOf = (name) => {
  const node = /^\S.*?:\d+:\d+ (.*)$/s.exec(name);
  if (node) return node[1].replaceAll(/ \([^()]*:\d+:\d+\)(?= > )/g, "");
  const asJson = orNull(() => JSON.parse(name.slice(name.lastIndexOf("> {") + 1)).name);
  return asJson ?? name.slice(name.lastIndexOf(" | ") + (name.includes(" | ") ? 3 : 1));
};
const fileIn = (name, files) => files.filter((file) => name.includes(file) || name.includes(file.replace(/\.[^./]+$/, "").replaceAll("/", ".")))
  .sort((a, b) => b.length - a.length)[0] ?? null;

function reposOf(run) {
  if (!(run.layout >= 3)) return [{ alias: null, dir: run.repo, base: run.base_sha, head: run.final_head ?? run.integration_head ?? run.base_sha }];
  return Object.entries(run.repos).map(([alias, r]) => ({ alias, dir: r.path, base: r.base_sha, head: run.final_heads?.[alias] ?? run.integration_heads?.[alias] ?? r.base_sha }));
}
const pathsFor = (list, alias, run) => (list ?? []).flatMap((glob) => {
  const [, owner, own] = /^([\w.-]+):(.+)$/.exec(glob) ?? [];
  return alias !== null && Object.hasOwn(run.repos, owner ?? "") ? (owner === alias ? [own] : []) : [glob];
});

function changesOf(repo, from, to) {
  const rows = (args) => git(repo.dir, ["diff", "--no-renames", "--no-ext-diff", "-z", ...args, from, to]).split("\0").filter(Boolean);
  const status = rows(["--name-status"]);
  const statusOf = new Map(status.flatMap((s, i) => (i % 2 ? [] : [[status[i + 1], s]])));
  return rows(["--numstat"]).map((row) => {
    const [added, deleted, file] = row.split("\t");
    return { file, status: statusOf.get(file) ?? "M", added: Number(added) || 0, deleted: Number(deleted) || 0 };
  });
}
function linesOf(changes, isTest) {
  const total = (match) => sum(changes.filter(({ file }) => match(file)).map(({ added, deleted }) => added + deleted));
  return { code: total((file) => !isTest(file) && !NOT_WRITTEN_HERE.test(file)), tests: total(isTest) };
}

const MIN_SLEEP_MS = 50;
const NUMBER = String.raw`(?<value>\d[\d_]*(?:\.\d*)?|\.\d+)`;
const MS_PER = {
  setTimeout: 1, "time.sleep": 1000, "asyncio.sleep": 1000, sleep: 1000, usleep: 0.001,
  from_millis: 1, from_secs: 1000, from_micros: 0.001, Millisecond: 1, Second: 1000, Microsecond: 0.001,
};
const SECONDS_SLEEP = new RegExp(String.raw`(?<![\w$.>:-])(?<call>u?sleep)(?:\s*\(\s*|[ \t]+)${NUMBER}(?!\s*[*/]|[\d_.])`, "dg");

const SCRIPT = {
  tokens: /(?<comment>\/\/.*|\/\*[^]*?(?:\*\/|$))|"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'|`[^`\\]*(?:\\[^][^`\\]*)*`|(?=\/)(?<=(?:^|[(,=:[!&|?{};\n]|\breturn)\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//g,
  sleep: /(?<![\w$.])(?:(?:globalThis|window|global|self)\.)?(?<call>setTimeout)\s*\(/dg,
  delayArgument: 1,
  http: /(?<![\w$.])(?:(?:globalThis|window|global|self)\.)?(?<call>fetch|axios\.\w+|https?\.get)\s*(?:<[^()]*>)?\s*\(/g,
};
const PYTHON = {
  tokens: /(?<comment>#.*)|"""(?:\\[^]|[^\\])*?"""|'''(?:\\[^]|[^\\])*?'''|"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'/g,
  sleep: new RegExp(String.raw`(?<![\w.])(?<call>(?:time|asyncio)\.sleep)\s*\(\s*${NUMBER}\s*[,)]`, "dg"),
  http: /(?<![\w.])(?<call>requests\.(?:get|post|put|patch|delete|head|options|request)|httpx\.\w+|urllib\.request\.\w+)\s*\(/g,
};
const PHP = { tokens: /(?<comment>\/\/.*|#(?!\[).*|\/\*[^]*?(?:\*\/|$))|"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'/g, sleep: SECONDS_SLEEP };
const RUBY = { tokens: /(?<comment>#.*)|"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'/g, sleep: SECONDS_SLEEP };
const SHELL = { tokens: /(?<comment>(?<![^\s;])#.*)|"(?:\\[^]|[^"\\\n])*"|'[^'\n]*'/g, sleep: SECONDS_SLEEP };
const RUST = {
  tokens: /(?<comment>\/\/.*|\/\*[^]*?(?:\*\/|$))|\br(?<hashes>#*)"[^]*?"\k<hashes>|"(?:\\[^]|[^"\\])*"|'(?:\\[^'\n]+|[^'\\\n])'/g,
  sleep: new RegExp(String.raw`\b(?<call>thread::sleep)\s*\(\s*(?:\w+::)*Duration::(?<unit>from_(?:millis|secs|micros))\(\s*${NUMBER}\s*\)`, "dg"),
};
const GO = {
  tokens: /(?<comment>\/\/.*|\/\*[^]*?(?:\*\/|$))|"(?:\\[^]|[^"\\\n])*"|`[^`]*`|'(?:\\[^'\n]+|[^'\\\n])'/g,
  sleep: new RegExp(String.raw`(?<![\w.])(?<call>time\.Sleep)\s*\(\s*(?:${NUMBER}\s*\*\s*)?time\.(?<unit>Millisecond|Second|Microsecond)\s*\)`, "dg"),
  http: /(?<![\w.])(?<call>http\.Get)\s*\(/g,
};
const SYNTAX_OF = {
  ".js": SCRIPT, ".mjs": SCRIPT, ".cjs": SCRIPT, ".jsx": SCRIPT, ".ts": SCRIPT, ".mts": SCRIPT, ".cts": SCRIPT, ".tsx": SCRIPT,
  ".py": PYTHON, ".php": PHP, ".rb": RUBY, ".sh": SHELL, ".bash": SHELL, ".zsh": SHELL, ".bats": SHELL, ".rs": RUST, ".go": GO,
};

const HAS_URL_SECOND = /^(?:requests\.request|httpx\.(?:request|stream))$/;
const URL_LITERAL = /["'`]https?:\/\/([^\s"'`/?#\\]*)/;
const HOST_NAME = /^(?:[\w-]+(?:\.[\w-]+)*|\[[\da-f:.]+\])$/i;
const HOST_WITHOUT_NETWORK = /^(?:localhost|127\.0\.0\.1|\[::1\]|(?:.+\.)?(?:invalid|example))$/i;
const GLOBAL_OBJECT = "(?:globalThis|window|global|self)";
const NAME_LITERAL = /^(["'])[\w@.:/-]+\1$/;

const blank = (text) => text.replace(/[^\r\n]/g, " ");
const lineAt = (text, offset) => text.slice(0, offset).split("\n").length;

function argumentRangesAfterParen(code, from) {
  const found = [];
  let [depth, start, at] = [0, from, from];
  for (; at < code.length && depth >= 0; at++) {
    if ("([{".includes(code[at])) depth++;
    else if (")]}".includes(code[at])) depth--;
    if (depth < 0 || (depth === 0 && code[at] === ",")) { found.push([start, at]); start = at + 1; }
  }
  return found;
}

function sleepsIn(code, { sleep, delayArgument }) {
  return [...code.matchAll(sleep)].flatMap((found) => {
    const { call, unit = call } = found.groups;
    let { value = "1" } = found.groups;
    let valueAt = found.indices.groups.value?.[0] ?? found.index;
    if (delayArgument !== undefined) {
      const [start, end] = argumentRangesAfterParen(code, found.index + found[0].length)[delayArgument] ?? [0, 0];
      const literal = new RegExp(`^\\s*${NUMBER}\\s*$`, "d").exec(code.slice(start, end));
      if (!literal) return [];
      value = literal.groups.value;
      valueAt = start + literal.indices.groups.value[0];
    }
    const ms = Number(value.replaceAll("_", "")) * MS_PER[unit];
    return ms >= MIN_SLEEP_MS ? [{ kind: "sleep", at: found.index, valueAt, detail: `${call} ${Number(ms.toFixed(3))} ms` }] : [];
  });
}

const TYPE_CAST = String.raw`(?:\s+as\s+[\w.]+)?`;
const GIVES_REPLY = String.raw`\.(?:mock\.)?mock(?:Response|Resolved|Rejected|Return|Implementation)\w*\s*\(`;
const HTTP_MOCK = new RegExp([
  String.raw`(?<![\w$.])nock\s*\([^]*?\.reply\w*\s*\(`,
  String.raw`["']msw/\w+["'][^]*?\bsetup(?:Server|Worker)\s*\(\s*[^\s)][^]*?\.(?:listen|start)\s*\(`,
  String.raw`\.use\s*\(\s*(?:http|rest)\.\w+\s*\(`,
  String.raw`\bhttpretty\.(?:activate\b|(?:enable|register_uri)\s*\()`,
  String.raw`\.use_cassette\s*\(|@pytest\.mark\.vcr\b`,
  String.raw`\bhttpmock\.Activate\s*\(|\bgock\.New\s*\(`,
].join("|"));
const TRANSPORT_MOCK = {
  fetch: new RegExp([
    String.raw`\b(?:const|let|var)\s+fetch\s*=(?!.*\b(?:require|import)\b)|\bfunction\s+fetch\b`,
    String.raw`\bstubGlobal\s*\(\s*["']fetch["']\s*,`,
    String.raw`\bfetchMock\.(?:mock(?:Global|Response\w*)?|enableMocks|any|once|get|post|put|patch|delete|head)\s*\(`,
    String.raw`(?<![\w$.])fetch${TYPE_CAST}\)?${GIVES_REPLY}`,
    String.raw`^(?=[^]*\bsetGlobalDispatcher\s*\()[^]*\bnew\s+MockAgent\s*\([^]*?\.intercept\s*\(`,
  ].join("|")),
  axios: /\bnew\s+\w*MockAdapter\s*\(\s*axios\b/,
  http: /\bhttp\.Default(?:Transport|Client(?:\.Transport)?)\s*=(?!=)/,
  requests: /\bresponses\.activate\b|\bRequestsMock\s*\(|\brequests_mock\.\w+\s*\(/,
  httpx: /\bhttpx_mock\.add_\w+\s*\(|(?:@|\bwith\s+)respx\.mock\b|\brespx(?:_mock)?\.\w+\s*\(|\bMockTransport\s*\(/,
};

function replacementOf(call) {
  const [transport, member] = [call.split(".")[0], call.split(".").at(-1)];
  const owner = call === transport ? GLOBAL_OBJECT : call.slice(0, -member.length - 1).replaceAll(".", "\\.");
  const target = String.raw`\(\s*${owner}${TYPE_CAST}\s*,\s*["']${member}["']\s*`;
  return new RegExp([
    String.raw`(?<![\w$.])${owner}\.${member}(?:\s*=(?!=|.*\b(?:require|import)\b)|${TYPE_CAST}\)?${GIVES_REPLY})`,
    String.raw`\b(?:jest|vi|mock)\.(?:mock|doMock|module)\s*\(\s*["'](?:node:|[\w-]+-)?${transport}["']`,
    String.raw`\bmock\.method\s*${target},`,
    String.raw`\bstub\s*(?:${target}\)|\(\s*${owner}\s*\))`,
    String.raw`\b(?:spyOn|method)\s*${target}\)\s*(?:${GIVES_REPLY}|\.and\.(?!callThrough))`,
    String.raw`(?<![\w$])(?<spy>[\w$]+)\s*=\s*[\w.]+\.(?:spyOn|method)\s*${target}\)[^]*?(?<![\w$.])\k<spy>${GIVES_REPLY}`,
    String.raw`\b(?:patch(?:\.object)?|setattr)\s*\(\s*["']?(?:[\w.]+\.)?${owner}(?:\.${member}\b|\.\w+\.\w|(?:\.\w+\s*,\s*["']\w|\s*,\s*["']${member}["']))`,
  ].join("|"));
}

const isMocked = (setup, call) => [HTTP_MOCK, TRANSPORT_MOCK[call.split(".")[0]], replacementOf(call)].some((registers) => registers?.test(setup));

function liveCallsIn({ source, code, setup }, { http }) {
  return (http ? [...code.matchAll(http)] : []).flatMap((found) => {
    const { call } = found.groups;
    const [start, end] = argumentRangesAfterParen(code, found.index + found[0].length)[HAS_URL_SECOND.test(call) ? 1 : 0] ?? [0, 0];
    const url = URL_LITERAL.exec(source.slice(start, end));
    const host = url?.[1].replace(/^.*@/, "").replace(/:[^\]]*$/, "") ?? "";
    if (!HOST_NAME.test(host) || HOST_WITHOUT_NETWORK.test(host) || isMocked(setup, call)) return [];
    return [{ kind: "network", at: found.index, valueAt: start + url.index, detail: `${call} to ${host}` }];
  });
}

function addedLinesOf(repo, from, to, file) {
  const diff = git(repo.dir, ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--unified=0", "--inter-hunk-context=0", from, to, "--", `:(literal)${file}`]);
  return new Set([...diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)]
    .flatMap(([, start, count = "1"]) => Array.from({ length: Number(count) }, (_, i) => Number(start) + i)));
}

/** The real waits of 50 ms or more and the live HTTP calls on lines that the tests gained from `from` to `to`: [{repo, file, line, kind, detail}]. */
export function slowTestHazardsOf(repo, from, to, isTest) {
  return changesOf(repo, from, to).filter(({ file, status, added }) => status !== "D" && added && isTest(file) && SYNTAX_OF[path.extname(file)]).flatMap(({ file }) => {
    const syntax = SYNTAX_OF[path.extname(file)];
    const text = orNull(() => git(repo.dir, ["show", `${to}:${file}`])) ?? "";
    const textWith = (isKept) => text.replace(syntax.tokens, (...match) => {
      const [token, { comment }] = [match[0], match.at(-1)];
      if (comment !== undefined) return blank(token);
      return isKept(token) ? token : token[0] + blank(token.slice(1, -1)) + token.at(-1);
    });
    const views = { source: textWith(() => true), code: textWith(() => false), setup: textWith((token) => NAME_LITERAL.test(token)) };
    const addedLines = addedLinesOf(repo, from, to, file);
    return [...sleepsIn(views.code, syntax), ...liveCallsIn(views, syntax)].sort((a, b) => a.at - b.at).flatMap(({ kind, at, valueAt, detail }) => {
      const line = [lineAt(text, at), lineAt(text, valueAt)].find((n) => addedLines.has(n));
      return line === undefined ? [] : [{ repo: repo.alias ?? null, file, line, kind, detail }];
    });
  });
}

const lastRecorded = (lane) => (lane.history ?? []).findLast((row) => row.result_path && row.head_sha === lane.last_head_sha) ?? (lane.history ?? []).findLast((row) => row.result_path);

// Which tests failed on each wrong answer and each small wrong change, from the whole report of the run and not from the shortened list.
function catchesOf(result, lane, keyOf) {
  const entry = (kind, label, row, before, after) => {
    const [good, bad] = [testsBeside(before), testsBeside(after)];
    const passed = good && new Set(good.filter((test) => test.result === "passed").map((test) => test.name));
    const names = passed && bad ? bad.filter((test) => test.result === "failed" && passed.has(test.name)).map((test) => test.name) : [];
    const isWhole = names.length > 0 || row.failed_tests.length < MAX_FAILED_TESTS;
    return { kind, label: `${lane.id} ${label}`, by: [...new Set((names.length ? names : row.failed_tests).map(keyOf))], whole: isWhole };
  };
  const logOfCheck = (cmd) => result.mutation?.checks?.find((check) => check.cmd === cmd)?.log;
  return [
    ...(result.twins ?? []).filter((row) => row.outcome === "rejected").map((row) => entry("wrong answer", row.pin, row, row.control_log, row.log)),
    ...(result.mutation?.rows ?? []).filter((row) => row.outcome === "caught").map((row) => {
      const last = row.runs?.at(-1);
      return entry("small wrong change", `${row.file}:${row.line} ${row.id}`, row, logOfCheck(last?.cmd), last?.log);
    }),
  ];
}

const checksOfMerge = (result) => ["verification", "merge_checks", "local_checks", "activated_verification"].flatMap((kind) => (Array.isArray(result?.[kind]) ? result[kind] : []));

/** Processes that still name this build's folders: [{pid, ppid, age, command}]. Of the command line only the program and the first such path are kept: the rest can hold a secret. */
export function processesOf(run) {
  const root = run.layout >= 3 ? run.state_root : path.join(run.repo, ".spec-ralph");
  const listed = orNull(() => execFileSync("ps", ["-axo", "pid=,ppid=,etime=,command="], { encoding: "utf8", maxBuffer: 1 << 26 })) ?? "";
  return listed.split("\n").flatMap((line) => {
    const [, pid, ppid, age, command] = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? [];
    const at = command?.indexOf(`${root}/`) ?? -1;
    return at >= 0 && Number(pid) !== process.pid ? [{ pid: Number(pid), ppid: Number(ppid), age, command: `${path.basename(command.split(" ")[0])} ... ${/^[^\s"']*/.exec(command.slice(at))[0]}` }] : [];
  });
}

/**
 * Everything the health audit works from. `wave`: the cycle to look at (default: the last one that merged); `all`: the whole build.
 * @param {object} run the build's tracker.json
 */
export function collect(run, { wave: asked, all = false, processes = processesOf(run) } = {}) {
  const merged = run.waves.filter((wave) => wave.merge);
  const last = asked === undefined ? merged.at(-1) : merged.find((wave) => wave.n === asked);
  if (!last) throw new Error(asked === undefined ? "no wave of this build has merged yet" : `wave ${asked} has not merged`);
  const baseOf = (wave, repo) => wave?.bases?.[repo.alias] ?? wave?.base_sha ?? null;
  const waves = all ? merged.filter(({ n }) => n <= last.n) : [last];
  const next = run.waves.find(({ n }) => n === last.n + 1);
  const repos = reposOf(run).map((repo) => ({ ...repo, from: all ? repo.base : baseOf(last, repo), to: (next && baseOf(next, repo)) ?? repo.head,
    isTest: testPathMatcher(pathsFor(run.test_paths, repo.alias, run)) }));
  const repoOf = (lane) => repos.find(({ alias }) => alias === (lane.repo ?? null)) ?? repos[0];
  const taskOf = (lane) => run.tasks.find(({ id }) => id === lane.task_id);
  const inScope = (lane) => waves.some(({ n }) => n === lane.wave);
  const landed = run.lanes.filter((lane) => lane.merged === true && lane.wave <= last.n);

  const reviewers = run.tasks.flatMap((task) => (task.repros ?? []).filter(({ file }) => file).map((r) => ({
    task: task.id, repo: task.repo ?? null, id: r.id, file: r.file, status: r.status, behaviour: r.behaviour, cites: r.cites ?? null, merge_passed: r.merge?.passed === true })));
  const checks = [...run.acs.filter(({ check }) => check?.cmd).map(({ ac, check }) => ({ id: ac, cmd: check.cmd })), ...run.merge_checks.map(({ ac, cmd }) => ({ id: ac, cmd }))];
  const idsIn = (title) => [...new Set(title.match(/(?<![\w.-])(?:P-\d+\.\d+|AC-\d+)(?![\w-]|\.\d)/g) ?? [])];

  const changes = new Map(repos.map((repo) => [repo, changesOf(repo, repo.from, repo.to)]));
  const results = new Map(landed.map((lane) => [lane, readJson(lastRecorded(lane)?.result_path)]));
  const testFiles = new Map(repos.map((repo) => [repo, git(repo.dir, ["ls-tree", "-r", "-z", "--name-only", repo.to]).split("\0").filter((file) => file && repo.isTest(file))]));

  // the tests by name, with the newest time recorded for each
  const known = new Map();
  const keyFor = (repo) => (name) => `${repo.alias ?? ""}\u0000${fileIn(name, testFiles.get(repo)) ?? "?"}\u0000${titleOf(name)}`;
  const catches = [];
  for (const [lane, result] of results) {
    if (!result) continue;
    const repo = repoOf(lane);
    const keyOf = keyFor(repo);
    const logs = [...(result.twins ?? []).map((row) => row.control_log), ...(result.mutation?.checks ?? []).map((check) => check.log)];
    const reported = logs.flatMap((log) => testsBeside(log) ?? []).map(({ name, sec }) => ({ key: keyOf(name), repo, file: fileIn(name, testFiles.get(repo)), title: titleOf(name), sec }));
    // a later lane's report of a file replaces an earlier one's: a test that is gone or renamed is not listed any more
    for (const [key, test] of known) if (reported.some(({ file }) => test.repo === repo && test.file === file)) known.delete(key);
    for (const { key, ...test } of reported) known.set(key, test);
    catches.push(...catchesOf(result, lane, keyOf));
  }

  const tests = [];
  for (const repo of repos) {
    for (const change of changes.get(repo).filter(({ file, status }) => repo.isTest(file) && status !== "D")) {
      const before = change.status === "A" ? "" : orNull(() => git(repo.dir, ["show", `${repo.from}:${change.file}`])) ?? "";
      const text = orNull(() => git(repo.dir, ["show", `${repo.to}:${change.file}`])) ?? "";
      const named = [...known.entries()].filter(([, test]) => test.repo === repo && test.file === change.file)
        .filter(([, { title }]) => change.status === "A" || !before.includes(title.split(" > ").at(-1)));
      const ofFile = reviewers.filter((r) => r.file === change.file && r.repo === repo.alias);
      const reviewer = ofFile.find(isLive) ?? ofFile[0] ?? null;
      const usedBy = checks.filter(({ cmd }) => cmd.includes(change.file)).map(({ id }) => id);
      const row = { repo: repo.alias, file: change.file, new_file: change.status === "A", reviewer, used_by: usedBy, temporary_name: LOOKS_TEMPORARY.test(change.file) };
      if (!named.length) {
        if (change.status === "A" || change.added) tests.push({ ...row, key: null, title: null, lines: change.added, sec: null, plan_ids: idsIn(text), catches: [], only_catch: [] });
        continue;
      }
      for (const [key, { title, sec }] of named) {
        const own = catches.filter(({ by }) => by.includes(key));
        tests.push({ ...row, key, title, sec, plan_ids: idsIn(title), catches: own.map(({ label }) => label),
          only_catch: own.filter(({ by, whole }) => by.length === 1 && whole).map(({ kind, label }) => `${kind} ${label}`) });
      }
    }
  }
  // A reviewer's test shows that one fix works. It stays only for a pin that no other test covers.
  const isReviewers = (repo, file) => reviewers.some((r) => r.repo === repo && r.file === file);
  const isOrdinary = (key) => { const [alias, file] = key.split("\u0000"); return file !== "?" && !isReviewers(alias || null, file); };
  const isCovered = (pin) => [...known].some(([key, { title }]) => isOrdinary(key) && idsIn(title).includes(pin))
    || catches.some(({ kind, label, by }) => kind === "wrong answer" && label.endsWith(` ${pin}`) && by.some((key) => isOrdinary(key) && known.has(key)));
  const reasonToStay = ({ repo, file, reviewer, used_by: usedBy }) => {
    if (isLive(reviewer) && !reviewer.merge_passed) return "its fix has not landed";
    if (usedBy.length) return `the check of ${usedBy.join(", ")} runs it`;
    const open = idsIn(reviewer.cites ?? "").filter((id) => id.startsWith("P-") && !isCovered(id));
    if (open.length) return `no other test covers ${open.join(", ")}`;
    const alone = catches.find(({ by }) => by.length && !by.some(isOrdinary) && by.some((key) => key.startsWith(`${repo ?? ""}\u0000${file}\u0000`)));
    return alone ? `no other test catches ${alone.kind} ${alone.label}` : null;
  };
  for (const test of tests) if (test.reviewer) test.reviewer = { ...test.reviewer, stays: reasonToStay(test) };
  tests.forEach((test, i) => { test.id = `TST-${i + 1}`; });
  const idOf = new Map(tests.filter(({ key }) => key).map(({ key, id }) => [key, id]));
  const groups = catches.map(({ by, ...rest }) => ({ ...rest, by: by.map((key) => idOf.get(key) ?? "an earlier test") })).filter(({ by }) => by.some((id) => id.startsWith("TST-")));

  const lanes = run.lanes.filter(inScope).map((lane) => {
    const task = taskOf(lane);
    const repo = repoOf(lane);
    const result = results.get(lane) ?? readJson(lastRecorded(lane)?.result_path);
    const changed = result?.head_sha && result.diff_base ? orNull(() => changesOf(repo, result.diff_base, result.head_sha)) ?? [] : [];
    const declared = [...(task?.files_line ?? []), ...(task?.files ?? [])].map(globToRe);
    const named = String(task?.names_text ?? task?.step_text ?? "");
    const outside = changed.map(({ file }) => file).filter((file) => !declared.some((re) => re.test(file)) && !named.includes(file) && !named.includes(path.basename(file)) && !reviewers.some((r) => r.file === file));
    const iterations = (lane.history ?? []).filter((row) => Number.isInteger(row.iter) && row.result_path).map((row) => {
      const r = readJson(row.result_path);
      const minutes = r?.executor_finished_at && r.finished_at ? (Date.parse(r.finished_at) - Date.parse(r.executor_finished_at)) / 60000 : null;
      const said = orNull(() => fs.readFileSync(path.join(path.dirname(row.result_path), "executor.out"), "utf8")) ?? "";
      const asked = orNull(() => fs.readFileSync(path.join(path.dirname(row.result_path), "prompt.md"), "utf8"))?.includes("## Test discipline") ?? false;
      return { iter: row.iter, message: path.join(path.dirname(row.result_path), "executor.out"), harness_minutes: minutes,
        checks: (r?.checks ?? []).map((c) => ({ id: c.ac, sec: secondsOfLog(c.log), timed_out: c.timed_out === true })),
        executor_timed_out: row.executor_timed_out === true, survivors: (r?.mutation?.rows ?? []).filter(({ outcome }) => outcome === "survived").length,
        changes_timed_out: (r?.mutation?.rows ?? []).filter(({ outcome }) => outcome === "timed out").length, report_missing: asked && !/^\W*Tests added:/m.test(said) };
    });
    return { id: lane.id, wave: lane.wave, task: lane.task_id, title: task?.title ?? "", status: lane.status, lines: linesOf(changed, repo.isTest), outside, iterations,
      verdicts: (lane.history ?? []).filter(({ attest }) => attest).map(({ attest }) => attest), findings: task?.finding_ids ?? [],
      reviewer_tests: reviewers.filter((r) => r.task === lane.task_id).length };
  });

  const checkTimes = merged.filter(({ n }) => n <= last.n).map(({ n, merge }) => {
    const rows = checksOfMerge(readJson(merge.result_path)).map(({ ac, cmd, log }) => ({ id: ac ?? oneLine(cmd).slice(0, 60), sec: secondsOfLog(log) })).filter(({ sec }) => sec !== null);
    return { wave: n, checks: rows.length, total_sec: sum(rows.map(({ sec }) => sec)), slowest: rows.toSorted((a, b) => b.sec - a.sec)[0] ?? null };
  });
  const root = run.layout >= 3 ? run.state_root : path.join(run.repo, ".spec-ralph");
  const withAgain = (tree) => (tree ? [tree, `${tree}-again`] : []);
  // a lane's own folders: its first, current, old and offered worktrees, and beside the ones in use the throwaway trees
  const foldersOf = ({ id, status, worktree, next_worktree: next, attempts = [] }) => {
    const inUse = [id, ...[worktree, ...withAgain(next)].filter(Boolean).map((dir) => path.basename(dir))];
    const offered = attempts.flatMap((attempt) => withAgain(attempt.next_worktree)).map((dir) => path.basename(dir));
    return [...inUse, ...offered, ...(status === "running" ? inUse.flatMap((name) => [`${name}-twin`, `${name}-mutation`]) : [])];
  };
  const expected = new Set(["_merge", ...run.lanes.flatMap(foldersOf)]);
  const leftovers = (orNull(() => fs.readdirSync(path.join(root, "worktrees"))) ?? []).filter((name) => !expected.has(name) && !name.startsWith("."));

  const lines = repos.map((repo) => linesOf(changes.get(repo), repo.isTest));
  return {
    run_id: run.run_id, plan: run.plan_path, scope: all ? `waves 1 to ${last.n}` : `wave ${last.n}`,
    repos: repos.map(({ alias, dir, from, to }) => ({ alias, dir, from, to })),
    lines: { code: sum(lines.map(({ code }) => code)), tests: sum(lines.map(({ tests: n }) => n)) },
    lanes, tests, groups, check_times: checkTimes, leftovers, processes,
    temporary_names: repos.flatMap((repo) => changes.get(repo).filter(({ file, status }) => status === "A" && LOOKS_TEMPORARY.test(file) && !NOT_WRITTEN_HERE.test(file)).map(({ file }) => file)),
    check_files: checks,
    test_hazards: repos.flatMap((repo) => slowTestHazardsOf(repo, repo.from, repo.to, repo.isTest)),
  };
}

// ---------- what may happen to a test ----------

const isLive = ({ status }) => ["proposed", "verified"].includes(status);

/**
 * "keep": the test stays as it is. "merge": it may be merged into another test, never removed. "remove": a reviewer's test that
 * nothing needs any more. Null: the auditor decides.
 */
export function holdOf({ plan_ids, only_catch, title, reviewer }) {
  if (reviewer) return reviewer.stays === null ? { only: "remove", why: "its fix has landed, and other tests cover the pins it names" } : { only: "keep", why: reviewer.stays };
  if (title !== null && plan_ids.length) return { only: "keep", why: `named after ${plan_ids.join(", ")}` };
  if (only_catch.length) return { only: "merge", why: `the only test that catches ${only_catch.join("; ")}` };
  return null;
}
const isLiveReviewerTest = ({ reviewer }) => reviewer !== null && isLive(reviewer);
const LABEL_OF_HOLD = { keep: "STAYS", merge: "MERGE OR KEEP", remove: "GOES" };
/** The rows of the auditor and, in place of theirs, one for each reviewer's test that goes by the rule. Without an answer every other test stays. */
export function rowsWithRule(e, said = e.tests.map(({ id }) => ({ id, verdict: "keep", into: null, reason: "" }))) {
  const ruled = e.tests.flatMap((test) => { const hold = holdOf(test); return hold?.only === "remove" ? [{ id: test.id, verdict: "remove", into: null, reason: hold.why }] : []; });
  return [...said.filter(({ id }) => !ruled.some((row) => row.id === id)), ...ruled];
}
const noteOf = (test) => {
  const hold = holdOf(test);
  return [
    ...(hold ? [`${LABEL_OF_HOLD[hold.only]}: ${hold.why}`] : []),
    ...(test.reviewer ? [`reviewer's test ${test.reviewer.task}/${test.reviewer.id} (${test.reviewer.status}): ${test.reviewer.behaviour}`] : []),
    ...(test.title === null ? [`whole file, ${test.lines} lines added, no report names its tests${test.plan_ids.length ? `; it mentions ${test.plan_ids.join(", ")}` : ""}`] : []),
    ...(test.temporary_name ? ["named like a temporary file"] : []),
  ].join(". ");
};

export function renderEvidence(e) {
  const table = (head, rows) => (rows.length ? [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`)] : ["none"]);
  const landed = e.tests.filter((test) => holdOf(test)?.only === "remove").map(({ id }) => id);
  const flags = [
    ...(e.lines.tests > e.lines.code ? [`Tests outgrow the code: ${e.lines.tests} test lines against ${e.lines.code} code lines changed.`] : []),
    ...e.lanes.filter(({ lines }) => lines.tests > lines.code).map(({ id, task, lines }) => `${id} (${task}): ${lines.tests} test lines against ${lines.code} code lines.`),
    ...e.lanes.flatMap(({ id, iterations }) => iterations.flatMap(({ iter, checks, executor_timed_out, report_missing }) => [
      ...checks.filter(({ sec, timed_out }) => timed_out || sec > BUDGET_SEC).map(({ id: check, sec, timed_out }) => `${id} iteration ${iter}: ${check} ${timed_out ? "ran into its time limit" : `took ${seconds(sec)}, over the budget of ${BUDGET_SEC} s`}.`),
      ...(executor_timed_out ? [`${id} iteration ${iter}: the agent ran into its time limit.`] : []),
      ...(report_missing ? [`${id} iteration ${iter}: the final message has no "Tests added:" line.`] : []),
    ])),
    ...e.processes.filter(({ ppid }) => ppid === 1).map(({ pid, age }) => `Process ${pid} lost its parent and has run for ${age}.`),
    ...e.leftovers.map((name) => `The folder worktrees/${name} belongs to no lane at work.`),
    ...(landed.length ? [`Reviewers' tests to delete, their fixes have landed: ${landed.join(", ")}.`] : []),
    ...e.temporary_names.map((file) => `${file} was committed and is named like a temporary file.`),
    ...e.test_hazards.map(({ repo, file, line, detail }) => `${repo ? `${repo}: ` : ""}${file}:${line} adds a real wall-clock sleep or live network call in a test (${detail}); inject a fake clock or transport at the edge`),
    ...e.lanes.filter(({ outside }) => outside.length).map(({ id, task, outside }) => `${id} (${task}) changed files its step does not name: ${outside.slice(0, 12).join(", ")}${outside.length > 12 ? ` and ${outside.length - 12} more` : ""}.`),
  ];
  return [
    `# Cycle health evidence: ${e.scope} of ${e.run_id}`, "",
    `Plan: ${e.plan}`,
    ...e.repos.map(({ alias, dir, from, to }) => `Change${alias ? ` in ${alias}` : ""}: \`git --no-optional-locks -C ${dir} diff ${from} ${to}\``), "",
    "## Measured flags", "Counted by a script. Each is a question, not a verdict.", ...(flags.length ? flags.map((flag) => `- ${flag}`) : ["none"]), "",
    "## Size", `${e.tests.filter(({ title }) => title !== null).length} tests by name and ${e.tests.filter(({ title }) => title === null).length} whole test files added or extended. ${e.lines.tests} test lines and ${e.lines.code} code lines changed (vendored files, lock files, data and text left out).`, "",
    "## Lanes", ...table(["lane", "wave", "task", "code lines", "test lines", "tries", "verdicts", "reviewer's tests", "unnoticed changes per try", "harness minutes per try", "gate findings"], e.lanes.map((l) => [l.id, l.wave, `${l.task} ${l.title}`, l.lines.code, l.lines.tests, l.iterations.length, l.verdicts.join(", "), l.reviewer_tests,
      l.iterations.map(({ survivors }) => survivors).join(", "), l.iterations.map(({ harness_minutes: m }) => (m === null ? "-" : m.toFixed(1))).join(", "), l.findings.join(", ")])), "",
    "What each lane said at the end of a try (read these for a lane's own test sweeps, skipped steps and work it names as extra):", ...e.lanes.map(({ id, iterations }) => `- ${id}: ${iterations.map(({ message }, i) => (i ? path.relative(path.dirname(path.dirname(iterations[0].message)), message) : message)).join(", ") || "no try was recorded"}`), "",
    "## Check time at each merge", `The budget is ${BUDGET_SEC} s for one check. Times are read from the log files and are approximate.`,
    ...table(["wave", "checks", "all together", "slowest"], e.check_times.map(({ wave, checks, total_sec, slowest }) => [wave, checks, seconds(total_sec), slowest ? `${slowest.id} ${seconds(slowest.sec)}` : "-"])), "",
    "## Processes that name this build's folders now", ...table(["pid", "parent", "age", "command"], e.processes.map(({ pid, ppid, age, command }) => [pid, ppid, age, command])), "",
    "## Tests", ...table(["id", "file", "test", "time", "catches", "note"], e.tests.map((t) => [t.id, `${t.repo ? `${t.repo}: ` : ""}${t.file}`, t.title ?? "(whole file)", seconds(t.sec), t.catches.length, noteOf(t)])), "",
    "## Recorded catches", "Each line is one wrong answer or small wrong change, and the tests that failed on it. At least one of them has to stay. The harness tries only a sample of changes, so a test without a line here is not shown to be useless.",
    ...e.groups.map(({ kind, label, by, whole }) => `- ${kind} ${label}: ${by.join(", ")}${whole ? "" : " (the list was cut, others may catch it too)"}`), "",
  ].join("\n");
}

/** The auditor's rows: `| TST-n | keep / merge into TST-m / remove | reason | evidence |`. The first cell may be a range, `TST-3 to TST-9`. */
export function readAnswer(text) {
  return String(text).split("\n").flatMap((line) => {
    const [, first, last, verdict, rest] = /^\s*\|\s*`?TST-(\d+)(?:`? to `?TST-(\d+))?`?\s*\|\s*\**\s*(keep|remove(?: \(temporary\))?|merge into `?TST-\d+`?)\s*\**\s*\|(.*)$/i.exec(line) ?? [];
    if (!first) return [];
    const said = verdict.toLowerCase();
    return Array.from({ length: Math.min(Math.max(Number(last ?? first) - Number(first) + 1, 1), 5000) }, (_, i) => ({ id: `TST-${Number(first) + i}`, verdict: said.split(" ")[0], temporary: said.includes("temporary"), into: /tst-\d+/i.exec(verdict)?.[0].toUpperCase() ?? null, reason: rest.replace(/\|\s*$/, "").trim() }));
  });
}

/** What is wrong with the rows, given what the build recorded ([] = every rule holds). */
export function answerProblems(e, rows) {
  const problems = [];
  const testOf = new Map(e.tests.map((test) => [test.id, test]));
  const rowOf = new Map();
  for (const row of rows) {
    if (!testOf.has(row.id)) problems.push(`${row.id} is no test of this cycle`);
    else if (rowOf.has(row.id)) problems.push(`${row.id} has two rows`);
    rowOf.set(row.id, row);
  }
  const goes = (id) => rowOf.get(id)?.verdict === "remove";
  const stays = (id) => testOf.has(id) && (rowOf.get(id)?.verdict ?? "keep") === "keep";
  for (const test of e.tests) {
    const row = rowOf.get(test.id);
    const hold = holdOf(test);
    if (!row) { if (!hold || hold.only === "merge") problems.push(`${test.id} has no row`); continue; }
    if (hold?.only === "keep" && row.verdict !== "keep") problems.push(`${test.id} has to stay: ${hold.why}`);
    if (hold?.only === "merge" && row.verdict === "remove") problems.push(`${test.id} may only be merged or kept: ${hold.why}`);
    if (row.verdict === "merge" && (row.into === test.id || !stays(row.into))) problems.push(`${test.id} is merged into ${row.into}, which does not stay`);
    if (row.verdict === "merge" && testOf.has(row.into) && isLiveReviewerTest(testOf.get(row.into))) problems.push(`${test.id} is merged into ${row.into}, a reviewer's test, whose text may not change`);
  }
  for (const { kind, label, by } of e.groups) if (by.length > 1 && by.every(goes)) problems.push(`${kind} ${label} would be caught by no test: ${by.join(", ")} all go`);
  const leaves = ({ id, file }) => goes(id) || (rowOf.get(id)?.verdict === "merge" && testOf.get(rowOf.get(id).into)?.file !== file);
  for (const file of new Set(e.tests.filter(({ new_file }) => new_file).map((test) => test.file))) {
    const runBy = e.check_files.filter(({ cmd }) => cmd.includes(file)).map(({ id }) => id);
    if (runBy.length && e.tests.filter((test) => test.file === file).every(leaves)) problems.push(`${file} would be empty, and the check of ${runBy.join(", ")} runs it`);
  }
  return problems;
}

const NAMES_A_PROMISE = /\b(?:P-\d+\.\d+|AC-\d+|F-\d+|R-\d+)\b|\bstep \d+/i;
/** The tests that the auditor keeps without naming what in the plan or in a finding asks for them. */
export const keptWithoutAPromise = (e, rows) => rows.filter(({ id, verdict, reason }) => verdict === "keep" && !NAMES_A_PROMISE.test(reason) && e.tests.some((test) => test.id === id && !holdOf(test)))
  .map(({ id }) => id);

/** The rows as the operator decided them: only the tests of `only` (default: all proposed ones) and `also` go, every other one stays. */
export function approvedRows(rows, { only = null, also = [] } = {}) {
  const unknown = (only ?? []).filter((id) => !rows.some((row) => row.id === id && row.verdict !== "keep"));
  if (unknown.length) throw new Error(`not proposed for removal or merging: ${unknown.join(", ")}`);
  return rows.map((row) => (also.includes(row.id) ? { ...row, verdict: "remove", into: null } : only && !only.includes(row.id) ? { ...row, verdict: "keep", into: null } : row));
}

/**
 * The calls that carry out the approved rows: `retire` first (disposition_repro), then `candidates` for one route_wave. `receipt_commands`:
 * the build's checks that run a changed file. The task has no check of its own, so its lane needs a receipt named after the task.
 */
export function pruneCalls(e, rows, { decisionRef, reason }) {
  const testOf = new Map(e.tests.map((test) => [test.id, test]));
  const approved = rows.filter(({ verdict }) => verdict !== "keep");
  const retire = [...new Map(approved.map(({ id }) => testOf.get(id)).filter(isLiveReviewerTest).map(({ reviewer }) => [`${reviewer.task}/${reviewer.id}`, reviewer])).values()]
    .map(({ task, id }) => ({ task_id: task, repro_id: id, reason, decision_ref: decisionRef }));
  const titleIn = (id, file) => { const test = testOf.get(id); return `${test.title === null ? "the whole file" : `"${oneLine(test.title)}"`}${test.file === file ? "" : ` in \`${test.file}\``}`; };
  const INTRO = "The operator approved this list. Remove or merge exactly these tests and change no production code. Add no test, also where this prompt asks for one: the checks of the build cover the result. A merged test keeps every assertion of the test that goes. Delete a test file that is empty afterwards.";
  const candidates = [];
  for (const repo of new Set(approved.map(({ id }) => testOf.get(id).repo))) {
    // one block per file, so that two parts never change the same file where that can be helped: such parts could not run in one wave
    const files = Map.groupBy(approved.filter(({ id }) => testOf.get(id).repo === repo), ({ id }) => testOf.get(id).file);
    const parts = [[]];
    const lengthOf = (lines) => [INTRO, ...lines].join("\n").length;
    for (const [file, rowsOfFile] of files) {
      const lines = rowsOfFile.map(({ id, verdict, into }) => (verdict === "merge" ? `- merge ${titleIn(id, file)} into ${titleIn(into, file)}` : `- remove ${titleIn(id, file)}`));
      const head = `In \`${file}\`:`;
      if (parts.at(-1).length && lengthOf([...parts.at(-1), head, ...lines]) > MAX_RATIONALE) parts.push([]);
      parts.at(-1).push(head);
      for (const line of lines) {
        if (lengthOf([...parts.at(-1), line]) > MAX_RATIONALE) parts.push([head]);
        parts.at(-1).push(line);
      }
    }
    for (const lines of parts) {
      const part = candidates.length ? ` (part ${candidates.length + 1})` : "";
      const count = lines.filter((line) => line.startsWith("- ")).length;
      candidates.push({ new: { title: `Prune ${count} test${count === 1 ? "" : "s"}${part}`, ...(repo ? { repo } : {}),
        ac_refs: [], // the next merge runs every check of the build; naming a criterion would ask the lane for its must-fail twins again
        rationale: [INTRO, ...lines].join("\n"), operator_decision: { decision_ref: `${decisionRef}${part}`, reason } } });
    }
  }
  const changed = new Set(approved.flatMap(({ id, into }) => [id, into]).filter(Boolean).map((id) => testOf.get(id).file));
  return { retire, candidates, receipt_commands: [...new Set(e.check_files.map(({ cmd }) => cmd).filter((cmd) => [...changed].some((file) => cmd.includes(file))))] };
}

// ---------- command line ----------

function main([command, first, second, ...more]) {
  const args = [first, second, ...more];
  const option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? undefined : args[at + 1]; };
  const usage = () => { throw new Error("usage: cycle-health.mjs collect <tracker.json> --out <dir> [--wave <n> | --all] | check <evidence.json> <answer> | prune <evidence.json> [<answer>] --decision-ref <where> --reason <words> [--only TST-1,...] [--also TST-7,...]"); };
  if (command === "collect") {
    const out = option("out");
    if (!first || !out) usage();
    const file = fs.statSync(first).isDirectory() ? path.join(first, "tracker.json") : first;
    const run = JSON.parse(fs.readFileSync(file, "utf8"));
    if (run.kind !== "implement") throw new Error(`${file} is not a build`);
    const e = collect(run, { all: args.includes("--all"), ...(option("wave") ? { wave: Number(option("wave")) } : {}) });
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, "evidence.json"), `${JSON.stringify(e, null, 2)}\n`);
    fs.writeFileSync(path.join(out, "evidence.md"), renderEvidence(e));
    console.log(`${path.join(out, "evidence.md")}: ${e.scope}, ${e.tests.length} rows of tests, ${e.lines.tests} test lines and ${e.lines.code} code lines`);
    return 0;
  }
  const hasAnswer = Boolean(second) && !second.startsWith("--");
  if (!["check", "prune"].includes(command) || !first || (command === "check" && !hasAnswer)) usage();
  const e = JSON.parse(fs.readFileSync(first, "utf8"));
  const said = rowsWithRule(e, hasAnswer ? readAnswer(fs.readFileSync(second, "utf8")) : undefined);
  const rows = command === "prune" ? approvedRows(said, { only: option("only")?.split(","), also: option("also")?.split(",") }) : said;
  const problems = answerProblems(e, rows);
  if (command === "check" || problems.length) {
    console.log(problems.length ? problems.join("\n") : `every rule holds: ${["keep", "merge", "remove"].map((v) => `${rows.filter(({ verdict }) => verdict === v).length} ${v}`).join(", ")}`);
    const unnamed = keptWithoutAPromise(e, rows);
    if (unnamed.length) console.log(`kept, and the row names nothing in the plan or a finding that asks for it (${unnamed.length}): ${unnamed.join(", ")}`);
    return problems.length ? 1 : 0;
  }
  if (!option("decision-ref") || !option("reason")) usage();
  console.log(JSON.stringify(pruneCalls(e, rows, { decisionRef: option("decision-ref"), reason: option("reason") }), null, 2));
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error(`cycle-health: ${e.message}`); process.exitCode = 2; }
}
