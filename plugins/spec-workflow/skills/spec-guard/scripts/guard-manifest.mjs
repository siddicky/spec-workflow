#!/usr/bin/env node
// guard-manifest.mjs: read the guard manifests (<specs>/<slug>.guards.json). Read-only.
//
// Usage:
//   node guard-manifest.mjs list <specs-dir> [<slug>]                      one line per guard: slug, KI, status, date, property
//   node guard-manifest.mjs show <specs-dir> <slug> <KI-n>                 the manifest entry, as JSON
//   node guard-manifest.mjs affected <specs-dir> --plan <plan.md> [<repo | workspace>] [--json]
//       the guards whose covered files a plan's steps declare (spec-ralph's own plan parser: each step's files and repo)
//   node guard-manifest.mjs affected <specs-dir> --diff <repo> <from> [<to>] [--alias <alias>] [--json]
//       the guards whose covered files changed between two commits of a repo (alias "." for a single-repo build)
// Exit: 0, also when nothing is affected; 2 on a usage error or an unreadable manifest or plan.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as G from "../../../review-tracker/server/guards.mjs";

const die = (msg) => {
  console.error(`guard-manifest: ${msg}`);
  process.exit(2);
};
const USAGE = "usage: guard-manifest.mjs list <specs> [<slug>] | show <specs> <slug> <KI-n> | affected <specs> --plan <plan.md> [<root>] [--json] | affected <specs> --diff <repo> <from> [<to>] [--alias <a>] [--json]";

function load(specs, slug) {
  if (slug) {
    try {
      return [{ slug, doc: G.readManifest(specs, slug) }];
    } catch (err) {
      die(err.message);
    }
  }
  const { manifests, errors } = G.manifestsIn(specs);
  for (const e of errors) console.error(`guard-manifest: skipped: ${e}`);
  return manifests;
}

// the files each step of a plan declares, by repo alias: spec-ralph's parser (parsePlan) on the plan
async function planFiles(planFile, rootArg) {
  const { parsePlan, planRepos } = await import("../../../review-tracker/server/impl.mjs");
  const { findWorkspace, workspaceRepos } = await import("../../../review-tracker/server/workspace.mjs");
  let text;
  try {
    text = fs.readFileSync(planFile, "utf8");
  } catch {
    die(`cannot read ${planFile}`);
  }
  let repo = null;
  let ws = null;
  if (planRepos(text) !== null) {
    const root = rootArg ? path.resolve(rootArg) : findWorkspace(path.resolve(planFile));
    if (!root) die(`${planFile} declares "## Repos" but no .spec-workspace.json is above it; pass the workspace root`);
    ws = { root, repos: workspaceRepos(root) };
  } else if (rootArg) repo = path.resolve(rootArg);
  else {
    const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: path.dirname(path.resolve(planFile)), encoding: "utf8" });
    repo = top.status === 0 ? top.stdout.trim() : path.dirname(path.resolve(planFile));
  }
  const r = parsePlan(text, process.env.PATH ?? "", repo, ws);
  const changed = {};
  const byFile = {};
  for (const t of r.tasks ?? []) {
    const alias = ws ? t.repo : G.SOLO;
    if (!alias) continue;
    for (const f of t.files ?? []) {
      (changed[alias] ??= []).push(f);
      (byFile[`${alias}:${f}`] ??= []).push(t.id);
    }
  }
  return { changed, byFile };
}

function print(hits, byFile, json) {
  if (json) {
    console.log(JSON.stringify(hits.map((h) => ({ ...h, ...(byFile ? { tasks: [...new Set(h.files.flatMap((f) => byFile[f.includes(":") ? f : `${G.SOLO}:${f}`] ?? []))] } : {}) })), null, 1));
    return;
  }
  if (!hits.length) {
    console.log("no registered guard covers these files");
    return;
  }
  for (const h of hits) {
    const tasks = byFile ? [...new Set(h.files.flatMap((f) => byFile[f.includes(":") ? f : `${G.SOLO}:${f}`] ?? []))] : [];
    console.log(`${h.slug} ${h.known_issue} [${h.status}] ${h.property} — ${h.files.join(", ")}${tasks.length ? ` (${tasks.join(", ")})` : ""}`);
  }
}

const [cmd, specs, ...rest] = process.argv.slice(2);
if (!cmd || !specs) die(USAGE);
const json = rest.includes("--json");
const args = rest.filter((a) => a !== "--json");

if (cmd === "list") {
  const ms = load(specs, args[0]);
  let n = 0;
  for (const { slug, doc } of ms)
    for (const g of doc.guards) {
      n++;
      console.log(`${slug} ${g.known_issue} ${g.status} ${g.date ?? "-"} ${g.property}${g.status === "stale" && g.stale_reason ? ` (${g.stale_reason})` : ""}`);
    }
  if (!n) console.log("no guards recorded");
} else if (cmd === "show") {
  const [slug, ki] = args;
  if (!slug || !ki) die(USAGE);
  const g = G.findGuard(load(specs, slug)[0].doc, ki);
  if (!g) die(`${slug} has no guard for ${ki}`);
  console.log(JSON.stringify(g, null, 2));
} else if (cmd === "affected") {
  const ms = load(specs);
  if (args[0] === "--plan") {
    if (!args[1]) die(USAGE);
    const { changed, byFile } = await planFiles(args[1], args[2]);
    print(G.affectedBy(ms, changed), byFile, json);
  } else if (args[0] === "--diff") {
    const ai = args.indexOf("--alias");
    const alias = ai >= 0 ? args[ai + 1] : G.SOLO;
    const pos = ai >= 0 ? args.filter((_, i) => i !== ai && i !== ai + 1) : args;
    const [, repo, from, to = "HEAD"] = pos;
    if (!repo || !from || !alias) die(USAGE);
    const files = G.changedFiles(repo, from, to);
    if (files === null) die(`git cannot diff ${from}..${to} in ${repo}`);
    print(G.affectedBy(ms, { [alias]: files }), null, json);
  } else die(USAGE);
} else die(USAGE);
