#!/usr/bin/env node
// verify-map <subcommand> <repo> ... — run and inspect the verification map of a repo (<repo>/.spec-ralph/verification/manifest.json).
// JSON on standard output; messages for the operator on standard error.
//
//   verify-map.mjs check <repo>
//       The map's problems (every one, never just the first) and the inventory: one row per feature with its feature_sha256 and
//       status. Exit 1 on any problem.
//   verify-map.mjs status <repo>
//       The inventory, each feature's last execution and whether the approved recipe changed since the feature was credited.
//   verify-map.mjs describe <repo> --feature <id>
//       Everything an agent that knows nothing else needs to run the feature: its procedure, the exact command, every step,
//       where the evidence goes and what each classification means.
//   verify-map.mjs run <repo> --feature <id> [--rev <sha>] [--approve --expect <sha8>]
//       One execution of the feature against a deployment of the approved recipe. Needs nothing else: the revision defaults to
//       HEAD and the recipe is the repo's approved one. Exit 0 only for a `pass` (and, with --approve, a credited one).
//   verify-map.mjs cleanup <repo> --execution <id>
//       Remove what one execution owns. Exit 1 unless the cleanup finished clean.
//
// Exit: 0 done, 1 a problem or a failed run, 2 usage error.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { approvedRecipe, stateDirFor } from "../server/environment.mjs";
import {
  loadMap, featureStatus, readCredit, readExecution, readCleanup, mapStateDir, CLASSIFICATIONS, MAP_DIR,
} from "../server/verification-map.mjs";
import { runFeature } from "../server/verification-run.mjs";
import { cleanupExecution } from "../server/verification-cleanup.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const USAGE = [
  "usage: verify-map.mjs check <repo>",
  "       verify-map.mjs status <repo>",
  "       verify-map.mjs describe <repo> --feature <id>",
  "       verify-map.mjs run <repo> --feature <id> [--rev <sha>] [--approve --expect <sha8>]",
  "       verify-map.mjs cleanup <repo> --execution <id>",
];
const FLAGS = {
  check: { value: [], bool: [] },
  status: { value: [], bool: [] },
  describe: { value: ["--feature"], bool: [] },
  run: { value: ["--feature", "--rev", "--expect"], bool: ["--approve"] },
  cleanup: { value: ["--execution"], bool: [] },
};
const EXECUTION_ID = /^i-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// a path as the shell reads it back unchanged: left bare when it needs no quoting
const shellWord = (s) => (/^[A-Za-z0-9_\/.:@%+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

function parseArgs(argv) {
  const out = { command: argv[0], repo: null, flags: {}, problems: [] };
  const spec = FLAGS[out.command];
  if (!spec) {
    out.problems.push(argv.length ? `unknown subcommand ${JSON.stringify(out.command)}` : "missing the subcommand");
    return out;
  }
  const rest = argv.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (spec.bool.includes(a)) out.flags[a] = true;
    else if (spec.value.includes(a)) {
      if (i + 1 >= rest.length || rest[i + 1].startsWith("--")) out.problems.push(`${a} needs a value`);
      else out.flags[a] = rest[++i];
    } else if (a.startsWith("--")) out.problems.push(`unknown argument ${a} for ${out.command}`);
    else if (out.repo === null) out.repo = a;
    else out.problems.push(`unexpected argument ${JSON.stringify(a)}`);
  }
  if (out.repo === null) out.problems.push("missing the repo path");
  else if (!fs.existsSync(out.repo) || !fs.statSync(out.repo).isDirectory()) out.problems.push(`${out.repo} is not a directory`);
  const need = { describe: ["--feature"], run: ["--feature"], cleanup: ["--execution"] }[out.command] ?? [];
  for (const flag of need) if (out.flags[flag] === undefined) out.problems.push(`${out.command} needs ${flag}`);
  if (out.command === "run") {
    if (out.flags["--approve"] && out.flags["--expect"] === undefined) out.problems.push("--approve needs --expect <sha8> (the feature hash prefix `check` printed)");
    if (out.flags["--expect"] !== undefined && !out.flags["--approve"]) out.problems.push("--expect only goes with --approve");
    if (out.flags["--expect"] !== undefined && !/^[0-9a-f]{8,64}$/.test(out.flags["--expect"])) out.problems.push("--expect must be a hash prefix of at least 8 hex characters");
  }
  if (out.command === "cleanup" && out.flags["--execution"] !== undefined && !EXECUTION_ID.test(out.flags["--execution"])) out.problems.push("--execution must be an execution id (i-<uuid>)");
  return out;
}

// Every candidate execution of a state directory, by feature: Map feature id -> its latest record (a control run, a record that
// is not JSON and a record of another feature never count; the later started_at wins, the first read wins a tie), or null when
// the executions directory cannot be listed. One scan serves every feature of a status call.
function executionIndex(stateDir, repo) {
  const dir = path.join(mapStateDir(stateDir, repo), "executions");
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return null; }
  const latest = new Map();
  for (const name of names) {
    const m = /^(i-[0-9a-f-]{36})\.json$/.exec(name);
    if (!m) continue;
    const record = readExecution(stateDir, repo, m[1]);
    if (!record || typeof record.feature_id !== "string" || record.control_of !== null) continue;
    const last = latest.get(record.feature_id);
    if (!last || String(record.started_at) > String(last.started_at)) latest.set(record.feature_id, record);
  }
  return latest;
}

// the last candidate execution of a feature: {execution_id, status, classification, ...}, or null
function lastExecution(stateDir, repo, featureId, index = executionIndex(stateDir, repo)) {
  const last = index?.get(featureId);
  if (!last) return null;
  const cleanup = readCleanup(stateDir, repo, last.execution_id);
  return {
    execution_id: last.execution_id,
    // a record a crash left `running` is `interrupted` once cleanup has run on it
    status: last.status === "running" && cleanup ? "interrupted" : last.status,
    classification: last.classification,
    revision: last.revision,
    started_at: last.started_at,
    finished_at: last.finished_at,
    control_execution_id: last.control_execution_id,
    cleanup: cleanup ? { ok: cleanup.ok, residual: cleanup.residual.length } : null,
  };
}

function describeFeature(loaded, repo, stateDir, feature) {
  const { entry } = feature;
  let docText = null;
  try {
    const mapDir = path.resolve(loaded.root, MAP_DIR);
    const file = path.resolve(mapDir, entry.procedure_doc);
    if (file.startsWith(mapDir + path.sep)) docText = fs.readFileSync(file, "utf8");
  } catch { docText = null; }
  const step = (section, s) => ({
    section,
    phase: section === "evidence" ? s.phase : section,
    kind: s.kind ?? section,
    name: s.name,
    service: s.service,
    argv: s.argv,
    observation: s.observation,
    expected: s.expected,
    ...(s.effect !== undefined ? { effect: s.effect } : {}),
    ...(s.artifact_path !== undefined ? { artifact_path: s.artifact_path } : {}),
  });
  const evidence = (phase) => (entry.evidence ?? []).filter((s) => s.phase === phase).map((s) => step("evidence", s));
  // the order the runner executes them in
  const steps = [
    ...entry.doctor.map((s) => step("doctor", s)),
    ...evidence("before"),
    ...entry.drive.map((s) => step("drive", s)),
    ...evidence("after"),
    ...entry.cleanup.map((s) => step("cleanup", s)),
  ];
  return {
    feature: entry.id,
    title: entry.title,
    covers: entry.covers,
    procedure_doc_text: docText,
    run_command: `node ${shellWord(SCRIPT)} run ${shellWord(path.resolve(repo))} --feature ${shellWord(entry.id)}`,
    steps,
    evidence_dir: path.join(mapStateDir(stateDir, repo), "evidence"),
    classifications: { ...CLASSIFICATIONS },
  };
}

export async function verifyMap({ argv, stdout, stderr, env }) {
  const err = (s) => stderr.write(`${s}\n`);
  const out = (value, code) => { stdout.write(`${JSON.stringify(value, null, 2)}\n`); return code; };
  const args = parseArgs(argv);
  if (args.problems.length) {
    for (const p of args.problems) err(`verify-map: ${p}`);
    for (const line of USAGE) err(line);
    return 2;
  }
  const { command, flags } = args;
  const repo = path.resolve(args.repo);
  const stateDir = stateDirFor(env ?? process.env);

  try {
    if (command === "check") {
      const loaded = loadMap(repo);
      return out({
        ok: loaded.problems.length === 0, path: loaded.path, map_sha256: loaded.sha256, problems: loaded.problems,
        inventory: featureStatus(stateDir, repo),
      }, loaded.problems.length ? 1 : 0);
    }

    if (command === "status") {
      const loaded = loadMap(repo);
      const approved = approvedRecipe(stateDir, repo);
      let credit = { features: {} };
      try { credit = readCredit(stateDir, repo); } catch { credit = { features: {} }; }
      const executions = executionIndex(stateDir, repo);
      const features = featureStatus(stateDir, repo).map((row) => {
        const credited = credit.features[row.id];
        return {
          ...row,
          last_execution: lastExecution(stateDir, repo, row.id, executions),
          // the approved recipe now is not the one the feature was credited under
          environment_changed_since_credit: Boolean(credited && credited.environment_sha256 !== (approved.approved ? approved.sha256 : null)),
        };
      });
      return out({ ok: loaded.problems.length === 0, map_sha256: loaded.sha256, problems: loaded.problems, environment_approved: approved.approved === true, features }, loaded.problems.length ? 1 : 0);
    }

    if (command === "describe") {
      const loaded = loadMap(repo);
      const feature = loaded.features.find((f) => f.id === flags["--feature"]);
      if (loaded.problems.length) return out({ ok: false, problems: loaded.problems }, 1);
      if (!feature) {
        err(`verify-map: the verification map has no feature ${JSON.stringify(flags["--feature"])}; it has ${loaded.features.map((f) => f.id).join(", ") || "none"}`);
        return 2;
      }
      return out(describeFeature(loaded, repo, stateDir, feature), 0);
    }

    if (command === "run") {
      const known = loadMap(repo).features.map((f) => f.id);
      if (!known.includes(flags["--feature"])) {
        err(`verify-map: the verification map has no feature ${JSON.stringify(flags["--feature"])}; it has ${known.join(", ") || "none"}`);
        return 2;
      }
      const result = await runFeature({
        stateDir, repo, featureId: flags["--feature"], revision: flags["--rev"], approve: flags["--approve"] === true, expect: flags["--expect"],
      });
      // a pass whose cleanup left residue, or that was asked to be credited and was not, is not a clean success
      const clean = result.classification === "pass" && result.cleanup_ok !== false && (!flags["--approve"] || result.credited === true);
      return out(result, clean ? 0 : 1);
    }

    // cleanup: ok must be true and nothing residual (a failed cleanup step sets ok false with no residual)
    const result = await cleanupExecution({ stateDir, repo, executionId: flags["--execution"] });
    return out(result, result.ok === true && result.residual.length === 0 ? 0 : 1);
  } catch (e) {
    err(`verify-map: ${e.message}`);
    return out({ ok: false, error: e.message }, 1);
  }
}

const isMain = (() => {
  try {
    return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SCRIPT);
  } catch {
    return false;
  }
})();
if (isMain) {
  process.exitCode = await verifyMap({ argv: process.argv.slice(2), stdout: process.stdout, stderr: process.stderr, env: process.env });
}
