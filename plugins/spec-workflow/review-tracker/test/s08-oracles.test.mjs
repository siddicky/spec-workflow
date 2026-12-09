import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { pinProblems } from "./helpers/pin-bodies.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tracker = path.dirname(here);
const pin = JSON.parse(fs.readFileSync(path.join(here, "s08-oracles.json"), "utf8"));
// Preserve the historical byte pins. The recorded fixture repairs supply the replay parser and required lane hooks.
const expectedFiles = { ...pin.files, ...pin.fixture_repairs };
function oracleProblems(root) {
  const problems = [];
  for (const [rel, digest] of Object.entries(expectedFiles)) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) problems.push(rel);
    else if (createHash("sha256").update(fs.readFileSync(file)).digest("hex") !== digest) problems.push(rel);
  }
  for (const rel of pin.directories) for (const entry of fs.readdirSync(path.join(root, rel))) {
    if (entry.endsWith(".json") && !Object.hasOwn(pin.files, `${rel}/${entry}`)) problems.push(`${rel}/${entry}`);
  }
  return problems.sort();
}

test("P-1.1 protected harness bytes match the current-main integration base", () => {
  assert.equal(pin.revision, "88163db955bfd8107558bc0d1a9afefaef36ca22");
  assert.deepEqual(oracleProblems(tracker), []);
});

test("P-1.2 the existing tuning and historical corpus retain their exact members", () => {
  const files = fs.readdirSync(path.join(here, "mutants")).filter((file) => file.endsWith(".json")).sort();
  const raw = files.map((file) => fs.readFileSync(path.join(here, "mutants", file)));
  assert.equal(files.length, 21);
  assert.equal(createHash("sha256").update(Buffer.concat(raw)).digest("hex"), "8f15a6c8022442e4c09f21cffd68f2d0dce4bf3270893d0a6ad0091eb2d5d2bf");
  assert.deepEqual(fs.readdirSync(path.join(here, "corpus/impl-seq")).sort(), ["seed-1199.json", "seed-12684.json"]);
});

test("P-1.3 the oracle guard diagnoses changed, missing and additional files", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "s08-oracle-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const rel of Object.keys(pin.files)) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(tracker, rel), target);
  }
  assert.deepEqual(oracleProblems(dir), []);
  fs.appendFileSync(path.join(dir, "test/impl-invariants.mjs"), "\n");
  fs.rmSync(path.join(dir, "test/mutants/impl-no-pause-off.json"));
  fs.writeFileSync(path.join(dir, "test/mutants/x.json"), "{}");
  fs.writeFileSync(path.join(dir, "test/corpus/impl-seq/x.json"), "{}");
  assert.deepEqual(oracleProblems(dir), ["test/corpus/impl-seq/x.json", "test/impl-invariants.mjs", "test/mutants/impl-no-pause-off.json", "test/mutants/x.json"]);
});

test("P-1.4 pin check blocks absent and empty callbacks", () => {
  for (const source of ['test("P-1.1 x")', 'test("P-1.1 x", { skip: false })', 'test("P-1.1 x", () => {})', '// test("P-1.1 x", () => assert.ok(1));'])
    assert.match(pinProblems(["P-1.1"], [source])[0], /P-1.1/);
  assert.deepEqual(pinProblems(["P-1.1", "P-1.2"], ['test("P-1.1 x", () => { return 1; }); it("P-1.2 x", async function () { await run(); });']), []);
});

test("P-6.3 clean guided and seeded replay read no held-out or saved corpus files", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "s08-read-trace-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const arm of ["guided", "seeded"]) {
    const trace = path.join(dir, `${arm}.jsonl`);
    const run = spawnSync(process.execPath, ["--import", path.join(here, "helpers/s08-fs-trace.mjs"), path.join(here, "guided-seq.mjs"),
      "--server", path.join(tracker, "server"), "--clean-server", path.join(tracker, "server"), "--work", path.join(dir, arm),
      "--seed", "1", "--arm", arm, "--initial", "1", "--budget-calls", "100"],
    { env: { ...process.env, S08_FS_TRACE: trace }, encoding: "utf8", timeout: 20000 });
    assert.equal(run.status, 0, run.stderr);
    const rows = fs.readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse);
    assert.ok(rows.some((row) => row.script?.endsWith("impl-seq.mjs") && row.path));
    assert.ok(rows.some((row) => row.argv?.includes("--record-tapes")));
    for (const row of rows) {
      assert.doesNotMatch(String(row.path ?? ""), /mutants-heldout|impl-seq-guided/);
      assert.ok(!(row.argv ?? []).some((arg) => arg === "--corpus" || arg === "--set" || arg.includes("mutants-heldout")));
    }
  }
});

test("P-11.1 a scrubbed process receives no credentials or provider CLIs", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "s08-scrub-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` };
  const guard = fs.readFileSync(path.join(here, "no-rust-dependency.test.mjs"), "utf8");
  const absent = JSON.parse(/const ABSENT_TOOLS = (\[[^\n]+\]);/.exec(guard)[1]);
  const child = spawnSync(process.execPath, ["-e", `const { spawnSync } = require('node:child_process');
const tools = ${JSON.stringify(["codex", "claude", ...absent])};
process.stdout.write(JSON.stringify({ vars: Object.keys(process.env), found: tools.filter((name) => spawnSync("/bin/sh", ["-c", 'command -v "$1"', "lookup", name]).status === 0) }));`], { env, encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  const actual = JSON.parse(child.stdout);
  assert.deepEqual(actual.found, []);
  assert.ok(actual.vars.every((key) => !/(?:_API_KEY$|^(?:ANTHROPIC_|OPENAI_))/.test(key)));
});

test("P-12.1 TAP identity comparison refuses a swapped failure even if totals agree", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "s08-identity-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = path.join(dir, "base.tap"), head = path.join(dir, "head.tap");
  fs.writeFileSync(base, "TAP version 13\nok 1 - formerly passes\nnot ok 2 - formerly fails\n1..2\n");
  fs.writeFileSync(head, "TAP version 13\nnot ok 1 - formerly passes\nok 2 - formerly fails\n1..2\n");
  const compare = () => spawnSync(process.execPath, [path.join(here, "helpers/tap-identities.mjs"), base, head], { encoding: "utf8" });
  const failed = compare();
  assert.notEqual(failed.status, 0);
  assert.match(failed.stdout + failed.stderr, /formerly passes/);
  fs.writeFileSync(head, "TAP version 13\nok 1 - formerly passes\nnot ok 2 - formerly fails\nok 3 - newly added\n1..3\n");
  const passed = compare();
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(passed.stdout, /newly added/);
});

test("P-6.5 optional tracing sees sync, promise, and subprocess operations", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s08-trace-forms-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "fixture.mjs"), trace = path.join(root, "trace.jsonl");
  fs.writeFileSync(file, `import fs from "node:fs";
import { spawnSync } from "node:child_process";
fs.readFileSync(process.argv[1]);
fs.readdirSync(process.cwd());
await fs.promises.readdir(process.cwd());
fs.opendirSync(process.cwd()).closeSync();
spawnSync(process.execPath, ["--version"]);`);
  const result = spawnSync(process.execPath, ["--import", path.join(here, "helpers/s08-fs-trace.mjs"), file], { cwd: root, env: { ...process.env, S08_FS_TRACE: trace }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const rows = fs.readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse);
  for (const name of ["readFileSync", "readdirSync", "readdir", "opendirSync", "spawnSync"]) assert.ok(rows.some((row) => row.op === name));
  assert.ok(rows.some((row) => row.argv?.includes("--version")));
});

test("P-11.2 new harness launch sites use a fixed executable or the running Node", () => {
  const scan = (source) => [...source.matchAll(/\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\(\s*([^,\n]+),/g)]
    .map((m) => m[1].trim()).filter((arg) => arg !== "process.execPath" && !/^["'][^"']+["']$/.test(arg) && !arg.startsWith("/"));
  const names = ["guided-core.mjs", "guided-seq.mjs", "guided-compare.mjs", "guided-compare.test.mjs", "guided-seq.test.mjs", "companion-protocol.test.mjs"];
  for (const file of names) assert.deepEqual(scan(fs.readFileSync(path.join(here, file), "utf8")), [], file);
  assert.deepEqual(scan("spawnSync(cmd, [])"), ["cmd"]);
});
