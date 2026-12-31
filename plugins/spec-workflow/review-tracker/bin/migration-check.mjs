#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const USAGE = "usage: migration-check.mjs --repo <path> --dir <migrations folder> --base <branch> [--branch <branch>]... [--head <ref>] [--fetch]";

class Unreadable extends Error {}

function git(repo, args) {
  const inherited = Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"));
  const r = spawnSync("git", ["-C", repo, "--literal-pathspecs", ...args], {
    encoding: "utf8",
    env: { ...Object.fromEntries(inherited), GIT_TERMINAL_PROMPT: "0" },
    maxBuffer: 256 * 1024 * 1024,
  });
  return { ok: r.status === 0, status: r.status,stdout: r.stdout ?? "", stderr: (r.stderr || r.error?.message || "").trim() };
}

function mustGit(repo, args, failure) {
  const r = git(repo, args);
  if (!r.ok) throw new Unreadable(r.stderr ? `${failure}: ${r.stderr}` : failure);
  return r.stdout;
}

const commitOf = (repo, ref) => git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).stdout.trim();

function hasRef(repo, ref) {
  if (git(repo, ["show-ref", "--verify", "--quiet", ref]).status !== 1) return true;
  const loose = path.resolve(repo, git(repo, ["rev-parse", "--git-path", ref]).stdout.trimEnd());
  return fs.existsSync(loose) && !fs.statSync(loose).isDirectory();
}

const branchRef = (repo, name) =>
  [`refs/remotes/origin/${name}`, `refs/heads/${name}`].find((ref) => hasRef(repo, ref));

function branchCommit(repo, name) {
  const ref = branchRef(repo, name);
  const commit = ref && commitOf(repo, ref);
  if (!commit) throw new Unreadable(`branch ${name} cannot be read`);
  return commit;
}

function fetchBranch(repo, name) {
  mustGit(
    repo,
    [
      "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "fetch.writeCommitGraph=false",
      "fetch", "--no-auto-maintenance", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--refmap=",
      "origin", `+refs/heads/${name}:refs/remotes/origin/${name}`,
    ],
    `fetch of ${name} from origin failed`,
  );
}

function entriesOf(repo, commit, dir) {
  const listing = mustGit(repo, ["ls-tree", "--full-tree", "--name-only", "-z", commit, "--", `${dir}/`], `cannot list ${dir} at ${commit}`);
  return listing.split("\0").filter(Boolean).map((entry) => path.posix.basename(entry));
}

const withoutLeadingZeros = (digits) => digits.replace(/^0+(?=\d)/, "");

function migrationNumber(name) {
  const dated = /^\d{4}_\d{2}_\d{2}_\d{6}(?!\d)/.exec(name);
  if (dated) return { shown: dated[0], key: dated[0].replaceAll("_", "") };
  const version = /^V(\d+(?:[._]\d+)*)__/.exec(name) ?? /^V(\d+(?:\.\d+)*)/.exec(name);
  if (version) return { shown: version[1], key: version[1].split(/[._]/).map(withoutLeadingZeros).join(".") };
  const plain = /^\d+/.exec(name);
  return plain ? { shown: plain[0], key: withoutLeadingZeros(plain[0]) } : null;
}

const migrationOf = (name) => name.replace(/\.(?:up|down)(\.[^.]+)$/i, ".<up|down>$1");

function checkFolder({ repo, dir, mergeBase, head, headRef, branches }) {
  const headEntries = entriesOf(repo, head, dir);
  const compared = branches.map(({ name, commit }) => ({ name, entries: entriesOf(repo, commit, dir) }));
  if (!headEntries.length && compared.every(({ entries }) => !entries.length)) {
    throw new Unreadable(`folder ${dir} is on none of the compared commits`);
  }

  const before = new Set(entriesOf(repo, mergeBase, dir));
  const added = headEntries.filter((name) => !before.has(name));
  const numbered = added.map((name) => ({ name, number: migrationNumber(name) })).filter(({ number }) => number);
  const unnumbered = added.filter((name) => !migrationNumber(name));

  const clashes = new Map();
  for (const { name, number } of numbered) {
    for (const side of [...compared, { name: headRef, entries: headEntries }]) {
      for (const other of side.entries) {
        if (migrationOf(other) === migrationOf(name) || migrationNumber(other)?.key !== number.key) continue;
        const pair = JSON.stringify([side.name, ...[name, other].sort()]);
        if (!clashes.has(pair)) clashes.set(pair, `clash: number ${number.shown} in ${dir}: ${name} (new) and ${other} on ${side.name}`);
      }
    }
  }

  return {
    clashes: [...clashes.values()],
    notChecked: numbered.length ? unnumbered.map((name) => `not checked (no number): ${dir}/${name}`) : [],
    unreadable: !numbered.length && unnumbered.length ? [`no new entry of ${dir} has a readable number: ${unnumbered.join(", ")}`] : [],
  };
}

const refused = (option, value, why) => new Unreadable(`${option} ${JSON.stringify(value)} ${why}`);

function folderOf(value) {
  const folder = path.posix.normalize(value).replace(/\/+$/, "");
  if (path.posix.isAbsolute(value) || folder === ".." || folder.startsWith("../")) {
    throw refused("--dir", value, "is not a folder inside the repo");
  }
  return folder;
}

function checkedOptions() {
  const { values } = parseArgs({
    options: {
      repo: { type: "string" },
      dir: { type: "string", multiple: true },
      base: { type: "string" },
      branch: { type: "string", multiple: true, default: [] },
      head: { type: "string", default: "HEAD" },
      fetch: { type: "boolean", default: false },
    },
  });
  const { repo, base, branch, dir, head } = values;
  if (repo === undefined || base === undefined || !dir) throw new Unreadable(USAGE);

  const branchOptions = [["--base", base], ...branch.map((name) => ["--branch", name])];
  const given = [["--repo", repo], ["--head", head], ...branchOptions, ...dir.map((value) => ["--dir", value])];
  for (const [option, value] of given) if (!value) throw refused(option, value, "is empty");

  const prefix = git(repo, ["rev-parse", "--show-prefix"]);
  if (!prefix.ok || prefix.stdout !== "\n") throw refused("--repo", repo, "is not the root of a checkout");
  for (const [option, name] of branchOptions) {
    const checked = git(repo, ["check-ref-format", "--branch", name]);
    if (!checked.ok || checked.stdout !== `${name}\n`) throw refused(option, name, "is not a branch name");
  }
  return { ...values, dir: dir.map(folderOf) };
}

function main() {
  const { repo, dir: dirs, base, branch, head: headRef, fetch } = checkedOptions();
  const names = [...new Set([base, ...branch])];
  if (fetch) for (const name of names) fetchBranch(repo, name);
  const branches = names.map((name) => ({ name, commit: branchCommit(repo, name) }));
  const head = commitOf(repo, headRef);
  if (!head) throw new Unreadable(`head ${headRef} cannot be read`);
  const mergeBase = mustGit(repo, ["merge-base", branches[0].commit, head], `no merge base of ${base} and ${headRef}`).trim();

  const folders = dirs.map((dir) => checkFolder({ repo, dir, mergeBase, head, headRef, branches }));
  const clashes = folders.flatMap((folder) => folder.clashes);
  const unreadable = folders.flatMap((folder) => folder.unreadable);
  const lines = [...clashes, ...unreadable, ...folders.flatMap((folder) => folder.notChecked)];
  const status = clashes.length ? 1 : unreadable.length ? 2 : 0;
  if (status === 0) lines.push("no clash");
  process.stdout.write(`${lines.join("\n")}\n`);
  return status;
}

try {
  process.exitCode = main();
} catch (err) {
  process.stdout.write(`cannot check: ${err.message}\n`);
  process.exitCode = 2;
}
