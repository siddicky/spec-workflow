#!/usr/bin/env node
// approve-environment <repo> — the operator's command that approves a repo's environment recipe
// (<repo>/.spec-ralph/environment.json). It prints what the recipe will run, then asks the operator to type the first
// 8 characters of the recipe's SHA-256. It refuses when standard input is not a terminal. This is a barrier, not proof
// of who typed it: the tracker cannot tell (spec D-6). No tracker tool records an approval; only this command does.
//
//   approve-environment.mjs <repo>      (or --repo <repo>)
//   REVIEW_TRACKER_STATE_DIR            state dir (default ${XDG_STATE_HOME:-~/.local/state}/review-tracker)
//
// Exit: 0 approved, 1 refused (invalid recipe, not a terminal, wrong text), 2 usage error.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadRecipe, recordApproval, RECIPE_DIR } from "../server/environment.mjs";

// the launcher's rule (bin/review-tracker.sh)
export function stateDirFor(env) {
  if (env.REVIEW_TRACKER_STATE_DIR) return env.REVIEW_TRACKER_STATE_DIR;
  const base = env.XDG_STATE_HOME || path.join(env.HOME || os.homedir(), ".local", "state");
  return path.join(base, "review-tracker");
}

function parseArgs(argv) {
  const problems = [];
  let repo = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--repo") {
      if (i + 1 >= argv.length) problems.push("--repo needs a value");
      else repo = argv[++i];
    } else if (argv[i].startsWith("--")) problems.push(`unknown argument ${argv[i]}`);
    else if (repo === null) repo = argv[i];
    else problems.push(`unexpected argument ${argv[i]}`);
  }
  if (!problems.length && repo === null) problems.push("missing the repo path");
  return { repo, problems };
}

// one line of input, without its newline; null at end of input
function readLine(stream) {
  return new Promise((resolve) => {
    let buf = "";
    const done = (value) => {
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("error", onEnd);
      if (typeof stream.pause === "function") stream.pause();
      resolve(value);
    };
    const onData = (chunk) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl >= 0) done(buf.slice(0, nl).replace(/\r$/, ""));
    };
    const onEnd = () => done(buf.length ? buf : null);
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("error", onEnd);
    if (typeof stream.resume === "function") stream.resume();
  });
}

const gitOut = (dir, args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

// Add the recipe's directory to the repo's git exclude file when no rule ignores the recipe. -> true when it did
function excludeRecipeDir(root) {
  const rel = `${RECIPE_DIR}/environment.json`;
  if (gitOut(root, ["check-ignore", "-q", "--", rel]).status === 0) return false;
  const r = gitOut(root, ["rev-parse", "--git-path", "info/exclude"]);
  if (r.status !== 0) return false;
  const file = path.resolve(root, r.stdout.trim());
  let current = "";
  try {
    current = fs.readFileSync(file, "utf8");
  } catch {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  fs.writeFileSync(file, `${current}${current && !current.endsWith("\n") ? "\n" : ""}/${RECIPE_DIR}/\n`);
  return true;
}

// The command's logic; the streams and environment are arguments so a test can drive it. -> the exit code
export async function approveEnvironment({ argv, stdin, stdout, stderr, env }) {
  const say = (s) => stdout.write(`${s}\n`);
  const err = (s) => stderr.write(`${s}\n`);
  const { repo, problems: usage } = parseArgs(argv);
  if (usage.length) {
    for (const p of usage) err(`approve-environment: ${p}`);
    err("usage: approve-environment.mjs <repo>");
    return 2;
  }
  const loaded = loadRecipe(repo);
  if (loaded.problems.length) {
    err(`approve-environment: the recipe at ${loaded.path} cannot be approved:`);
    for (const p of loaded.problems) err(`  - ${p}`);
    return 1;
  }
  const { recipe, sha256 } = loaded;
  say(`Recipe: ${loaded.path}`);
  say(`Services (must be running and healthy): ${recipe.services.join(", ")}`);
  say("Tools:");
  for (const t of recipe.tools ?? []) say(`  ${t.name}: ${t.argv.join(" ")}`);
  if (!(recipe.tools ?? []).length) say("  (none)");
  say("Setup commands:");
  for (const c of recipe.setup_cmds ?? []) say(`  ${c}`);
  if (!(recipe.setup_cmds ?? []).length) say("  (none)");
  say("Secret files:");
  for (const f of recipe.secret_files ?? []) say(`  ${f}`);
  if (!(recipe.secret_files ?? []).length) say("  (none)");
  say(`SHA-256: ${sha256}`);
  if (!stdin.isTTY) {
    err("approve-environment: standard input is not a terminal; an approval must be typed by the operator");
    return 1;
  }
  stdout.write(`Type the first 8 characters of the hash (${sha256.slice(0, 8)}) to approve: `);
  const typed = await readLine(stdin);
  if (typed === null || typed.trim() !== sha256.slice(0, 8)) {
    err("\napprove-environment: the typed text does not match; nothing was approved");
    return 1;
  }
  let record;
  try {
    record = recordApproval(stateDirFor(env), repo, sha256);
  } catch (e) {
    err(`approve-environment: ${e.message}`);
    return 1;
  }
  if (excludeRecipeDir(loaded.root)) say(`Added /${RECIPE_DIR}/ to the git exclude file of ${loaded.root}`);
  say(`Approved ${record.sha256} for ${record.repo}`);
  return 0;
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const code = await approveEnvironment({ argv: process.argv.slice(2), stdin: process.stdin, stdout: process.stdout, stderr: process.stderr, env: process.env });
  process.exit(code);
}
