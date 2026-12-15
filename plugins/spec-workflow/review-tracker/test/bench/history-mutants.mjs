#!/usr/bin/env node
// Held-out mutants taken mechanically from git history: each is a past fix undone. For every commit whose subject says it
// fixed something (fix, refuse, never, stale, defect) and that touched server/impl.mjs, server/environment.mjs or
// bin/check-delta.mjs, each small hunk (1 to 4 lines added, at most 4 removed, not only comments or blank lines) whose added
// lines still stand verbatim, exactly once, in today's file becomes a mutant: find = the added lines, replace = the lines
// the fix removed. Only mutants whose file still parses are kept. Written with no reference to the tests, so the property
// suites were not tuned on them.
// usage: node history-mutants.mjs <out-dir> [--max <n>]   (default 16, spread over commits, oldest skipped first)
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RT = path.resolve(HERE, "..", "..");
const REPO = spawnSync("git", ["-C", RT, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).stdout.trim();
const out = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) { console.error("usage: history-mutants.mjs <out-dir> [--max <n>]"); process.exit(2); }
const MAX = Number(process.argv.includes("--max") ? process.argv[process.argv.indexOf("--max") + 1] : 16);
const FILES = ["server/impl.mjs", "server/environment.mjs", "bin/check-delta.mjs"];
const rel = path.relative(REPO, RT);
const git = (...a) => spawnSync("git", ["-C", REPO, ...a], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout;

const commits = git("log", "--format=%H %s", "--", ...FILES.map((f) => `${rel}/${f}`)).trim().split("\n")
  .map((l) => ({ sha: l.slice(0, 40), subject: l.slice(41) }))
  .filter((c) => /\b(fix|fixe[sd]|refus|never|stale|defect)/i.test(c.subject));

const trivial = (lines) => lines.every((l) => !l.trim() || /^\s*\/\//.test(l));
const candidates = [];
for (const c of commits) {
  for (const f of FILES) {
    const diff = git("show", "-U0", "--format=", c.sha, "--", `${rel}/${f}`);
    if (!diff) continue;
    const current = fs.readFileSync(path.join(RT, f), "utf8");
    for (const hunk of diff.split(/^@@.*@@.*$/m).slice(1)) {
      const lines = hunk.split("\n").filter((l) => l.startsWith("+") || l.startsWith("-"));
      const added = lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1));
      const removed = lines.filter((l) => l.startsWith("-")).map((l) => l.slice(1));
      if (!added.length || added.length > 4 || removed.length > 4 || trivial(added)) continue;
      const find = added.join("\n");
      if (current.split(find).length - 1 !== 1) continue;
      // a pure addition is undone by dropping it; keep the line count so nothing else moves
      const replace = removed.length ? removed.join("\n") : added.map(() => "").join("\n");
      candidates.push({ sha: c.sha, subject: c.subject, file: f, find, replace });
    }
  }
}

// spread: at most two per commit, newest first
const picked = [];
const perCommit = new Map();
for (const m of candidates) {
  if (picked.length >= MAX) break;
  if ((perCommit.get(m.sha) ?? 0) >= 2) continue;
  const tmp = path.join(out, ".check.mjs");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(tmp, fs.readFileSync(path.join(RT, m.file), "utf8").replace(m.find, () => m.replace));
  const ok = spawnSync(process.execPath, ["--check", tmp]).status === 0;
  fs.rmSync(tmp, { force: true });
  if (!ok) continue;
  perCommit.set(m.sha, (perCommit.get(m.sha) ?? 0) + 1);
  picked.push(m);
}
const suiteOf = (f) => (f === "server/impl.mjs" ? { kind: "impl-seq", gen: 2, from: 1, count: 100 } : f === "server/environment.mjs" ? { kind: "node-test", file: "test/preflight-generation-model.test.mjs" } : { kind: "node-test", file: "test/zero-test-property.test.mjs" });
for (const [i, m] of picked.entries()) {
  const id = `heldout-history-${String(i + 1).padStart(2, "0")}-${m.sha.slice(0, 7)}`;
  fs.writeFileSync(path.join(out, `${id}.json`), `${JSON.stringify({ id, file: m.file, find: m.find, replace: m.replace, set: "heldout", note: `undoes a hunk of ${m.sha.slice(0, 7)} "${m.subject.slice(0, 100)}"`, killed_by: suiteOf(m.file) }, null, 2)}\n`);
}
console.log(`${commits.length} fix commits, ${candidates.length} candidate hunks, ${picked.length} mutants written to ${out}`);
