import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cleanChildEnv, initGitRepo, setupTestEnv, TRACKER_ROOT } from "./helpers/env.mjs";
import {
  EFFECT_KINDS, formatEffectPromptSection, formatEffectReportSection, isManifestOrLockfile, parseEffectsLine, scanEffectSurface,
} from "../server/effect-surface.mjs";
import { maskCommentsAndTypes, maskNonCode, mutationsOf } from "../server/mutation-rules.mjs";

let env;
after(() => env?.cleanup());
env = setupTestEnv("rt-effect-surface-");

const CLI = path.join(TRACKER_ROOT, "bin/effect-surface.mjs");
const lines = (...parts) => `${parts.join("\n")}\n`;

function repoWith(name, files) {
  const repo = initGitRepo(path.join(env.root, name), files);
  const commit = (changes) => {
    for (const [file, text] of Object.entries(changes)) {
      const full = path.join(repo.dir, file);
      if (text === null) fs.rmSync(full);
      else {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, text);
      }
    }
    repo.git("add", "-A");
    repo.git("commit", "-qm", "change");
    return repo.head();
  };
  return { ...repo, base: repo.head(), commit };
}

const runCli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: cleanChildEnv() });
const includesAll = (text, parts) => assert.deepEqual(parts.filter((part) => !text.includes(part)), [], text);
const placed = (effects) => effects.map(({ file, line, kind, match }) => [file, line, kind, match]);

const SOURCES = {
  "src/a.mjs": [
    ['import { readFile } from "node:fs/promises";', "fs", "node:fs/promises"],
    ['export { request } from "node:https";', "net", "node:https"],
    ['const { spawn } = require("child_process");', "process", "child_process"],
    ["import {"],
    ["  DatabaseSync,"],
    ['} from "node:sqlite";', "db", "node:sqlite"],
    ['const undici = await import("undici");', "net", "undici"],
    ["export const at = () => Date.now();", "clock", "Date.now"],
    ["export const url = `${process.env.API}/v1`;", "env", "process.env"],
    ["export const got = await fetch(url);", "net", "fetch("],
    ["export const fresh = new Date();", "clock", "new Date()"],
    ['const dns = require("node:dns");', "net", "node:dns"],
    ["export const copy = { ...process.env };", "env", "process.env"],
    ["export const parts = [...fetch(url)];", "net", "fetch("],
    ['export const files = { ...require("fs") };', "fs", "fs"],
    ["export const own = [obj.fetch(url), obj?.fetch(url), this.process.env];"],
    ['const { env } = require("node:process");', "env", "node:process"],
    ['const { env: e = {} } = require("process");', "env", "process"],
    ['const home = require("node:process").env.HOME;', "env", "node:process"],
    ['const { argv: env } = require("process");'],
    ['const { env: other } = require("process").versions;'],
  ],
  "src/b.ts": [
    ['import fs, { type Stats } from "fs";', "fs", "fs"],
    ["const size = (file: string): number => fs.statSync(file).size;", "fs", "fs.statSync"],
    ["export const load = async (url: string): Promise<Response> => fetch(url);", "net", "fetch("],
    ["setTimeout(() => size(load.name), 5);", "clock", "setTimeout("],
    ["export const mode: string | undefined = process.env.MODE;", "env", "process.env"],
    ['import { execFileSync } from "node:child_process";', "process", "node:child_process"],
    ['import pg from "pg";', "db", "pg"],
    ['import { env } from "node:process";', "env", "node:process"],
    ["export const all = (): string[] => [...globalThis.fetch(url)];", "net", "globalThis.fetch("],
  ],
  "src/c.py": [
    ["import json, subprocess", "process", "subprocess"],
    ["from urllib.request import urlopen", "net", "urllib.request"],
    ["from os import path, environ", "env", "os.environ"],
    ["import sqlite3 as db", "db", "sqlite3"],
    ["def load(name):"],
    ["    with open(name) as file:", "fs", "open("],
    ["        return file.read(), datetime.now()", "clock", "datetime.now"],
  ],
  "src/d.go": [
    ["package d"],
    ["import ("],
    ['\t"database/sql"', "db", "database/sql"],
    ['\thttp "net/http"', "net", "net/http"],
    ['\t"os/exec"', "process", "os/exec"],
    ['\t"time"'],
    ['"net"', "net", "net"],
    [")"],
    ["func F(name string) {"],
    ["\tos.ReadFile(name)", "fs", "os.ReadFile"],
    ["\ttime.Sleep(5 * time.Millisecond)", "clock", "time.Sleep"],
    ['\tos.Getenv("HOME")', "env", "os.Getenv"],
    ["}"],
  ],
  "src/e.php": [
    ["<?php"],
    ["use GuzzleHttp\\Client;", "net", "GuzzleHttp\\Client"],
    ["use Illuminate\\Support\\Facades\\{Cache, DB};", "db", "Illuminate\\Support\\Facades\\DB"],
    ["$text = file_get_contents($path);", "fs", "file_get_contents("],
    ["$now = new \\DateTimeImmutable();", "clock", "new \\DateTimeImmutable()"],
    ["$home = getenv('HOME');", "env", "getenv("],
    ["$out = shell_exec($command);", "process", "shell_exec("],
  ],
  "src/f.rs": [
    ["use std::{env, fmt, process::Command};", "env", "std::env", "process", "std::process::Command"],
    ["use rusqlite::Connection;", "db", "rusqlite::Connection"],
    ["fn f<'a>(name: &'a str) -> std::time::Duration {"],
    ["    let text = std::fs::read_to_string(name);", "fs", "std::fs::read_to_string"],
    ['    let stream = TcpStream::connect("localhost:80");', "net", "TcpStream::connect"],
    ["    let start = Instant::now();", "clock", "Instant::now"],
    ["    start.elapsed()"],
    ["}"],
  ],
};

test("both masks keep the byte offset of everything they leave", () => {
  const text = '// café 🚀\nconst s = "é"; fetch(s);\n';
  const comment = " ".repeat(Buffer.byteLength("// café 🚀"));
  assert.equal(maskNonCode(text, "javascript"), `${comment}\nconst s = ${" ".repeat(Buffer.byteLength('"é"'))}; fetch(s);\n`);
  assert.equal(maskCommentsAndTypes(text, "javascript"), `${comment}\nconst s = "é"; fetch(s);\n`);
});

test("P-1.1: each language's imports and calls are reported with their kind on exactly the changed lines", () => {
  const mode = (name) => ["export { page, text };", "const mode = process", `  .env.${name};`];
  const repo = repoWith("languages", {
    "src/touched.mjs": lines("const page = await fetch(url);", "const text = load(path);", "const at = Date.now();", ...mode("OLD")),
  });
  const added = repo.commit(Object.fromEntries(Object.entries(SOURCES).map(([file, rows]) => [file, lines(...rows.map(([text]) => text))])));
  const expected = Object.entries(SOURCES).flatMap(([file, rows]) => rows.flatMap(([, ...found], index) =>
    Array.from({ length: found.length / 2 }, (_, i) => [file, index + 1, found[2 * i], found[2 * i + 1]])));
  const surface = scanEffectSurface({ repo: repo.dir, base: repo.base, head: added });
  assert.deepEqual(placed(surface.effects), expected);
  assert.deepEqual(surface.files, Object.keys(SOURCES));

  const edited = repo.commit({ "src/touched.mjs": lines("const page = await fetch(url);", "const text = readFileSync(path);", ...mode("OLD")) });
  const only = [{ kind: "fs", file: "src/touched.mjs", line: 2, match: "readFileSync(" }];
  assert.deepEqual(scanEffectSurface({ repo: repo.dir, base: added, head: edited }).effects, only);
  const cli = runCli("--repo", repo.dir, "--base", added, "--head", edited, "--json");
  assert.deepEqual(JSON.parse(cli.stdout).effects, only);

  const name = 'src/the "été".mjs';
  const renamed = repo.commit({
    "src/touched.mjs": null,
    [name]: lines("const page = await fetch(url);", "fetch(page)", "{", "  later(page)", "}", "const text = readFileSync(path);", ...mode("NEW")),
  });
  for (const key of ["diff.noprefix", "diff.interHunkContext"]) repo.git("config", key, "1");
  assert.deepEqual(placed(scanEffectSurface({ repo: repo.dir, base: edited, head: renamed }).effects),
    [[name, 2, "net", "fetch("], [name, 9, "env", "process .env"]]);
});

const MANIFESTS = {
  "package.json": {
    before: JSON.stringify({ description: "old", scripts: { test: "a" }, dependencies: { gone: "1.0.0", kept: "1.0.0", moved: "^1.0.0" } }),
    after: JSON.stringify({ description: "new", scripts: { test: "b" }, dependencies: { kept: "1.0.0", moved: "^2.0.0" }, devDependencies: { fresh: "3.0.0" } }),
    changes: [
      ["gone", "removed", "1.0.0", null, "dependencies"], ["moved", "changed", "^1.0.0", "^2.0.0", "dependencies"],
      ["fresh", "added", null, "3.0.0", "devDependencies"],
    ],
  },
  "pyproject.toml": {
    before: lines("[project]", 'name = "a"', "dependencies = [", '  "requests[socks]>=2.0", # pinned below 3', '  "gone==1.0",', "]", "[tool.poetry.group.dev.dependencies]", 'pytest = "^7"'),
    after: lines("[project]", 'name = "b"', 'dependencies = ["requests[socks]>=2.1"]', "[project.optional-dependencies]", "web = ['flask ~= 3.0']", 'old = ["tomli; python_version < \\"3.11\\""]',"[tool.poetry.group.dev.dependencies]", 'pytest = "^7"'),
    changes: [
      ["gone", "removed", "==1.0", null, "project.dependencies"], ["requests", "changed", "[socks]>=2.0", "[socks]>=2.1", "project.dependencies"],
      ["tomli", "added", null, ';python_version<"3.11"', "project.optional-dependencies.old"],
      ["flask", "added", null, "~=3.0", "project.optional-dependencies.web"],
    ],
  },
  "requirements.txt": {
    before: lines("# tools", "flask==2.0", "gone"),
    after: lines("# other tools", "flask == 2.1  # web", "-r more.txt"),
    changes: [
      ["-r more.txt", "added", null, "-r more.txt", "requirements"], ["flask", "changed", "==2.0", "==2.1", "requirements"],
      ["gone", "removed", "*", null, "requirements"],
    ],
  },
  "requirements-dev.txt": { before: lines("pytest==7.0"), after: lines("pytest==8.0"), changes: [["pytest", "changed", "==7.0", "==8.0", "requirements"]] },
  "requirements/prod.txt": { before: lines("a==1"), after: null, changes: [["a", "removed", "==1", null, "requirements"]] },
  "Cargo.toml": {
    before: lines("[package]", 'version = "0.1.0"', "[dependencies]", 'serde = "1.0"', 'gone = "1"'),
    after: lines("[package]", 'version = "0.2.0"', "[dependencies]", 'serde = { version = "1.0", features = ["derive"] }', "[target.'cfg(unix)'.dependencies]", 'nix = { version = "0.29" }'),
    changes: [
      ["gone", "removed", "1", null, "dependencies"], ["serde", "changed", "1.0", '{"features":["derive"],"version":"1.0"}', "dependencies"],
      ["nix", "added", null, "0.29", "target.cfg(unix).dependencies"],
    ],
  },
  "go.mod": {
    before: lines("module example.org/a", "go 1.22", "require(", "\texample.org/gone v1.0.0", "\texample.org/moved v1.0.0 // indirect", ")"),
    after: lines("module example.org/a", "go 1.23", "require example.org/moved v1.1.0", "replace example.org/moved => ../moved"),
    changes: [
      ["example.org/moved", "added", null, "../moved", "replace"], ["example.org/gone", "removed", "v1.0.0", null, "require"],
      ["example.org/moved", "changed", "v1.0.0", "v1.1.0", "require"],
    ],
  },
  "composer.json": {
    before: JSON.stringify({ description: "a", require: { "acme/gone": "1.0", "acme/moved": "^1.0" } }),
    after: JSON.stringify({ description: "b", require: { "acme/moved": "^2.0" }, "require-dev": { "acme/fresh": "3.0" }, conflict: { "acme/rival": "<2" } }),
    changes: [
      ["acme/rival", "added", null, "<2", "conflict"],
      ["acme/gone", "removed", "1.0", null, "require"], ["acme/moved", "changed", "^1.0", "^2.0", "require"],
      ["acme/fresh", "added", null, "3.0", "require-dev"],
    ],
  },
};
const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml", "Cargo.lock", "go.sum", "uv.lock", "composer.lock"];

test("P-1.2: every changed dependency, lockfile and deleted manifest is in new_deps, and no other manifest edit is", () => {
  const side = (which) => Object.fromEntries(Object.entries(MANIFESTS).map(([file, texts]) => [file, texts[which]]));
  const locks = (text) => Object.fromEntries(LOCKFILES.map((file) => [file, text]));
  const repo = repoWith("manifests", {
    ...side("before"), ...locks("version: 1\n"),
    "quiet/package.json": JSON.stringify({ description: "a", scripts: { test: "a" }, dependencies: { kept: "1" } }),
    "quiet/yarn.lock": "version: 1\n",
    "gone/package.json": JSON.stringify({ dependencies: { left: "1.0.0" } }),
    "gone/pnpm-lock.yaml": "version: 1\n",
    "notes.txt": "flask==1.0\n",
  });
  fs.chmodSync(path.join(repo.dir, "quiet/yarn.lock"), 0o755);
  const head = repo.commit({
    ...side("after"), ...locks("version: 2\n"),
    "quiet/package.json": JSON.stringify({ dependencies: { kept: "1" }, description: "b", scripts: { test: "b" } }),
    "gone/package.json": null,
    "gone/pnpm-lock.yaml": null,
    "notes.txt": "flask==2.0\n",
  });
  const { new_deps: newDeps, effects } = scanEffectSurface({ repo: repo.dir, base: repo.base, head });
  const changesIn = (manifest) => newDeps.filter((dep) => dep.manifest === manifest)
    .map(({ name, change, before, after: now, section }) => [name, change, before, now, section]);
  for (const [manifest, { changes }] of Object.entries(MANIFESTS)) assert.deepEqual(changesIn(manifest), changes, manifest);

  const blob = (commit, file) => repo.git("rev-parse", `${commit}:${file}`).slice(0, 12);
  for (const file of LOCKFILES) assert.deepEqual(changesIn(file), [[file, "lockfile", blob(repo.base, file), blob(head, file), "lockfile"]], file);
  assert.deepEqual(changesIn("gone/package.json"), [["left", "removed", "1.0.0", null, "dependencies"]]);
  assert.deepEqual(changesIn("gone/pnpm-lock.yaml"), [["pnpm-lock.yaml", "lockfile", blob(repo.base, "gone/pnpm-lock.yaml"), null, "lockfile"]]);

  const reported = [...new Set(newDeps.map(({ manifest }) => manifest))];
  assert.deepEqual(reported.toSorted(), [...Object.keys(MANIFESTS), ...LOCKFILES, "gone/package.json", "gone/pnpm-lock.yaml"].sort());
  assert.deepEqual(effects, []);
  assert.deepEqual([...reported, "notes.txt", "src/package.json.mjs"].filter((file) => !isManifestOrLockfile(file)), ["notes.txt", "src/package.json.mjs"]);

  const renamed = repo.commit({ "package.json": null, "package.json.bak": MANIFESTS["package.json"].after });
  assert.deepEqual(scanEffectSurface({ repo: repo.dir, base: head, head: renamed }).new_deps.map(({ name, change }) => [name, change]),
    [["kept", "removed"], ["moved", "removed"], ["fresh", "removed"]]);

  const described = (from, to) => formatEffectPromptSection(scanEffectSurface({ repo: repo.dir, base: from, head: to }));
  includesAll(described(repo.base, head), ["`go.sum`: lockfile changed\n", "`gone/pnpm-lock.yaml`: lockfile deleted\n"]);
  includesAll(described(head, repo.base), ["`go.sum`: lockfile changed\n", "`gone/pnpm-lock.yaml`: lockfile added\n"]);

  const longest = `https://example.com/${"0123456789".repeat(10)}`;
  const long = repo.commit({ "long/package.json": JSON.stringify({ dependencies: { whole: longest, clipped: `${longest}0` } }) });
  includesAll(described(renamed, long), [`added whole ${longest} (dependencies)\n`, `added clipped ${longest.slice(0, -3)}... (dependencies)\n`]);
});

test("P-1.3: comments, strings, type bodies, test files and prose give no capability", () => {
  const script = [
    '// fetch("https://example.com")', "/* Date.now() process.env */", 'const a = "node:fs";', "const b = 'import x from \"child_process\"';",
    "const c = `fetch( sqlite ${a} process.env`;", "const d = /Date.now()/;",
  ];
  const code = ['import { readFile } from "node:fs";', "export const at = Date.now();"];
  const repo = repoWith("quiet", { "src/start.mjs": "export const one = 1;\n" });
  const head = repo.commit({
    "src/a.mjs": lines(...script, 'const e = new Date("2026-01-01");', "export default { fetch(request) { return [request, a, b, c, d, e]; } };",
      "export class Client {", "  send() { return {}; }", "  fetch(request)", "  {", "    return request;", "  }", "}"),
    "src/b.ts": lines(
      ...script, 'import type { Stats } from "node:fs";', "interface Edge {", "  fetch(url: string): Promise<typeof process.env>;", "  now: typeof Date.now;", "}",
      "type Child = {", '  spawn: typeof import("child_process").spawn;', "  setTimeout(): void;", "};", "export type { Child, Edge, Stats };",
    ),
    "src/c.py": lines('"""import subprocess', 'open("x")"""', "# os.environ", "a = f\"{open('x')} sqlite3.connect(\"", "def open(name): return name"),
    "src/d.go": lines("package d", "// os.ReadFile(", 'const a = "net/http"', "const b = `", 'import "os/exec"', "time.Now()`", "const c = '\"'", "/* os.Getenv( */"),
    "src/e.php": lines(
      "<p>fetch( time()</p>", "<?php", "# getenv('A')", "$a = 'new PDO()';", '$b = "file_get_contents( {$a}";', "$c = new DateTime('2026-01-01');",
      "$d = date('Y', $a);", "$e->time();",
    ),
    "src/f.rs": lines(
      "// std::fs::read(", "/* /* nested */ Instant::now() */", 'const A: &str = r#"std::env::var("A")"#;', "const B: char = '\"';",
      "#[cfg(test)]", "mod tests {", "    use std::fs;", '    fn f() { fs::read("}"); }', "}",
    ),
    "src/a.test.mjs": lines(...code),
    "checks/edge.mjs": lines(...code),
    "docs/a.md": lines(...code),
  });
  const surface = scanEffectSurface({ repo: repo.dir, base: repo.base, head, testGlobs: ["checks/**"] });
  assert.deepEqual(placed(surface.effects), []);
  assert.deepEqual(surface.files, ["src/a.mjs", "src/b.ts", "src/c.py", "src/d.go", "src/e.php", "src/f.rs"]);
  assert.deepEqual(placed(scanEffectSurface({ repo: repo.dir, base: repo.base, head }).effects),
    [["checks/edge.mjs", 1, "fs", "node:fs"], ["checks/edge.mjs", 2, "clock", "Date.now"]]);

  assert.deepEqual(mutationsOf("type Port = 80 | 443;\nconst digits = /[1-3]/;\n", "typescript"), []);
});

test("P-1.4: the command line reports a diverged branch alone under --merge-base and leaves the repository clean", () => {
  const repo = repoWith("diverged", { "src/a.mjs": "export const a = 1;\n", "package.json": "{}\n" });
  repo.git("checkout", "-qb", "topic");
  const head = repo.commit({ "src/topic.mjs": "export const at = Date.now();\n" });
  repo.git("checkout", "-q", "main");
  const base = repo.commit({ "src/main.mjs": "export const at = 1;\n", "package.json": '{"dependencies":{"later":"1.0.0"}}\n' });
  const range = ["--repo", repo.dir, "--base", base, "--head", head];

  const direct = runCli(...range, "--json");
  assert.equal(direct.status, 0, direct.stderr);
  assert.deepEqual(JSON.parse(direct.stdout).new_deps.map(({ name, change }) => [name, change]), [["later", "removed"]]);

  const merged = runCli(...range, "--merge-base", "--json");
  assert.equal(merged.status, 0, merged.stderr);
  const surface = JSON.parse(merged.stdout);
  assert.equal(surface.base, repo.base);
  assert.deepEqual(placed(surface.effects), [["src/topic.mjs", 1, "clock", "Date.now"]]);
  assert.deepEqual(surface.new_deps, []);

  const table = runCli(...range, "--declared", "none");
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /^clock +src\/topic\.mjs:1 +Date\.now \[undeclared\]$/m);
  assert.match(table.stdout, /^deps +package\.json +removed later 1\.0\.0 \(dependencies\) \[undeclared\]$/m);
  assert.equal(runCli(...range, "--declared", "none").stdout, table.stdout);

  for (const wrong of [["--declared", "disk"], ["--test-paths", "{}"], ["--unknown"]]) assert.equal(runCli(...range, ...wrong).status, 2, wrong.join(" "));
  assert.equal(runCli("--repo", repo.dir, "--base", base).status, 2);
  assert.equal(repo.git("status", "--porcelain"), "");
});

test("a step's Effects line decides which effects are undeclared", () => {
  assert.deepEqual(EFFECT_KINDS, ["fs", "net", "clock", "env", "process", "db", "deps"]);
  assert.deepEqual(parseEffectsLine("none"), { declared: [], problems: [] });
  assert.deepEqual(parseEffectsLine("fs, clock fs"), { declared: ["clock", "fs"], problems: [] });
  for (const raw of ["", "  ", "fs, disk", "none, fs"]) assert.equal(parseEffectsLine(raw).problems.length, 1, raw);

  const repo = repoWith("declared", { "src/start.mjs": "export const one = 1;\n" });
  const head = repo.commit({
    "src/a.mjs": lines("fetch(Date.now());"),
    "src/b.mjs": lines('import fs from "node:fs";', "await fetch(a);", "await fetch(b);"),
    "src/pure.mjs": "export const two = 2;\n",
    "package.json": '{"dependencies":{"left":"1.0.0"}}\n',
  });
  const scan = (declaredEffects) => scanEffectSurface({ repo: repo.dir, base: repo.base, head, declaredEffects });

  const observed = scan(null);
  assert.deepEqual([observed.undeclared, observed.undeclared_deps, observed.new_deps.length], [[], [], 1]);
  const strict = scan(["fs"]);
  assert.deepEqual(strict.undeclared.map(({ id, kind, file, line }) => [id, kind, file, line]),
    [["E-1", "net", "src/a.mjs", 1], ["E-2", "clock", "src/a.mjs", 1], ["E-3", "net", "src/b.mjs", 2]]);
  assert.deepEqual(strict.undeclared_deps, strict.new_deps);
  assert.deepEqual(scan(["deps", "fs", "net"]).undeclared_deps, []);

  includesAll(formatEffectPromptSection(strict, ["fs"]), [
    "## Effect surface (measured by harness)\n", "Declared effects: fs\n", "`src/b.mjs`: fs (line 1: `node:fs`); net (lines 2, 3: `fetch(`)", "`src/pure.mjs`: none",
    "`package.json`: added left 1.0.0 (dependencies)",
  ]);
  const verdicts = [{ id: "E-1", lane: "T-1/L-1", kind: "net", file: "src/a.mjs", line: 1, answer: "OK", reason: "an edge" }];
  includesAll(formatEffectReportSection([{ repo: "api", surface: strict, verdicts }, { repo: "web", surface: { not_measured: "no base" } }]), [
    "## Effect surface\n", "pure changed production files: `api: src/pure.mjs`", "net: `api: src/a.mjs`, `api: src/b.mjs`",
    "FLAG T-1/L-1/E-1 net `api: src/a.mjs:1`: OK — an edge", "web: not measured: no base",
  ]);
});
