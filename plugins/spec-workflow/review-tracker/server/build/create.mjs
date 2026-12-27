// Creating a build: preflight, the run's fields, resuming; tools: create_impl_run, preflight_impl_run.
import * as Orb from "../orbstack.mjs";
import fs from "node:fs";
import * as RE from "../repro-container.mjs";
import { advisorModelFor, checkExecutorHigh, lightConfig, loadModelsCatalog, modelDefaults, resolveStageRoleDefaults, validateGateLanesList } from "../model-config.mjs";
import { guidancePolicy } from "../executor-guidance.mjs";
import { engineeringProfiles } from "../verification-tier.mjs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { effortError } from "../prompts.mjs";
import { jevAvailability } from "../jev.mjs";
import * as ROUTER from "../router.mjs";
import * as WS from "../workspace.mjs";
import * as EXP from "../experiment.mjs";
import * as OR from "../orchestration.mjs";
import { HOLD_POLICIES, HOLD_TIMEOUT_MAX_SEC, HOLD_TIMEOUT_MIN_SEC, holdPolicyError, holdPolicyFields, holdPolicyLabel, holdPolicyOf, holdTimeoutOf } from "../hold-policy.mjs";
import { parseSpecContracts, parseSpecAssumptions, contractSha256, assumptionsSha256, pinLines as contractPinLines, contractCoverage } from "../contract.mjs";
import { approvedRecipe, loadRecipe, stateDirFor, recipeRoot, readPassRecord, writePassRecord, deletePassRecord, reservePassGeneration, currentPassGeneration, writeBaselines, readBaselines, baselinesDigest } from "../environment.mjs";
import { runEnvironmentPreflight } from "../env-preflight.mjs";
import { create } from "../../machine/machine.mjs";
import { guardClass, refuse } from "../../machine/guards.mjs";
import {
  ATTESTERS, COMPARATOR_VERSION, DEFAULTS, DEFAULT_QA_SERVERS, EXECUTORS, FSYNC, GATE_ROLES, LEGACY_NOTE,
  LIGHT_GATE_MAX_LINES, NO_SPEC_WARNING, OPEN_TASK, SERVER_ROOT, buildContractObligations, buildEffortFor,
  defaultGateLanes, detectSetup, findSpec, gateRoster, parsePins, parsePlan, pathMissing, planRepos,
  propertyModelDir, propertySource, repoRelativeFile, resolves, sectionByPrefix, sections, sha256, specAcTexts,
  stakesLines, weakReportPredicates,
} from "./base.mjs";

export function installCreate(C) {
  const { tools, H } = C;
  // ---------- create_impl_run ----------

  // How test edits will be reviewed: TypeSafe when jevAvailability() says it can run, else the deterministic heuristic
  // (jev-integrity.mjs heuristicTestEditFlags). Read live, so a resumed run reports the key that exists now. The
  // warning rides the lint channel (`warnings`) so the operator sees it before the first lane runs.
  const testEditReview = () => ({ typesafe: jevAvailability(), fallback: "heuristic" });
  const typesafeWarnings = () => {
    const ts = jevAvailability();
    return ts.available ? [] : [`TypeSafe not configured: test edits get only the heuristic check (removed/loosened assertions, skips). To enable: ${ts.configure}`];
  };

  // which rules a run was created under: the stamp, or the legacy note; the claims that need no receipt
  const rulesView = (s) => ({
    ...(s.rules ? { rules: s.rules } : {}),
    ...(s.rules_note ? { rules_note: s.rules_note } : {}),
    ...(s.proof_reasons && Object.keys(s.proof_reasons).length ? { proof_reasons: s.proof_reasons } : {}),
    ...(s.preflight_verification ? { preflight_verification: s.preflight_verification } : {}),
  });

  const summary = (s, extra) => ({
    run_id: s.run_id,
    ...rulesView(s),
    ...(s.experiment ? { experiment: s.experiment, capture: s.capture_status ?? null } : {}),
    repo: C.multi(s) ? null : s.repo,
    slug: s.slug,
    integration_branch: C.multi(s) ? null : s.integration_branch,
    base_sha: C.multi(s) ? null : s.base_sha,
    ...(C.multi(s) ? { workspace: s.workspace, repos: Object.fromEntries(C.repoIds(s).map((id) => [id, { path: C.repoPath(s, id), base_sha: C.repoOf(s, id).base_sha, integration_branch: C.repoOf(s, id).integration_branch, setup_cmds: C.repoOf(s, id).setup_cmds }])) } : {}),
    caps: { wave_cap: s.wave_cap, lane_iter_cap: s.lane_iter_cap, max_lanes: s.max_lanes },
    executor: s.executor,
    attester: s.attester, routing: C.routingView(s),
    ...(s.auto !== undefined ? { auto: s.auto } : {}),
    visual_provider: s.visual_provider ?? null,
    visual_model: s.visual_model ?? null,
    wave: s.wave,
    tasks: s.tasks.map((t) => ({ id: t.id, title: t.title, plan_step: t.plan_step, status: t.status, depends_on: t.depends_on ?? [], ac_refs: t.ac_refs, local_checks: t.local_checks, attest_only: t.attest_only, ...(t.resolution ? { resolution: t.resolution } : {}) })),
    merge_checks: s.merge_checks,
    verification: s.verification,
    ...(s.skipped_verification ? { skipped_verification: s.skipped_verification } : {}), verification_obligations: C.verificationDispositions(s), // an old run's skipped bullets; a new run's obligations
    setup_cmds: C.multi(s) ? null : (s.setup_cmds ?? []),
    qa_mcp_servers: Object.keys(s.qa_mcp_servers ?? {}),
    gate_lanes: gateRoster(s).map((g) => `${g.lane}:${g.role}${g.effort ? `@${g.effort}` : ""}`),
    attester_effort: s.attester_effort ?? null, attester_model: s.attester_model ?? null,
    executor_model: s.executor_model ?? null,
    executor_advisor_model: s.executor_advisor_model ?? null,
    executor_effort: s.executor_effort ?? null,
    ...executorHighView(s),
    executor_timeout_sec: s.executor_timeout_sec ?? 1800, ...(s.executor_changes?.length ? { executor_changes: s.executor_changes } : {}),
    repro_handoff: s.repro_handoff !== false,
    repro_cite: s.repro_cite === true,
    protected_paths: s.protected_paths ?? [],
    test_paths: s.test_paths ?? [],
    warnings: [...(s.warnings ?? []), ...typesafeWarnings()],
    test_edit_review: testEditReview(),
    state_file: s.tracker_file,
    output_dir: C.od(s), // lanes/, waves/ and gate/ of this run
    replan_after: OR.replanAfterOf(s),
    unattended: s.unattended === true,
    ...(s.reachability_rules === true ? { reachability_rules: true } : {}),
    ...(s.monotonic_gate === true ? { monotonic_gate: true } : {}),
    plan_adherence: s.plan_adherence === true,
    ...holdPolicyFields(holdPolicyOf(s), s.hold_timeout_sec),
    ...extra,
  });

  // A resume takes the two settings that may change on an open run when the caller passed them; the rest of the
  // arguments are compared with the run's (and refused when they differ) by the caller.
  // A resume keeps the hold_policy the run has: a saved or passed value never changes a running build (set_hold_policy does).
  const holdPolicyResumeNote = (s, params) =>
    params.hold_policy !== undefined && (params.hold_policy !== holdPolicyOf(s) || (params.hold_timeout_sec ?? holdTimeoutOf(s)) !== holdTimeoutOf(s))
      ? { hold_policy_note: `hold_policy ${holdPolicyLabel(params.hold_policy, params.hold_timeout_sec)} was not applied: this run keeps ${holdPolicyLabel(holdPolicyOf(s), holdTimeoutOf(s))}; set_hold_policy changes it` }
      : {};

  // ---------- the model of high-tier executor work (executor_high, 1.41.0) ----------
  const executorHighSchema = () => ({
    executor_high_model: { type: ["string", "null"], description: "the model an executor iteration runs when live routing puts it in the high tier (same vendor as the executor); every other iteration keeps executor_model. Needs routing live to have any effect. null: none (default: the operator's saved one when the run's executor and model are the saved ones, else none)" },
    executor_high_effort: { type: "string", description: "effort for executor_high_model (default high); the executor_effort cap does not apply to it. Only with executor_high_model" },
  });
  // {model, effort} or null, refused when the vendor cannot run it. `saved` is used only when neither argument was passed.
  const executorHighOf = (params, executor, saved = null) => {
    const given = params.executor_high_model;
    if (given === undefined && params.executor_high_effort !== undefined) refuse("routing.high_effort_without_model", "executor_high_effort needs executor_high_model");
    if (given === null) {
      if (params.executor_high_effort !== undefined) refuse("routing.high_effort_without_model_resume", "executor_high_effort needs executor_high_model");
      return null;
    }
    const raw = given !== undefined ? { model: given, effort: params.executor_high_effort ?? "high" } : saved;
    if (!raw) return null;
    try {
      return checkExecutorHigh(raw, executor, "executor_high");
    } catch (err) {
      refuse("routing.high_effort_invalid", err.message);
    }
  };
  const executorHighView = (s) => (s.executor_high
    ? { executor_high: s.executor_high, ...(ROUTER.effectiveMode(s.routing).mode === "live" ? {} : { executor_high_note: "not used: high-tier work is only recognised with routing live" }) }
    : {});
  // a resume keeps the run's own value, as it keeps its hold_policy
  const executorHighResumeNote = (s, params) => {
    if (params.executor_high_model === undefined) return {};
    const asked = params.executor_high_model === null ? null : { model: params.executor_high_model, effort: params.executor_high_effort ?? "high" };
    return isDeepStrictEqual(asked, s.executor_high ?? null) ? {} : { executor_high_note: "executor_high_model was not applied: a resumed run keeps the one it was created with; set_run_executor changes it for new lanes" };
  };

  const resumeSettings = (s, params, replanAfter, unattended) => {
    if (params.replan_after !== undefined) s.replan_after = replanAfter;
    if (params.unattended !== undefined && s.unattended !== unattended) {
      s.unattended = unattended;
      H.pushEvent(s, `unattended authorization ${unattended ? "set" : "cleared"} (create_impl_run resume)`);
    }
  };

  const slugOf = (planPath) =>
    path
      .basename(planPath)
      .replace(/\.plan\.md$|\.md$/i, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "plan";
  // worktrees of an earlier run of the same plan still checked out in a repo
  const leftoversIn = (repo, slug) => {
    return C.git(repo, ["worktree", "list", "--porcelain", "-z"]).split("\0\0").flatMap((record) => {
      const fields = record.split("\0");
      const directory = fields.find((field) => field.startsWith("worktree "))?.slice(9);
      const branch = fields.find((field) => field.startsWith("branch "))?.slice(7);
      const prefix = `refs/heads/spec-ralph/${slug}-`;
      if (!directory || !branch?.startsWith(prefix)) return [];
      const owner = branch.slice(prefix.length).match(/^([a-f0-9]{8})\//)?.[1] ?? "unknown";
      const status = fs.existsSync(directory)
        ? C.git(directory, ["--no-optional-locks", "status", "--porcelain"], { allowFail: true })
        : null;
      const dirty = status === null ? "unknown" : Boolean(status);
      return [{ directory, owner, dirty }];
    });
  };

  function buildProblems(cfg, parsed, repos) {
    if (Array.isArray(parsed.warnings)) for (const w of weakReportPredicates(cfg.runtime)) if (!parsed.warnings.includes(w)) parsed.warnings.push(w);
    cfg.engineeringProfile = engineeringProfiles(cfg.planText, parsed.acs, parsed.tasks);
    const problems = [...cfg.engineeringProfile.problems, ...parsed.problems];
    if (cfg.proposalGate && cfg.discretionaryBudget > 0)
      problems.push("discretionary_wave_budget must be zero for new runs; authorize individual issues instead");
    for (const [alias, repo] of Object.entries(repos)) {
      try { C.requireDirty(repo, alias === "repo" && !parsed.repos ? null : alias); } catch (err) {
        if (!(err instanceof C.ToolError)) throw err;
        problems.push(err.message);
      }
      for (const { directory, owner, dirty } of leftoversIn(repo, slugOf(cfg.planPath))) {
        problems.push(`leftover spec-ralph worktree ${directory} (repo ${repo}, run ${owner}, dirty: ${dirty}); inspect before removing`);
      }
    }
    const baseTable = sections(cfg.planText)["research bases"];
    if (baseTable) {
      const bases = new Map(baseTable.flatMap((line) => {
        const row = /^\|\s*`?([\w.-]+)`?\s*\|[^|]+\|\s*`?([a-f0-9]{40}|[a-f0-9]{64})`?\s*\|\s*$/.exec(line.trim());
        if (row) return [[row[1], row[2]]];
        if (/^\s*\|/.test(line) && !/^\s*\|\s*Repo\s*\|\s*Ref\s*\|\s*Commit\s*\|\s*$/i.test(line) && !/^\s*\|(?:\s*:?-+:?\s*\|){3}\s*$/.test(line))
          problems.push(`invalid Research bases row (expected Repo | Ref | full commit SHA): ${line.trim()}`);
        return [];
      }));
      for (const [alias, repo] of Object.entries(repos)) {
        const name = alias;
        const base = bases.get(name);
        const head = C.git(repo, ["rev-parse", "HEAD"]);
        if (!base) problems.push(`research base SHA is missing for ${name}`);
        else if (base !== head) {
          const changed = C.git(repo, ["diff", "--name-only", "--no-renames", "-z", base, head, "--"], { allowFail: true });
          const files = changed?.split("\0").filter(Boolean) ?? [];
          // An approved plan can itself be tracked. Committing it must not require editing the SHA inside it again.
          const planFile = path.relative(repo, cfg.planPath).split(path.sep).join("/"); // git names paths with "/"
          const stem = planFile.replace(/(\.plan)?\.md$/i, "");
          // The spec and the plan review's <slug>.known-issues.md sit beside the plan and are committed with the approval.
          const dir = path.posix.dirname(planFile);
          const exempt = new Set([planFile, `${stem}.md`, `${stem}.known-issues.md`, path.posix.join(dir, `${slugOf(cfg.planPath)}.known-issues.md`)]);
          if (files.length && files.every((file) => exempt.has(file)) && files.includes(planFile)) continue;
          problems.push(`${name}: research base ${base} differs from build HEAD ${head}. Review affected plan steps and approve the updated plan.${files.length ? "\nChanged files:\n" + files.join("\n") : ""}`);
        }
      }
    }
    // property pins: every listed file must be there to place (the repo, else the model directory beside the plan) and a
    // bound one must match its digest, so the build starts from files seen working at plan time
    for (const a of parsed.acs) {
      for (const pin of (a.pins ?? []).filter((p) => p.property)) {
        const repoDir = parsed.repos ? repos[a.repo] : repos.repo;
        if (!repoDir) continue;
        for (const f of pin.property.files) {
          // a lane starts from a commit: the repo copy that counts is the one at HEAD, else the model directory's
          // (a regular blob only: a symlink entry, mode 120000, is not the file)
          const mode = spawnSync("git", ["-C", repoDir, "ls-tree", "HEAD", "--", f.path], { encoding: "utf8" }).stdout?.split(/\s/)[0];
          if (mode && !/^100(?:644|755)$/.test(mode)) {
            problems.push(`${pin.id}: property file ${f.path} is committed at HEAD as mode ${mode} (a symlink or not a regular file): placement never replaces what the lane already has, so commit the approved file or remove the entry`);
            continue;
          }
          const committed = mode ? spawnSync("git", ["-C", repoDir, "show", `HEAD:${f.path}`], { maxBuffer: 64 * 1024 * 1024 }) : { status: 1 };
          const src = committed.status === 0 ? `${repoDir} HEAD:${f.path}` : propertySource(cfg.planPath, parsed.repos ? a.repo : null, f.path);
          let buf = committed.status === 0 ? committed.stdout : null;
          if (!buf) try { buf = fs.lstatSync(src).isSymbolicLink() ? null : fs.readFileSync(src); } catch {}
          if (!buf) problems.push(`${pin.id}: property file ${f.path} is in neither the repo's HEAD nor ${propertyModelDir(cfg.planPath)} (as a regular file)`);
          else if (f.sha256 && sha256(buf) !== f.sha256) problems.push(`${pin.id}: property file ${src} does not match its digest in the plan (sha256 ${sha256(buf).slice(0, 12)}, plan ${f.sha256.slice(0, 12)}): rerun the runner and record the digest, or restore the approved file`);
        }
      }
    }
    const rules2 = !H.legacyRules?.();
    const all = [
      ...problems,
      ...runtimeProblems(cfg.runtime, cfg.requireRuntimeCoverage || rules2, parsed, rules2 && isObject(cfg.unprovable) ? cfg.unprovable : null, rules2, cfg.claimCheckCeiling, rules2),
      ...(rules2 ? newRulesProblems(cfg, parsed, repos) : []),
    ];
    // PD-4: with nothing else wrong, a build starts only after a preflight that passed for this recipe, base commit, path_env
    // and set of repos (the dry run itself does not count a missing pass record as a problem)
    if (rules2 && !cfg.preflight && !all.length) all.push(...passProblems(cfg, parsed, repos));
    return all;
  }

  function passProblems(cfg, parsed, repos) {
    const stateDir = stateDirFor(process.env);
    const set = [...new Set(Object.values(repos).map(String))].sort();
    const problems = [];
    for (const [alias, repo] of Object.entries(repos)) {
      const label = alias === "repo" && !parsed.repos ? repo : `repo ${alias} (${repo})`;
      const pass = readPassRecord(stateDir, repo);
      const head = C.git(repo, ["rev-parse", "--verify", "HEAD"], { allowFail: true });
      // the record's token must still be the repo's current one: a newer preflight or a creation replaced it otherwise (PD-1)
      const current = currentPassGeneration(stateDir, repo);
      const recorded = pass?.verification_policy ?? (pass?.verification_digest ? "probe" : "bypass");
      if (pass && current && pass.generation === current && recorded !== passPolicy(cfg)) {
        problems.push(`${label}: verification policy differs from the preflight pass (preflight: ${recorded}, create: ${passPolicy(cfg)}); run preflight_impl_run with the same preflight_verification first`);
        continue;
      }
      if (!(pass && current && pass.generation === current && pass.recipe_sha256 === recipeOf(repo).sha256 && pass.base_commit === head && pass.path_env === cfg.pathEnv && isDeepStrictEqual(pass.repos, set) && (!bindPreflightChecks(cfg) || pass.verification_digest === verificationDigest(cfg, parsed, cfg.preflightVerification ? baselinesDigest(stateDir, repo) : null))))
        problems.push(`${label}: no preflight pass matches the current recipe, base commit, path_env and set of repos; run preflight_impl_run with the same arguments first`);
    }
    return problems;
  }

  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

  // Preflight policy: a new-rules build probes its Verification commands unless the operator states why not; an
  // older-rules run probes only when asked. -> {preflightVerification, preflightBypassReason}
  function preflightPolicy(params) {
    const reason = params.preflight_bypass_reason;
    if (reason !== undefined && (typeof reason !== "string" || !reason.trim())) refuse("preflight.bypass_reason_empty", "preflight_bypass_reason must be a non-empty string");
    if (params.preflight_verification !== undefined && typeof params.preflight_verification !== "boolean") refuse("preflight.flag_not_boolean", "preflight_verification must be a boolean");
    if (reason !== undefined && params.preflight_verification !== false) refuse("preflight.bypass_reason_unused", "preflight_bypass_reason applies only when preflight_verification is false");
    if (H.legacyRules?.()) return { preflightVerification: params.preflight_verification === true, preflightBypassReason: null };
    if (params.preflight_verification === false && reason === undefined) refuse("preflight.bypass_reason_missing", "preflight_bypass_reason is required to bypass verification probing");
    return { preflightVerification: params.preflight_verification !== false, preflightBypassReason: reason?.trim() ?? null };
  }
  const preflightChecks = (cfg) => [
    ...Object.entries(cfg.runtime?.checks ?? {}),
    ...Object.entries(cfg.runtime?.manual_checks ?? {}),
  ];
  const bindPreflightChecks = (cfg) => cfg.preflightVerification ||
    preflightChecks(cfg).some(([, check]) => check.prerequisites !== undefined);

  const passPolicy = (cfg) => (cfg.preflightVerification ? "probe" : "bypass");
  const approveCommand = (repo) => `node ${H.shq(path.join(SERVER_ROOT, "bin", "approve-environment.mjs"))} ${H.shq(repo)}`;
  const importCommand = (repo) => `node ${H.shq(path.join(SERVER_ROOT, "bin", "import-environment.mjs"))} ${H.shq(repo)}`;
  // the refusal for a repo with no recipe file: the import (which lists candidates) or a new recipe, never the approval command
  const missingRecipeText = (lead, detail, repo) =>
    `${lead} (${detail}). Import one from another checkout of this repository with: ${importCommand(repo)} (it lists candidates; add --from <path>), or create one with /spec-environment ${repo}`;
  // the approved recipe of a repo, read where the approval command writes it (the launcher's state directory rule)
  const recipeOf = (repo) => approvedRecipe(stateDirFor(process.env), repo);

  // A new-rules build has no property pins: a pin marked [property: ...], a "## Property files" section, or a check
  // command (criterion, pin or Verification) that names the checker runner tlc-check.sh is refused, and the message names
  // the spec-guard stage. The decision reads the commands the build would run, never prose; what a project's own commands run
  // inside the project is the project's business (a command's body is not inspected).
  function propertyPlanProblems(planText, parsed, runtime = null) {
    const secs = sections(planText);
    const found = [];
    const pinLines = sectionByPrefix(secs, (k) => /^pins\b/.test(k)) ?? [];
    // a property pin is one the pin parser marks: the marker directly after the pin id, of any kind. A marker inside a pin's
    // description is prose and never counts.
    if (parsePins(pinLines).marked.length || (parsed.pins ?? []).some((p) => p.property)) found.push("a pin marked [property: ...]");
    if (Object.keys(secs).some((k) => /^property files\b/.test(k))) found.push('a "## Property files" section');
    // only the commands the build would run are read, never plan text: the check picked for each criterion (parsed.acs[].check.cmd),
    // the commands picked from the Verification section (parsed.verification[].cmd; a manual bullet supplies none), and the
    // commands the request supplies in runtime.checks (the argv of the check of a criterion, pin, Verification entry or step).
    // A criterion's prose, a pin line, a manual bullet, a description and a comment are never read.
    const cmds = [
      ...(parsed.acs ?? []).map((a) => a.check?.cmd),
      ...(parsed.verification ?? []).map((v) => v.cmd),
      ...Object.values(isObject(runtime?.checks) ? runtime.checks : {}).flatMap((d) => (Array.isArray(d?.argv) ? [d.argv.join(" "), ...d.argv] : [])),
    ];
    // Drops the top-level shell comments of a command: a `#` outside single quotes, double quotes and backslash escapes that
    // starts a word (at the start, or after a space, tab, newline, `;`, `&`, `|` or `(`: the shell splits words on those only,
    // never on a nonbreaking or other Unicode space, which JavaScript's \s would count) runs to the end of its line. It does not handle
    // anything else (here-documents, `$(...)`, backticks, `${#x}`-style expansions are not parsed). Text inside quotes is never
    // scanned for comments, so `sh -c '... tlc-check.sh ...'` is still refused, also with the name after a `#` inside the quoted
    // script: that over-refusal is by design, the message tells the author what to remove.
    const stripShellComments = (c) => {
      let out = "";
      let quote = null;
      let boundary = true; // the previous character ended a word (or none yet): a `#` here starts a comment
      for (let i = 0; i < c.length; i++) {
        const ch = c[i];
        if (quote === "'") { if (ch === "'") quote = null; }
        else if (ch === "\\") { out += ch + (c[i + 1] ?? ""); i++; boundary = false; continue; } // the escaped character is part of the word
        else if (quote === '"') { if (ch === '"') quote = null; }
        else if (ch === "'" || ch === '"') quote = ch;
        else if (ch === "#" && boundary) {
          while (i < c.length && c[i] !== "\n") i++;
          if (i < c.length) out += "\n";
          boundary = true;
          continue;
        }
        out += ch;
        boundary = !quote && /[ \t\n;&|(]/.test(ch);
      }
      return out;
    };
    // the script is a word of the command (`sh dir/tlc-check.sh x`, `./tlc-check.sh`, `sh -c '... tlc-check.sh ...'`)
    const runsRunner = (c) => /(^|[ \t\n'"`;&|()<>=/])tlc-check\.sh(?=$|[ \t\n'"`;&|()<>])/.test(stripShellComments(String(c ?? "")));
    if (cmds.some(runsRunner)) found.push("a check command that runs the checker runner tlc-check.sh");
    return found.length ? [`the plan has ${found.join(", ")}: a new build has no property pins (the spec-guard stage checks properties, not this build); remove it from the plan or move it to spec-guard`] : [];
  }

  // The creation gate of a new-rules build. Each refusal is a problem, so a dry run lists them together. Never called for a
  // resume (an open run is returned as it is, whatever its rules) or for a legacy-rules build (test code only).
  function newRulesProblems(cfg, parsed, repos) {
    const problems = [];
    if (!cfg.runtime) problems.push("`runtime` is missing: a new build needs runtime.checks or runtime.manual_checks for every acceptance criterion, pin, Verification command and plan step with no check of its own (no criterion maps to it, or only a criterion several steps deliver does), or an `unprovable` reason for it");
    else {
      if (cfg.runtime.recipe !== undefined) problems.push("runtime.recipe is not accepted: the approved environment recipe is the only source of the deployment");
      if (cfg.runtime.compose_file !== undefined) problems.push("runtime.compose_file is not accepted: the approved environment recipe is the only source of the deployment");
    }
    if (cfg.setupCmdsGiven) problems.push("setup_cmds is not accepted: setup commands come from the approved environment recipe");
    problems.push(...propertyPlanProblems(cfg.planText, parsed, cfg.runtime));
    const spec = findSpec(cfg.planPath, cfg.planText);
    if (spec) {
      const parsedSpec = parseSpecContracts(spec.text);
      for (const ac of parsedSpec.missing) problems.push(`${ac} has no contract block in ${spec.path}`);
      for (const problem of parsedSpec.problems) problems.push(problem);
      for (const problem of parseSpecAssumptions(spec.text).problems) problems.push(`assumptions block in ${spec.path}: ${problem}`);
      const cov = contractCoverage(parsedSpec.contracts, contractPinLines(cfg.planText));
      for (const u of cov.unmapped) problems.push(`contract obligation ${u.id} is not discharged by any pin (${u.disposition})`);
      for (const u of cov.unknown) problems.push(`pin ${u.pin} cites unknown contract clause ${u.cite}`);
    }
    if (cfg.unprovable !== undefined) {
      if (!isObject(cfg.unprovable)) problems.push("unprovable must map claim ids to reasons");
      else {
        const required = new Set(requiredClaims(parsed, true));
        for (const [claim, reason] of Object.entries(cfg.unprovable)) {
          if (!required.has(claim)) problems.push(`unprovable[${claim}] is not a claim of this plan (claims: ${[...required].join(", ") || "none"})`);
          if (typeof reason !== "string" || !reason.trim()) problems.push(`unprovable[${claim}] needs a reason`);
          if (cfg.runtime && (Object.hasOwn(cfg.runtime.checks ?? {}, claim) || Object.hasOwn(cfg.runtime.manual_checks ?? {}, claim)))
            problems.push(`${claim} has both a runtime check and an unprovable reason; keep one`);
        }
      }
    }
    for (const [alias, repo] of Object.entries(repos)) {
      const label = alias === "repo" && !parsed.repos ? repo : `repo ${alias} (${repo})`;
      const approved = recipeOf(repo);
      if (!approved.approved && approved.reason === "no-file") {
        problems.push(`${label}: ${missingRecipeText("the environment recipe is missing", approved.detail, repo)}`);
        continue;
      }
      if (!approved.approved) {
        problems.push(`${label}: the environment recipe is not approved (${approved.detail}). The operator approves it with: ${approveCommand(repo)}`);
        continue;
      }
      const branch = approved.recipe.base_branch;
      const tip = C.git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], { allowFail: true });
      const head = C.git(repo, ["rev-parse", "--verify", "HEAD"], { allowFail: true });
      if (!tip) problems.push(`${label}: the recipe's base_branch ${branch} is not a branch of the repo`);
      else if (tip !== head) problems.push(`${label}: the checked-out commit ${head} is not the tip of ${branch} (${tip}); check out ${branch} at its tip, then start the build`);
    }
    return problems;
  }

  // The container baselines the preflight captured, copied into the run at creation: every later container check reads
  // this copy, never the preflight's file, which a later preflight may overwrite. Each repo's file holds the records of
  // every repo of the request, so a workspace keeps one record per claim and base commit.
  const preflightBaselines = (repos) => {
    const stateDir = stateDirFor(process.env);
    const records = new Map();
    for (const repo of Object.values(repos))
      for (const record of readBaselines(stateDir, repo) ?? []) records.set(`${record.claim}\0${record.base_commit}`, record);
    return [...records.values()];
  };
  // what a new build stores about its rules: the stamp, the stated reasons, and each repo's recipe hash; setup commands come from the recipe
  const rulesFields = (cfg, repos, runId) => {
    if (H.legacyRules?.()) return { rules_note: LEGACY_NOTE };
    const containerBaselines = cfg.preflightVerification ? preflightBaselines(repos) : null;
    if (containerBaselines) H.runtimeStore.adoptPreflightCaptures(runId, containerBaselines);
    return {
      rules: 2,
      task_claims: 1, // see requiredClaims: a run created before the stamp resumes under the rule it was created with
      proof_reasons: isObject(cfg.unprovable) ? { ...cfg.unprovable } : {},
      preflight_verification: cfg.preflightVerification ? { policy: "qualified" } : { policy: "bypassed", reason: cfg.preflightBypassReason },
      ...(containerBaselines ? { verification_baseline_container: containerBaselines } : {}),
      environment: Object.fromEntries(Object.entries(repos).map(([alias, repo]) => [alias, recipeOf(repo).sha256])),
    };
  };
  const setupFromRecipe = (repo) => recipeOf(repo).recipe?.setup_cmds ?? [];
  // the recipe's secret files of a repo, as the canonical list environment.mjs makes (a legacy-rules build has none)
  const secretFromRecipe = (repo) => (H.legacyRules?.() ? [] : loadRecipe(repo).secret_files);

  // PD-4, PD-1: the pass records of the repos of a request. Every new-rules preflight reserves a new generation of each repo
  // before it does anything else (that deletes the record), and a successful creation reserves another (one pass, one build;
  // a preflight still running on the repo can no longer write a record).
  const requestRepos = (params) => {
    try {
      if (typeof params.repo === "string") {
        const top = C.git(C.abs(params.repo, "repo"), ["rev-parse", "--show-toplevel"], { allowFail: true });
        return [fs.realpathSync(top ?? C.abs(params.repo, "repo"))];
      }
      if (typeof params.workspace === "string") {
        const root = WS.findWorkspace(C.abs(params.workspace, "workspace"));
        const all = WS.workspaceRepos(root);
        let wanted = Object.keys(all);
        try {
          const declared = planRepos(fs.readFileSync(C.abs(params.plan_path, "plan_path"), "utf8"));
          if (declared && !declared.problems.length) wanted = declared.aliases.filter((a) => Object.hasOwn(all, a));
        } catch { /* an unreadable plan: every repo of the workspace */ }
        return wanted.map((a) => all[a]);
      }
    } catch { /* a request that names no repo has no record to delete */ }
    return [];
  };
  // -> { [recipe root of the repo]: the token reserved for it }; a repo whose reservation failed has no token, and a preflight
  // with no token writes no record
  const reserveGenerations = (repos) => {
    const tokens = {};
    for (const repo of repos) {
      try { tokens[recipeRoot(repo)] = reservePassGeneration(stateDirFor(process.env), repo); } catch { /* no token: nothing authorizes a build from this repo */ }
    }
    return tokens;
  };
  // after a successful creation: a new generation replaces the consumed pass; when reserving fails the record is deleted instead
  const supersedePassRecords = (repos) => {
    for (const repo of repos) {
      try {
        reservePassGeneration(stateDirFor(process.env), repo);
      } catch {
        try { deletePassRecord(stateDirFor(process.env), repo); } catch { /* nothing to delete */ }
      }
    }
  };

  // The preflight's environment checks (PD-4, PD-10), run when a new-rules request has no build problem. A full pass writes
  // the pass record of every repo, for this recipe hash, base commit, path_env and set of repos.
  // The digest a pass record and a creation compare: the plan, its Verification obligations and what covers each one, and
  // the baselines file that preflight wrote (its sha256, null when there is none).
  const verificationDigest = (cfg, parsed, baselines) => sha256(JSON.stringify({
    plan: cfg.planSha, commands: parsed.verification, obligations: parsed.verificationObligations ?? [], checks: cfg.runtime?.checks,
    manual: cfg.runtime?.manual_checks ?? null, reasons: isObject(cfg.unprovable) ? cfg.unprovable : null,
    hostTimeout: cfg.checkTimeout, claimCeiling: cfg.claimCheckCeiling, baselines: baselines ?? null,
  }));

  // The repo alias a Verification command runs in: the `[alias]` of a workspace bullet, else the run's single repo.
  const commandAlias = (cmd, repos) => /^SR_REPO=(\S+) /.exec(cmd)?.[1] ?? Object.keys(repos)[0];

  // What preflight is sent for each Verification obligation (Preflight policy): its state, waiting_on and reason, the
  // runtime check that probes it, what else covers it, and the named paths missing at the base.
  function preflightObligations(cfg, repos, parsed) {
    const definitions = cfg.runtime?.checks ?? {};
    const manual = cfg.runtime?.manual_checks ?? {};
    const reasons = isObject(cfg.unprovable) ? cfg.unprovable : {};
    const obligations = parsed.verificationObligations ?? parsed.verification.map(({ cmd }) => ({ cmd, claim: Orb.commandClaim(cmd), state: "active", waiting_on: [], named_paths: [] }));
    return obligations.map((o) => {
      const dir = repos[commandAlias(o.cmd, repos)];
      const head = dir ? C.git(dir, ["rev-parse", "--verify", "HEAD"], { allowFail: true }) : null;
      const covered = Object.hasOwn(manual, o.claim) ? "manual" : Object.hasOwn(reasons, o.claim) ? "reason" : null;
      return {
        cmd: o.cmd, claim: o.claim, state: o.state, waiting_on: o.waiting_on ?? [], ...(o.reason ? { reason: o.reason } : {}),
        definition: definitions[o.claim], covered,
        missing_paths: o.state === "deferred" ? (o.named_paths ?? []).filter((p) => pathMissing(dir, head, p)) : [],
      };
    });
  }

  // One baseline record per active claim the preflight probe captured red on the base (Context, Baselines).
  function baselineRecords(environment, obligations, repos, base) {
    const active = new Set(obligations.filter((o) => o.state === "active").map((o) => o.claim));
    const records = [];
    for (const row of environment) {
      if (row.kind !== "verification" || row.disposition !== "baseline-captured" || !active.has(row.claim)) continue;
      const fields = {
        claim: row.claim, base_commit: base[commandAlias(row.item, repos)] ?? null, sigs: row.sigs ?? [], capped: !!row.capped,
        truncated: !!row.truncated, environment: row.environment ?? null, comparator: row.comparator ?? COMPARATOR_VERSION,
      };
      records.push({ ...fields, digest: Orb.baselineDigest(fields) });
    }
    return records;
  }

  async function environmentChecks(cfg, repos, workspaceRoot, parsed) {
    const stateDir = stateDirFor(process.env);
    // Direct launches keep deployment state with the run index and recipe approvals in the CLI state directory.
    const verification = cfg.preflightVerification ? preflightObligations(cfg, repos, parsed) : [];
    const result = await runEnvironmentPreflight({
      repos, pathEnv: cfg.pathEnv, stateDir, deploymentStateDir: H.stateDir, workspaceRoot, verification,
      claimCeiling: cfg.claimCheckCeiling, runtimeChecks: preflightChecks(cfg),
    });
    const environment = [...result.environment];
    if (Array.isArray(parsed?.warnings)) for (const w of result.warnings ?? []) if (!parsed.warnings.includes(w)) parsed.warnings.push(w);
    if (result.ok) {
      // a recipe re-approved or a branch moved while the checks ran: what passed is not what a build would start from
      const moved = Object.entries(repos).filter(([alias, repo]) => approvedRecipe(stateDir, repo).sha256 !== result.recipes[alias] || C.git(repo, ["rev-parse", "--verify", "HEAD"], { allowFail: true }) !== result.base[alias]);
      if (moved.length) environment.push({ kind: "recipe", item: moved.map(([alias]) => alias).join(", "), ok: false, detail: "the recipe or the base commit changed while the preflight ran; run it again" });
      else {
        // each record is written only while the generation this preflight reserved is still current; one superseded repo
        // leaves no record of this call, for any repo
        const written = [];
        const replaced = [];
        for (const [alias, repo] of Object.entries(repos)) {
          const generation = cfg.generations?.[recipeRoot(repo)];
          let record = null;
          try {
            const baselines = cfg.preflightVerification ? writeBaselines(stateDir, repo, baselineRecords(result.environment, verification, repos, result.base)) : null;
            record = writePassRecord(stateDir, repo, { recipe_sha256: result.recipes[alias], base_commit: result.base[alias], path_env: cfg.pathEnv, repos: Object.values(repos), verification_policy: passPolicy(cfg), ...(bindPreflightChecks(cfg) ? { verification_digest: verificationDigest(cfg, parsed, baselines), baselines_digest: baselines } : {}) }, generation);
          } catch { /* a record that cannot be written is no pass */ }
          if (record) written.push({ repo, generation });
          else replaced.push(alias);
        }
        if (replaced.length) {
          for (const w of written) try { deletePassRecord(stateDir, w.repo, w.generation); } catch { /* nothing to delete */ }
          environment.push({ kind: "preflight", item: replaced.join(", "), ok: false, detail: "a newer preflight or a build creation replaced this one; run it again" });
        }
      }
    }
    return { ready: environment.every((e) => e.ok), environment, timings: result.timings, ...(result.deployment ? { deployment: result.deployment } : {}) };
  }

  // the secret files of a repo of a new-rules run: what the run was created with and what the recipe names now, both
  // canonical (a recipe edited later cannot bring a name out of an exclusion)
  const secretFilesOf = (s, id = C.SOLO) => {
    if (s.rules !== 2) return [];
    let current = [];
    try { current = loadRecipe(C.repoPath(s, id)).secret_files; } catch { /* a recipe that cannot be read names none */ }
    return [...new Set([...(C.repoOf(s, id).secret_files ?? []), ...current])];
  };

  // every claim a build must prove (PD-6): each acceptance criterion, pin and Verification command, and each plan step with no check of its own
  // taskClaims (runs stamped task_claims: 1): a lane records a receipt named after its task when the task has no check of its
  // own, whether or not a criterion names its step, so each open plan task with no local check is a claim. Before the rule only
  // a step no criterion names was one; a step covered by a multi-step criterion could pass creation and never be recorded.
  // The merge and `complete` keep asking for the receipts of unchecked steps (uncheckedPlanSteps): the claim is the lane's.
  const requiredClaims = (parsed, taskClaims = false) => [...new Set([
    ...Orb.runtimeClaims(parsed.acs, [...parsed.acs, ...parsed.verification]), ...(parsed.verificationObligations ?? []).map((o) => o.claim), // whatever its state
    ...parsed.tasks.filter((t) => t.source === "plan" && (taskClaims
      ? OPEN_TASK.has(t.status ?? "pending") && !(t.local_checks ?? []).length
      : !parsed.acs.some((a) => a.steps.includes(Number(t.plan_step))))).map((t) => t.id),
  ])];

  function runtimeProblems(runtime, requireCoverage, parsed, reasons = null, strict = false, ceiling, taskClaims = false) {
    const problems = [];
    if (!runtime && parsed.manualVerification.length) problems.push("manual Verification claims require a runtime receipt procedure");
    if (runtime) {
      const checks = runtime.checks ?? {};
      for (const pin of parsed.acs.flatMap((ac) => ac.pins ?? []).filter((p) => p.property)) {
        const def = checks[pin.id];
        if (def && def.expected !== `${pin.id}: holds`) problems.push(`runtime.checks[${pin.id}]: a property pin's runtime check must expect exactly "${pin.id}: holds" (got ${JSON.stringify(def.expected ?? null)})`);
      }
      const manual = runtime.manual_checks ?? {};
      if (!manual || typeof manual !== "object" || Array.isArray(manual)) problems.push("runtime.manual_checks must map claims to procedures");
      for (const [claim, definition] of Object.entries(checks)) {
        const problem = Orb.claimCheckProblem({ ...definition, claim, verdict: "verified" }, ceiling);
        if (problem) problems.push(`runtime.checks[${claim}]: ${problem}`);
      }
      for (const id of parsed.manualVerification) {
        if (!Object.hasOwn(manual, id)) problems.push(`runtime.manual_checks[${id}] needs a receipt procedure`);
        if (Object.hasOwn(checks, id)) problems.push(`${id} is declared manual and cannot have an automatic check`);
      }
      for (const [claim, procedure] of Object.entries(manual)) {
        if (typeof procedure === "string" && procedure.trim()) continue;
        const validPhase = procedure?.phase === "final" || procedure?.phase === "each_merge";
        const problem = validPhase ? Orb.claimCheckProblem({ ...procedure, claim }, ceiling) : "a receipt procedure with phase final or each_merge is required";
        if (problem) problems.push(`runtime.manual_checks[${claim}]: ${problem}`);
        if (procedure?.phase === "final" && !procedure.artifact_path) problems.push(`runtime.manual_checks[${claim}]: the final artifact path is required`);
        if (Object.hasOwn(checks, claim)) problems.push(`${claim} cannot have both manual and automatic check definitions`);
      }
    }
    // a new-rules build names every uncovered claim even when `runtime` is missing (strict), so the list is complete
    if (requireCoverage && (runtime || strict)) {
      const checks = runtime?.checks ?? {};
      const manual = runtime?.manual_checks ?? {};
      for (const bullet of parsed.skippedVerification ?? []) if (bullet.includes("`")) problems.push(`Verification command is not runnable on path_env: ${bullet}`); // an old run's
      const runnable = new Set(parsed.verification.map(({ cmd }) => cmd)); // parsePlan lists every active obligation (P-17.2): this refuses only a stored list that lost one; a deferred or blocked one waits
      for (const o of parsed.verificationObligations ?? []) if (o.state === "active" && !runnable.has(o.cmd)) problems.push(`Verification command is not runnable on path_env: ${o.bullet}`);
      const commands = new Map([...(parsed.verificationObligations ?? []), ...parsed.verification].map(({ cmd }) => [Orb.commandClaim(cmd), cmd]));
      const taskIds = new Set(parsed.tasks.map((t) => t.id));
      for (const claim of requiredClaims(parsed, taskClaims)) {
        if (!Object.hasOwn(checks, claim) && !Object.hasOwn(manual, claim) && !(reasons && Object.hasOwn(reasons, claim)))
          problems.push(`runtime check missing for ${claim}${commands.has(claim) ? " (" + commands.get(claim) + ")" : taskClaims && taskIds.has(claim) ? " (a task with no check of its own: its lane records a receipt for it; give runtime.checks, runtime.manual_checks or unprovable for " + claim + ")" : ""}`);
      }
    }
    return problems;
  }

  function contractCreationFields(cfg, parsed, repos) {
    const spec = findSpec(cfg.planPath, cfg.planText);
    if (!spec) {
      return {
        contract: null,
        contract_warning: NO_SPEC_WARNING,
        contract_obligations: [],
        protectedPaths: [...parsed.protectedPaths],
        tasks: parsed.tasks,
      };
    }
    const parsedSpec = parseSpecContracts(spec.text);
    const hasValidContracts = parsedSpec.missing.length === 0 && parsedSpec.problems.length === 0;
    if (H.legacyRules?.() && (!hasValidContracts || Object.keys(parsedSpec.contracts).length === 0)) {
      return {
        contract: null,
        contract_obligations: [],
        protectedPaths: [...parsed.protectedPaths],
        tasks: parsed.tasks,
      };
    }
    const { assumptions } = parseSpecAssumptions(spec.text);
    const contract = {
      spec_path: spec.path,
      sha256: contractSha256(parsedSpec.contracts),
      snapshot: parsedSpec.contracts,
      assumptions,
      assumptions_sha256: assumptionsSha256(assumptions),
    };
    const contract_obligations = buildContractObligations(parsedSpec.contracts, {
      tasks: parsed.tasks,
      mergeChecks: parsed.mergeChecks,
      pins: parsed.pins,
      runtime: cfg.runtime,
      referenceOracles: parsed.referenceOracles,
    });
    const protectedPaths = [...parsed.protectedPaths];
    const isWs = Boolean(parsed.repos);
    for (const [alias, repoDir] of Object.entries(repos)) {
      const rel = repoRelativeFile(spec.path, repoDir);
      if (!rel) continue;
      const entry = isWs ? `${alias}:${rel}` : rel;
      if (!protectedPaths.includes(entry)) protectedPaths.push(entry);
    }
    return {
      contract,
      contract_obligations,
      protectedPaths,
      tasks: parsed.tasks,
    };
  }

  function checkBuild(cfg, parsed, repos) {
    if (sha256(fs.readFileSync(cfg.planPath, "utf8")) !== cfg.planSha) refuse("create.plan_changed_during_check", "plan changed during creation; rerun preflight");
    const problems = buildProblems(cfg, parsed, repos);
    if (problems.length) refuse("create.preflight_failed", `build preflight failed:\n- ${problems.join("\n- ")}`);
    cfg.qualified = cfg.planSha;
  }
  // The fields every new run starts with, whatever it changes.
  const runFields = (cfg, extra) => ({
    kind: "implement",
    handover: 1, // closed tasks hold nothing: closeTask hands their obligations over (see normalise())
    seq: 0,
    changes: [],
    name: `spec-ralph ${extra.slug}`,
    mode: "implement",
    created_at: H.nowIso(),
    status: create("run", "created", { qualified: cfg.qualified, plan_sha256: cfg.planSha }),
    outcome: null,
    server_version: H.SERVER_VERSION,
    tracker_format: H.TRACKER_FORMAT,
    ...(cfg.experiment ? { experiment: cfg.experiment } : {}),
    plan_path: cfg.planPath,
    plan_sha256: cfg.planSha,
    path_env: cfg.pathEnv,
    wave_cap: cfg.waveCap,
    lane_iter_cap: cfg.laneIterCap,
    max_lanes: cfg.maxLanes,
    replan_after: cfg.replanAfter,
    unattended: cfg.unattended,
    ...(cfg.reachabilityRules ? { reachability_rules: true } : {}),
    ...(cfg.monotonicGate ? { monotonic_gate: true } : {}),
    ...(cfg.planAdherence ? { plan_adherence: true } : {}),
    ...(cfg.holdPolicy !== "ask" ? { ...holdPolicyFields(cfg.holdPolicy, cfg.holdTimeoutSec), hold_policy_note: { at: H.nowIso(), set: cfg.holdPolicy, by: "create_impl_run", reason: null } } : {}),
    light_gate_max_lines: cfg.lightGateMax,
    plan_defects: [],
    ...(cfg.engineeringProfile?.profile ? { engineering_profile: cfg.engineeringProfile.profile } : {}),
    ...(Object.keys(cfg.engineeringProfile?.tasksById ?? {}).length ? { engineering_task_profiles: cfg.engineeringProfile.tasksById } : {}),
    review_policy: cfg.reviewPolicy,
    review_boundary_interval: cfg.reviewBoundary,
    review_contract_version: cfg.reviewContract,
    ...(cfg.runtime ? { runtime: cfg.runtime } : {}),
    executor: cfg.executor,
    attester: cfg.attester,
    attester_effort: cfg.attesterEffort ?? null, ...C.routingFields(cfg),
    executor_model: cfg.executorModel ?? null,
    executor_advisor_model: cfg.executorAdvisorModel ?? null,
    executor_effort: cfg.executorEffort ?? null,
    ...(cfg.executorHigh ? { executor_high: cfg.executorHigh } : {}),
    executor_timeout_sec: cfg.executorTimeout,
    check_timeout_sec: cfg.checkTimeout,
    claim_check_ceiling_sec: cfg.claimCheckCeiling,
    discretionary_wave_budget: cfg.discretionaryBudget,
    ...(cfg.modelDefaults ? { model_defaults: cfg.modelDefaults } : {}),
    ...(cfg.executorGuidance !== "off" && cfg.executorGuidance ? { executor_guidance: cfg.executorGuidance } : {}),
    repro_handoff: cfg.reproHandoff !== false,
    repro_container: { on: false, service: null, reason: "workspace build" },
    // runs created before citations existed have no repro_cite: every block is kept, as before
    repro_cite: cfg.reproCite === true,
    stakes: cfg.reproCite === true ? stakesLines(cfg.planText) : [],
    gate_run_id: null,
    wave: 0,
    cycle: 0,
    lane_seq: 0,
    qa_mcp_servers: cfg.qaServers,
    gate_lanes: cfg.gateLanes,
    waves: [],
    lanes: [],
    revision: 0,
    events: [],
    ...extra,
  });
  const writeNewTracker = (file, s) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    EXP.prepareCapture(s);
    const fd = fs.openSync(file, "wx");
    try {
      fs.writeFileSync(fd, JSON.stringify(s, null, 2) + "\n");
      if (FSYNC) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  };

  // ---------- workspace runs ----------
  // A workspace run's entry in <workspace>/.spec-ralph/state.json: written at create, resume, every recorded merge
  // and close, so spec-flow reads where a build stands without asking each repo. Closing releases its repos.
  function syncWorkspace(s) {
    if (!C.multi(s)) return;
    try {
      WS.updateState(s.workspace, (st) => {
        st.builds[s.run_id] = {
          slug: s.slug,
          plan_path: s.plan_path,
          tracker: s.tracker_file,
          status: s.status,
          outcome: s.outcome ?? null,
          wave: s.wave,
          created_at: s.created_at,
          ...(s.closed_at ? { closed_at: s.closed_at } : {}),
          report: s.status === "closed" ? C.sr(s, "report.md") : null,
          repos: Object.fromEntries(
            C.repoIds(s).map((id) => {
              const r = C.repoOf(s, id);
              return [id, { path: r.path, integration_branch: r.integration_branch, base_sha: r.base_sha, head: s.final_heads?.[id] ?? s.integration_heads?.[id] ?? r.base_sha }];
            }),
          ),
        };
        for (const id of C.repoIds(s)) {
          const c = st.claims[id];
          if (s.status === "open") st.claims[id] = { run_id: s.run_id, slug: s.slug, tracker: s.tracker_file, path: C.repoPath(s, id), at: c?.run_id === s.run_id ? c.at : new Date().toISOString() };
          else if (c?.run_id === s.run_id) delete st.claims[id];
        }
      });
    } catch (err) {
      // the index is a convenience: the run's tracker is the truth, so a failed write is reported, not fatal
      H.pushEvent(s, `workspace state.json not updated: ${err.message}`);
    }
  }

  const normalizeGateRosterForCompare = (list) => (list ?? []).map((g) => {
    const out = { lane: g.lane, role: g.role };
    if (g.lens !== undefined) out.lens = g.lens;
    if (g.model !== undefined) out.model = g.model;
    if (g.effort !== undefined) out.effort = g.effort;
    if (g.light_effort !== undefined) out.light_effort = g.light_effort;
    if (g.timeout_sec !== undefined) out.timeout_sec = g.timeout_sec;
    if (g.idle_timeout_sec !== undefined) out.idle_timeout_sec = g.idle_timeout_sec;
    if (g.backup !== undefined) {
      out.backup = typeof g.backup === "string" ? { lane: g.backup } : structuredClone(g.backup);
    }
    return out;
  });

  function validateResume(s, params, cfg) {
    EXP.assertExperimentResume(s, cfg.experiment); C.routingResumeCheck(s, params, cfg);
    if (params.gate_lanes !== undefined && !isDeepStrictEqual(normalizeGateRosterForCompare(cfg.gateLanes), normalizeGateRosterForCompare(gateRoster(s))))
      refuse("resume.gate_lanes_changed", "gate_lanes cannot change on resume; start a new run to change the reviewer roster");
    if (params.executor_timeout_sec !== undefined && cfg.executorTimeout !== (s.executor_timeout_sec ?? 1800))
      refuse("resume.executor_timeout_changed", "executor_timeout_sec cannot change on resume; use an audited override on assign_lane_iteration");
    if (cfg.runtime && !s.runtime) refuse("resume.runtime_added", "this legacy run cannot resume as an OrbStack run; close it and start a new build");
    if (cfg.runtime && Object.keys(cfg.runtime).length && !isDeepStrictEqual(cfg.runtime, s.runtime))
      refuse("resume.runtime_changed", "runtime configuration cannot change on resume; use the saved configuration and run additional checks through OrbStack");
    if (params.executor_guidance !== undefined && params.executor_guidance !== (s.executor_guidance ?? "off")) refuse("resume.executor_guidance_changed", "executor_guidance cannot change on resume");
    for (const setting of ["review_policy", "review_boundary_interval"]) if (params[setting] !== undefined && params[setting] !== (s[setting] ?? (setting === "review_policy" ? "standard" : 2))) refuse("resume.setting_changed", `${setting} cannot change on resume`);
    const problems = runtimeProblems(s.runtime, cfg.requireRuntimeCoverage, {
      tasks: s.tasks, acs: s.acs, verification: s.verification,
      skippedVerification: s.skipped_verification ?? [], manualVerification: s.manual_verification ?? [], verificationObligations: s.verification_obligations ?? [],
    }, isObject(s.proof_reasons) ? s.proof_reasons : null, s.rules === 2, Orb.claimCheckCeiling(s), s.task_claims === 1);
    if (problems.length) refuse("resume.plan_problems", problems.join("\n"));
  }

  async function createWorkspaceRun(params, wsIn, cfg) {
    const { planPath, planText, planSha, pathEnv, qaServers } = cfg;
    const root = WS.findWorkspace(wsIn);
    if (!root || root !== fs.realpathSync(wsIn)) refuse("create.not_a_workspace", `${wsIn} is not a workspace root: it has no ${WS.MARKER} (create one: {"id": "<name>"}; every child directory that is a git repo becomes a repo of the workspace)`);
    let all;
    try {
      all = WS.workspaceRepos(root);
    } catch (err) {
      refuse("create.workspace_unreadable", err.message);
    }
    const declared = planRepos(planText);
    if (!declared) refuse("create.workspace_plan_without_repos", `the plan has no "## Repos" section: a workspace run needs the aliases of the repos it changes (for a single repo, pass repo instead of workspace)`);
    if (declared.problems.length) refuse("create.workspace_plan_not_runnable", `plan is not runnable:\n- ${declared.problems.join("\n- ")}`);
    const unknown = declared.aliases.filter((a) => !Object.hasOwn(all, a));
    if (unknown.length) refuse("create.workspace_repo_unknown", `"## Repos" names ${unknown.join(", ")}, not a repo of workspace ${root} (repos: ${Object.keys(all).sort().join(", ") || "none"}; add one to ${WS.MARKER} "repos" if it is not an immediate child)`);
    const repos = Object.fromEntries(declared.aliases.map((a) => [a, all[a]]));
    const nested = WS.nestedRepos(repos);
    if (nested.length) refuse("create.workspace_repos_nested", `nested repos are not supported: ${nested.map(([a, b]) => `${b} lies inside ${a}`).join("; ")}`);
    const slug = slugOf(planPath);

    // resume: the open build of this plan, from the workspace index
    const st0 = WS.readState(root);
    const prev = Object.entries(st0.builds).find(([, b]) => b.plan_path === planPath && b.status === "open");
    if (prev) {
      let ex = null;
      try {
        ex = JSON.parse(fs.readFileSync(prev[1].tracker, "utf8"));
      } catch {}
      if (ex) H.requireTrackerFormat(ex, prev[1].tracker);
      if (ex?.status === "open") {
        if (ex.plan_sha256 !== planSha) refuse("create.workspace_run_open", `open run ${ex.run_id} exists for this plan with a different plan hash; close_impl_run it first`);
        for (const a of Object.keys(ex.repos)) C.requireDirty(ex.repos[a].path, a);
        validateResume(ex, params, cfg);
        if (cfg.preflight) return { ready: true, resume: ex.run_id };
        if (!Object.hasOwn(H.loadIndex(), ex.run_id))
          H.withIndexLock(() => {
            const idx = H.loadIndex();
            idx[ex.run_id] = { name: ex.name, mode: ex.mode, base_dir: ex.base_dir, state_path: prev[1].tracker, created_at: ex.created_at, status: "open", kind: "implement" };
            H.writeIndex(idx);
          });
        const s = C.loadImpl(ex.run_id);
        C.ensureIntegration(s);
        resumeSettings(s, params, cfg.replanAfter, cfg.unattended);
        if (s.contract) C.syncContractDrift(s);
        H.pushEvent(s, "resumed by create_impl_run");
        H.saveRun(s);
        syncWorkspace(s);
        return summary(s, {
          resumed: true,
          ...holdPolicyResumeNote(s, params),
          ...executorHighResumeNote(s, params),
          ...(s.contract ? { contract_changes: (s.contract_changes ?? []).map((c) => ({ ...c })) } : {}),
          note: "call impl_status for the board, then continue from its next[] hints",
        });
      }
    }
    cfg.routingIn.menu = C.routingMenu(params.routing_menu, [cfg.attester, cfg.visualProvider], cfg.executor, cfg.routingIn.ceiling, cfg.modelBindings); // no open run to resume: the menu is checked against this call's own vendors and models
    // a repo that an open single-repo run is building is that run's
    for (const [a, p] of Object.entries(repos)) {
      const tf = path.join(p, ".spec-ralph", "tracker.json");
      try {
        const x = H.requireTrackerFormat(JSON.parse(fs.readFileSync(tf, "utf8")), tf);
        if (x.status === "open") refuse("create.workspace_repo_has_run", `repo ${a} (${p}) has an open single-repo run ${x.run_id} (${x.plan_path}): close_impl_run it first`);
      } catch (err) {
        if (err instanceof C.ToolError) throw err;
      }
    }
    const parsed = parsePlan(planText, pathEnv, null, { repos }, Object.fromEntries(Object.entries(repos).map(([a, p]) => [a, C.git(p, ["rev-parse", "--verify", "HEAD"], { allowFail: true })])));
    if (cfg.preflight) {
      const problems = buildProblems(cfg, parsed, repos);
      for (const claim of WS.liveClaims(st0, Object.keys(repos))) {
        problems.push(`repo ${claim.alias} is held by open workspace run ${claim.run_id} (${claim.slug})`);
      }
      const out = { ready: !problems.length, problems, warnings: parsed.warnings };
      // a new-rules request with no build problem has its environment checked end to end: one deployment for the request
      if (!problems.length && !H.legacyRules?.()) Object.assign(out, await environmentChecks(cfg, repos, root, parsed));
      return out;
    }
    checkBuild(cfg, parsed, repos);
    const warnings = [...parsed.warnings];
    const setupFor = (a) => (!H.legacyRules?.() ? setupFromRecipe(repos[a]) : Array.isArray(params.setup_cmds) ? params.setup_cmds : (params.setup_cmds?.[a] ?? detectSetup(repos[a])));
    for (const a of Object.keys(repos)) for (const c of setupFor(a)) if (!resolves(c, pathEnv, repos[a])) warnings.push(`${a}: setup command "${c}" does not resolve on path_env — lanes will have to install by hand`);
    for (const [name, def] of Object.entries(qaServers)) if (!resolves(def.command, pathEnv, root)) warnings.push(`QA MCP server "${name}": command "${def.command}" does not resolve on path_env — lanes will not have it`);
    const acTexts = specAcTexts(planPath, planText);
    for (const a of parsed.acs) if (acTexts[a.ac]) a.text = acTexts[a.ac];

    const runId = `i-${crypto.randomUUID()}`;
    const run8 = runId.slice(2, 10);
    const stateRoot = WS.runDir(root, run8);
    const trackerFile = path.join(stateRoot, "tracker.json");
    // claim the repos first, in one locked step: a second create racing this one sees them taken
    WS.updateState(root, (st) => {
      checkBuild(cfg, parsed, repos);
      const held = WS.liveClaims(st, Object.keys(repos)).filter((c) => c.run_id !== runId);
      if (held.length) refuse("create.workspace_repos_held", `repo(s) held by open workspace run(s): ${held.map((c) => `${c.alias} by ${c.run_id} (${c.slug})`).join("; ")} — finish or close_impl_run those first, or plan around them`);
      for (const [a, p] of Object.entries(repos)) st.claims[a] = { run_id: runId, slug, tracker: trackerFile, path: p, at: new Date().toISOString() };
    });
    const repoState = {};
    try {
      for (const [a, p] of Object.entries(repos))
        repoState[a] = {
          path: p,
          rel: path.relative(root, p),
          base_sha: C.git(p, ["rev-parse", "--verify", "HEAD"]),
          integration_branch: `spec-ralph/${slug}-${run8}/integration`,
          remote_refs: C.snapRefs(trackerFile, C.remoteRefs(p)),
          setup_cmds: setupFor(a),
          ...(H.legacyRules?.() ? {} : { secret_files: secretFromRecipe(p) }),
        };
    } catch (err) {
      // nothing was created: give the repos back (a claim whose tracker never appears would also lapse by itself)
      WS.updateState(root, (st) => {
        for (const a of Object.keys(repos)) if (st.claims[a]?.run_id === runId) delete st.claims[a];
      });
      throw err;
    }
    return H.withIndexLock(() => {
      const index = H.loadIndex();
      const contractInit = contractCreationFields(cfg, parsed, repos);
      const s = runFields(cfg, {
        run_id: runId,
        layout: 3, // workspace run: repos{}, state under <workspace>/.spec-ralph/runs/<run8>/ (see sr())
        base_dir: root,
        tracker_file: trackerFile,
        workspace: root,
        workspace_id: WS.readMarker(root).id,
        state_root: stateRoot,
        repos: repoState,
        ...rulesFields(cfg, repos, runId),
        ...(cfg.proposalGate ? { proposal_gate: 1 } : {}),
        slug,
        run8,
        contract: contractInit.contract,
        ...(contractInit.contract_warning ? { contract_warning: contractInit.contract_warning } : {}),
        contract_obligations: contractInit.contract_obligations,
        protected_paths: contractInit.protectedPaths,
        test_paths: parsed.testPaths,
        reference_oracles: parsed.referenceOracles,
        reference_freeze: {},
        task_seq: parsed.maxStep,
        acs: parsed.acs,
        merge_checks: parsed.mergeChecks,
        verification: parsed.verification,
        verification_obligations: parsed.verificationObligations,
        manual_verification: parsed.manualVerification,
        warnings,
        tasks: contractInit.tasks,
      });
      H.pushEvent(s, `implementation run created over ${Object.keys(repos).length} repos (${Object.keys(repos).join(", ")}): ${parsed.tasks.length} tasks, ${parsed.mergeChecks.length} merge checks, ${parsed.verification.length} verification commands`);
      index[runId] = { name: s.name, mode: s.mode, base_dir: root, state_path: trackerFile, created_at: s.created_at, status: "open", kind: "implement" };
      H.writeIndex(index);
      writeNewTracker(trackerFile, s);
      C.ensureIntegration(s);
      H.finishCapture?.(s);
      syncWorkspace(s);
      if (!H.legacyRules?.()) supersedePassRecords(Object.values(repos));
      return summary(s, { resumed: false, note: "route_wave next: propose the plan's task ids as candidates" });
    });
  }

  tools.create_impl_run = {
    description:
      "Start (or resume) a spec-ralph implementation run from an APPROVED /spec-ralplan plan. Makes no model call (the plan's checks are linted by code only). Refuses — creating nothing — when the plan status is not 'APPROVED by user', tracked files in the repo are dirty, an AC has no runnable check, or a closed run left worktrees behind. Parses top-level Steps into tasks (local checks = ACs delivered by one step; others are merge checks). Optional plan sections: '## Pins' (bullets `P-<AC number>.<n> <one observable behaviour>`, or `AC-n: no test: refactor|absence|docs — reason`): the pins of every AC stay on the AC and are shown to the wave gate as REQUIRED COVERAGE (no lane writes a pin's tests first); lint warnings for an AC whose check runs tests and has neither, a pin naming no AC, a duplicate id; a plan without the section builds as before. '## Test runner' is accepted and ignored, with one warning. '## Test paths', '## Protected paths': backticked globs. The answer carries test_edit_review {typesafe: {available, source, reason, configure}, fallback: 'heuristic'}: whether test edits will be reviewed by TypeSafe or only by the deterministic heuristic (a lint warning says how to enable TypeSafe when it is not configured); another lint warns when a [new] check names a test file that does not exist at base and that no step's Files names. Snapshots remote refs, creates the integration branch spec-ralph/<slug>-<run8>/integration. An open run for the same repo+plan+sha256 returns resumed:true; a different plan hash is refused. State lives in <repo>/.spec-ralph/ (tracker.json, report.md, worktrees/); the run's lane, wave and gate output lives in <repo>/.spec-ralph/<run8>/ (output_dir), so runs on one repo never share it. WORKSPACE RUNS (several repos): pass workspace (the root holding .spec-workspace.json) instead of repo, for a plan with '## Repos' (the aliases of the repos it changes; each step has 'Repo: <alias>', a check or glob that runs elsewhere than its step's repo carries an [alias] tag). Each repo gets its own integration branch spec-ralph/<slug>-<run8>/integration, clean check, leftover-worktree check and remote-ref snapshot; every stored check command starts SR_REPO=<alias> (the repo it runs in). State lives in <workspace>/.spec-ralph/runs/<run8>/ and the run is indexed in <workspace>/.spec-ralph/state.json, which also records the repos it holds: a second open run that declares any of them is refused (disjoint plans run side by side), and so is a repo with an open single-repo run. Refused for a workspace run: light, nested repos, an alias the workspace does not have. NEW BUILDS (rules 2): `runtime` is required, with a check (runtime.checks), a manual procedure (runtime.manual_checks) or an `unprovable` reason (claim id -> reason, accepted only here) for every acceptance criterion, pin, Verification command and plan step with no check of its own (a step no criterion maps to, or one covered only by a criterion several steps deliver; its claim is the task id, T-n), whether or not require_runtime_coverage is passed; every repo needs an approved environment recipe (the refusal gives the approval command), its checked-out commit must be the tip of the recipe's base_branch, and runtime.recipe, runtime.compose_file and setup_cmds are refused (the recipe is the only source). A refused dry run lists every problem together. An open run is resumed under the rules it was created with.",
    schema: {
      type: "object",
      required: ["plan_path", "path_env"],
      properties: {
        runtime: Orb.runtimeProperty,
        require_runtime_coverage: { type: "boolean", description: "Require a configured automatic check or manual receipt procedure for each runtime claim (a new build always requires it)" },
        unprovable: { type: "object", description: "claim id -> reason: a claim (acceptance criterion, pin, Verification command or plan step with no check of its own: its claim is the task id, T-n) that cannot be proven on the local deployment. It needs no receipt and is listed as not shown locally. Accepted only here, at creation. A claim with a reason has no runtime check" },
        review_policy: { type: "string", enum: ["standard", "reduced", "adaptive-v1"], description: "Opt-in review policies. Adaptive escalates focused review at boundaries and when the wave has unresolved evidence or repeated repair." },
        review_boundary_interval: { type: "integer", minimum: 1, maximum: 50, description: "predefined broad-review boundary every N waves; default 2" },
        review_contract_version: { type: "integer", enum: [0, 1], description: "default 1; 0 imports legacy review runs" },
        experiment_manifest: EXP.experimentProperty,
        plan_path: { type: "string", description: "absolute path of the approved .plan.md" },
        repo: { type: "string", description: "git repo root a single-repo plan changes (exactly one of repo / workspace)" },
        workspace: { type: "string", description: "workspace root (holds .spec-workspace.json) for a plan with '## Repos' (exactly one of repo / workspace)" },
        light: { type: "boolean", description: "the operator chose the light path (spec-ralph --light): refused with workspace (a multi-repo plan takes the full path)" },
        path_env: { type: "string", description: "the user's login PATH (zsh -lc 'printf %s \"$PATH\"'): check resolution and every runner use it" },
        wave_cap: { type: "integer", minimum: 1, maximum: 50, description: "default 8" },
        lane_iter_cap: { type: "integer", minimum: 1, maximum: 20, description: "iterations per lane, default 5" },
        max_lanes: { type: "integer", minimum: 1, maximum: 8, description: "concurrent lanes per wave, default 3" },
        repro_handoff: { type: "boolean", description: "finding-to-test handoff, default true: an attester that returns PARTIAL or NOT-FIXED is asked to attach a failing test per defect it can demonstrate (REPRO blocks), the next iteration verifies each on the reviewed commit and keeps it as a check the executor must make pass, and one that passed on a lane that merges becomes a merge check. false: no prompt section, the blocks are ignored" },
        executor_guidance: { type: "string", enum: ["off", "vendor-v1", "model-v1"], description: "Opt-in executor guidance profile recorded on each attempt" },
        repro_service: { type: "string", description: "Approved service for isolated reproduction runs on a new single-repo build" },
        repro_citations: { type: "boolean", description: "with repro_handoff, default true: a REPRO block becomes a check only when its CITES line names a pin or acceptance criterion of its task, or the plan's Stakes, and quotes words from it; any other block is filed on the task as a note (repro_notes) that the report lists and no executor receives. false: every valid block becomes a check, except that on a plan_adherence run one rated REALISM: EDGE is filed as a note" },
        replan_after: { type: ["integer", "boolean"], minimum: 0, maximum: OR.REPLAN_AFTER_MAX, description: `replan signal: when a task has had this many reviews in a row that found defects (PARTIAL or NOT-FIXED since its last FIXED, counted across lanes), record_lane_attest and impl_status carry replan: [{task, streak, findings, instruction}], an event is recorded, and the next executor and attester prompts for the task list the earlier findings. Integer 1..${OR.REPLAN_AFTER_MAX}, default ${OR.REPLAN_AFTER_DEFAULT}; 0 or false turns it off`.replace(/\s+/g, " ") },
        unattended: { type: "boolean", description: "authorization for a dispatcher to issue the mechanical next_actions of impl_status without a live session; default false. Change it later with set_unattended" },
        reachability_rules: { type: "boolean", description: "default false; fixed at creation (a resume ignores it and reports the stored value). The build's gate run is created with it, its gate lanes are served the reachability rule, and each gate-finding task carries the ACs its finding's CRITICAL/MAJOR requirement claims name" },
        monotonic_gate: { type: "boolean", description: "default false; fixed at creation (a resume ignores it and reports the stored value). The build's gate run is created with it: pure test_hardening findings are capped non-blocking, a fix-only wave (gate-finding tasks only) after a full gate that postdates every feature wave is scope-locked to a light verify-only gate, and record_wave_gate settles capped findings so they stay non-blocking on later gates" },
        hold_policy: { type: "string", enum: HOLD_POLICIES, description: "who answers a lane held by a PLAN: DEVIATES line (plan_adherence runs). ask (default): the operator, with answer_plan_hold; --auto and a dispatcher stop for it. ask_timeout: the operator is asked, and answer_plan_hold timed_out: true takes back_to_plan when no answer comes within hold_timeout_sec. always_back: never asks and never accepts a deviation; record_lane_attest sends every hold back to the plan, and returns the task on its last iteration. auto_policy: record_lane_attest answers it at once by rule (1 iterations left -> back_to_plan; 2 last iteration and the attester rated it FAILS-CLOSED with no test-integrity problem -> accept_deviation and the task closes done whatever the verdict, its remaining findings filed as notes; 3 otherwise -> return_task; 2 and 3 are filed in plan_hold_known_issues), so a hold never stops the run. A resume keeps the stored value; set_hold_policy changes it on an open run" },
        hold_timeout_sec: { type: "integer", minimum: HOLD_TIMEOUT_MIN_SEC, maximum: HOLD_TIMEOUT_MAX_SEC, description: "with hold_policy ask_timeout only: how long the operator has to answer a hold before back_to_plan is taken (default 15)" },
        plan_adherence: { type: "boolean", description: "default false; fixed at creation (a resume ignores it and reports the stored value). Echoed as plan_adherence: true|false in the result, impl_status and report.md, and copied onto the build's gate run. On a flagged run a REPRO block rated REALISM: EDGE is filed on its task as a note, never a check, whatever it cites and with repro_citations off too; one citing STAKES is marked cites_stakes" },
        light_gate_max_lines: {
          type: "integer",
          minimum: 0,
          maximum: 100000,
          description: `a wave whose merged diff changes at most this many lines, or only tests/docs, gets a light gate: the verify lane alone (default ${LIGHT_GATE_MAX_LINES}; 0 = always the full gate). Whatever this is, a wave that landed nothing and carries no finding gets no review`,
        },
        executor: { type: "string", enum: EXECUTORS, description: "default claude" },
        attester: { type: "string", enum: ATTESTERS, description: "defaults to codex for a Claude executor, or claude for a Codex executor; must be a different vendor than the executor" },
        executor_timeout_sec: { type: "integer", minimum: 1, maximum: 86400, description: "executor wall-clock timeout in seconds, default 1800; applies to every iteration" },
        executor_model: { type: "string", description: "companion --model for the executor (default: the companion's own, e.g. CLAUDE_COMPANION_MODEL / CODEX_COMPANION_MODEL)" },
        executor_advisor_model: { type: ["string", "null"], description: "Claude executor advisor model, defaults to providers.claude.advisor_model in server/models.json. Pass null to disable. Attesters and gate reviewers never get an advisor" },
        executor_effort: { type: "string", description: "companion --effort for the executor (defaults from server/models.json)" },
        ...executorHighSchema(),
        attester_effort: { type: "string", description: "companion --effort for the attester (defaults from server/models.json)" }, ...C.routingSchema(),
        setup_cmds: { description: "shell commands run once in each fresh lane worktree before the executor (default: detected from lockfiles, e.g. uv sync / pnpm install --frozen-lockfile; [] = none). A workspace run takes an array for every repo, or {alias: [commands]} (a repo left out is detected)" },
        gate_lanes: {
          type: "array",
          minItems: 2,
          description: 'wave-gate review lanes as [{lane, role, lens?}] (lane = <cli> or <cli>-<tag>, cli = claude|codex|muse|grok; role = verify|discover|attack; needs at least two lanes, including one voting lane. Attack is optional). Default: codex verify and claude-blind discover.',
          items: {
            type: "object",
            required: ["lane", "role"],
            properties: {
              lane: { type: "string" },
              role: { type: "string", enum: GATE_ROLES },
              lens: { type: "string" },
              model: { type: "string", description: "the exact companion model approved for this gate lane; requires effort. The default roster has none" }, effort: { type: "string", description: "companion --effort for this gate lane" },
              light_effort: { type: "string", description: "optional effort for a verify lane on light wave gates" },
              timeout_sec: { type: "integer", minimum: 60, description: "companion --timeout-sec for this gate lane" },
            },
          },
        },
        qa_mcp_servers: {
          type: "object",
          description: "MCP servers every lane gets (lanes run with --strict-mcp-config, so nothing else loads — notably not this tracker). Default: a headless, isolated Playwright per lane. Entries merge over the default; a null value drops a server. ${QA_DIR} and ${PORT} in args/env are filled per lane.",
        },
        discretionary_wave_budget: { type: "integer", minimum: 0, maximum: 50, description: "must be zero for new runs" },
        preflight_verification: { type: "boolean", description: "probe each Verification command on the base at preflight. Default: true on a new-rules build (false needs preflight_bypass_reason), false otherwise" },
        preflight_bypass_reason: { type: "string", description: "the operator's reason for preflight_verification: false on a new-rules build; refused with any other value of preflight_verification" },
        check_timeout_sec: { type: "integer", minimum: 1, maximum: 86400 },
        claim_check_ceiling_sec: { type: "integer", minimum: 120, maximum: 86400 },
        min_server_version: { type: "string", description: "refuse (creating nothing) when this tracker server is older, e.g. \"1.10.0\": a reinstalled plugin is live only in a new session" },
      },
    },
    // generations: the tokens a preflight reserved for the request's repos (preflight_impl_run hands them in)
    async run(params, preflight = false, generations = null) {
      H.requireMinServerVersion(params.min_server_version);
      if (params.review_policy !== undefined && !["standard", "reduced", "adaptive-v1"].includes(params.review_policy)) refuse("create.review_policy_invalid", "invalid review_policy");
      if (params.review_contract_version !== undefined && ![0, 1].includes(params.review_contract_version)) refuse("create.review_contract_invalid", "invalid review_contract_version");
      if (params.review_boundary_interval !== undefined && (!Number.isInteger(params.review_boundary_interval) || params.review_boundary_interval < 1 || params.review_boundary_interval > 50)) refuse("create.review_interval_invalid", "review_boundary_interval must be 1..50");
      // a new-rules build refuses runtime.recipe and runtime.compose_file as build problems (so a dry run lists them
      // together), so the shape check leaves them out and the refusal names each
      const rules2 = !H.legacyRules?.() && isObject(params.runtime);
      const runtime = rules2
        ? (Orb.runtimeConfig({ ...params.runtime, recipe: undefined, compose_file: undefined }, guardClass("create.runtime_invalid")), params.runtime)
        : Orb.runtimeConfig(params.runtime, guardClass("create.runtime_invalid"));
      const experiment = EXP.enrollExperiment(params.experiment_manifest, H.stateDir, { dryRun: preflight });
      const planPath = C.abs(params.plan_path, "plan_path");
      if ((params.repo === undefined) === (params.workspace === undefined)) refuse("create.repo_or_workspace", "give exactly one of repo (the repo a single-repo plan changes) or workspace (the workspace root, for a plan with '## Repos')");
      if (params.light !== undefined && typeof params.light !== "boolean") refuse("create.light_not_boolean", "light must be a boolean");
      if (params.repro_handoff !== undefined && typeof params.repro_handoff !== "boolean") refuse("create.repro_handoff_not_boolean", "repro_handoff must be a boolean");
      const reproHandoff = params.repro_handoff !== false;
      if (params.repro_citations !== undefined && typeof params.repro_citations !== "boolean") refuse("create.repro_citations_not_boolean", "repro_citations must be a boolean");
      const reproCite = reproHandoff && params.repro_citations !== false;
      const wsIn = params.workspace !== undefined ? C.abs(params.workspace, "workspace") : null;
      const repoIn = wsIn ? null : C.abs(params.repo, "repo");
      if (wsIn && params.light === true) refuse("create.light_with_workspace", "the light path does not take a multi-repo plan: a plan that changes several repos runs the full path (drop --light)");
      const pathEnv = H.requireString(params.path_env, "path_env", { max: 20000 });
      const cap = (v, name, def, min, max) => {
        if (v === undefined) return def;
        H.requireInt(v, name, { min });
        if (v > max) refuse("create.number_too_large", `${name} must be <= ${max}`);
        return v;
      };
      const waveCap = cap(params.wave_cap, "wave_cap", DEFAULTS.wave_cap, 1, 50);
      const laneIterCap = cap(params.lane_iter_cap, "lane_iter_cap", DEFAULTS.lane_iter_cap, 1, 20);
      const maxLanes = cap(params.max_lanes, "max_lanes", DEFAULTS.max_lanes, 1, 8);
      const replanAfter = OR.normalizeReplanAfter(params.replan_after);
      if (replanAfter === null) refuse("create.replan_after_invalid", `replan_after must be an integer 1..${OR.REPLAN_AFTER_MAX}, or 0 / false for off`);
      if (params.auto !== undefined && typeof params.auto !== "boolean") refuse("create.auto_not_boolean", "auto must be a boolean");
      if (params.unattended !== undefined && typeof params.unattended !== "boolean") refuse("create.unattended_not_boolean", "unattended must be a boolean");
      const unattended = params.unattended === true;
      if (params.reachability_rules !== undefined && typeof params.reachability_rules !== "boolean") refuse("create.reachability_not_boolean", "reachability_rules must be a boolean");
      if (params.monotonic_gate !== undefined && typeof params.monotonic_gate !== "boolean") refuse("create.monotonic_gate_not_boolean", "monotonic_gate must be a boolean");
      if (params.plan_adherence !== undefined && typeof params.plan_adherence !== "boolean") refuse("create.plan_adherence_not_boolean", "plan_adherence must be a boolean");
      const holdError = holdPolicyError(params);
      if (holdError) refuse("create.hold_policy_invalid", holdError);
      const lightGateMax = cap(params.light_gate_max_lines, "light_gate_max_lines", LIGHT_GATE_MAX_LINES, 0, 100000);
      const roles = resolveStageRoleDefaults();
      const lightCfg = params.light === true ? lightConfig() : null;
      const executor = params.executor ?? roles.ralph.executor?.provider ?? DEFAULTS.executor;
      let attester = params.attester;
      if (attester === undefined) {
        if (lightCfg && ATTESTERS.includes(lightCfg.provider) && lightCfg.provider !== executor) {
          attester = lightCfg.provider;
        } else {
          const cfgAtt = roles.ralph.attester?.provider;
          if (cfgAtt && cfgAtt !== executor) attester = cfgAtt;
          else attester = roles.ralph.cross_vendor_fallback_order.find((v) => ATTESTERS.includes(v) && v !== executor) ?? (executor === "codex" ? "claude" : DEFAULTS.attester);
        }
      }
      if (!EXECUTORS.includes(executor)) refuse("create.executor_unknown", `executor must be one of ${EXECUTORS.join("|")}`);
      if (!ATTESTERS.includes(attester)) refuse("create.attester_unknown", `attester must be one of ${ATTESTERS.join("|")}`);
      const visualProvider = params.visual_provider ?? roles.ralph.visual?.provider ?? "codex";
      if (!EXECUTORS.includes(visualProvider)) refuse("create.visual_provider_unknown", `visual_provider must be one of ${EXECUTORS.join("|")}`);
      const visualModel = C.modelParam(params.visual_model, "visual_model")
        ?? (params.visual_provider && params.visual_provider !== roles.ralph.visual?.provider
          ? (roles.ralph.providers?.[visualProvider] ?? null)
          : (roles.ralph.visual?.model ?? null));
      const attesterEffort = params.attester_effort ?? (lightCfg && attester === lightCfg.provider ? lightCfg.effort : buildEffortFor(attester));
      if (attesterEffort !== undefined && effortError(attester, attesterEffort)) refuse("create.attester_effort_invalid", `attester_effort: ${effortError(attester, attesterEffort)}`);
      const attesterModel = C.modelParam(params.attester_model, "attester_model")
        ?? (lightCfg && attester === lightCfg.provider ? lightCfg.model : undefined)
        ?? (roles.ralph.attester?.explicit_model && attester === roles.ralph.attester.provider ? roles.ralph.attester.model : undefined);
      const routingIn = C.routingBase(params);
      const executorTimeout = cap(params.executor_timeout_sec, "executor_timeout_sec", 1800, 1, 86400);
      const checkTimeout = cap(params.check_timeout_sec, "check_timeout_sec", 600, 1, 86400);
      const discretionaryBudget = cap(params.discretionary_wave_budget, "discretionary_wave_budget", 0, 0, 50);
      const claimCheckCeiling = cap(params.claim_check_ceiling_sec, "claim_check_ceiling_sec", Orb.DEFAULT_CLAIM_CHECK_CEILING, 120, 86400);
      const executorEffort = params.executor_effort ?? buildEffortFor(executor);
      if (executorEffort !== undefined && effortError(executor, executorEffort)) refuse("create.executor_effort_invalid", `executor_effort: ${effortError(executor, executorEffort)}`);
      const executorModel = params.executor_model !== undefined
        ? params.executor_model
        : (roles.ralph.executor?.explicit_model && executor === roles.ralph.executor.provider ? roles.ralph.executor.model : undefined);
      if (executorModel !== undefined && (typeof executorModel !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99}$/.test(executorModel)))
        refuse("create.executor_model_invalid", "executor_model must be a model id (letters, digits, . _ : / -; at most 100 characters)");
      const executorAdvisorModel = params.executor_advisor_model === undefined
        ? (executor === "claude" ? advisorModelFor("claude") : null)
        : params.executor_advisor_model;
      if (executorAdvisorModel !== null && (typeof executorAdvisorModel !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,99}$/.test(executorAdvisorModel)))
        refuse("create.advisor_model_invalid", "executor_advisor_model must be a model id (letters, digits, . _ : / -; at most 100 characters)");
      const executorHigh = executorHighOf(params, executor, executor === roles.ralph.executor?.provider && executorModel === roles.ralph.executor.model ? roles.ralph.executor.high : null);
      const cmdList = (v) => Array.isArray(v) && v.every((c) => typeof c === "string" && c.trim());
      if (params.setup_cmds !== undefined) {
        const ok = cmdList(params.setup_cmds) || (wsIn && params.setup_cmds && typeof params.setup_cmds === "object" && Object.values(params.setup_cmds).every(cmdList));
        if (!ok) refuse("create.setup_cmds_invalid", `setup_cmds must be an array of non-empty shell command strings${wsIn ? ", or {alias: [commands]}" : ""}`);
      }
      const rawGateLanes = params.gate_lanes !== undefined ? params.gate_lanes : defaultGateLanes(lightCfg);
      let gateLanes;
      try {
        gateLanes = validateGateLanesList(rawGateLanes, loadModelsCatalog(), "gate_lanes", { requireModelEffort: true });
      } catch (err) {
        refuse("create.setup_cmds_refused", err.message);
      }
      const qaServers = { ...DEFAULT_QA_SERVERS };
      if (params.qa_mcp_servers !== undefined) {
        if (!params.qa_mcp_servers || typeof params.qa_mcp_servers !== "object" || Array.isArray(params.qa_mcp_servers)) refuse("create.qa_servers_invalid", "qa_mcp_servers must be an object");
        for (const [name, def] of Object.entries(params.qa_mcp_servers)) {
          if (def === null) delete qaServers[name];
          else if (!def || typeof def.command !== "string" || !def.command) refuse("create.qa_server_without_command", `qa_mcp_servers.${name} needs a command string`);
          else qaServers[name] = def;
        }
      }

      let planText;
      try {
        planText = fs.readFileSync(planPath, "utf8");
      } catch (err) {
        refuse("create.plan_unreadable", `plan not readable: ${planPath} (${err.code ?? err.message})`);
      }
      if (!/^>\s*Status:\s*APPROVED by user\b/m.test(planText.split("\n").slice(0, 12).join("\n")))
        refuse("create.plan_not_approved", `plan status is not "APPROVED by user" (checked the first lines of ${planPath})`);
      const planSha = sha256(planText);
      const modelBindings = [
        ...(executorModel ? [{ vendor: executor, model: executorModel }] : []),
        ...(attesterModel ? [{ vendor: attester, model: attesterModel }] : []),
        ...(visualModel ? [{ vendor: visualProvider, model: visualModel }] : []),
        ...gateLanes.filter((g) => g.model).map((g) => ({ vendor: H.laneBase(g.lane), model: g.model })),
      ];
      const cfg = { runtime, proposalGate: !H.legacyRules?.(), reviewPolicy: params.review_policy ?? "standard", reviewBoundary: params.review_boundary_interval ?? 2, reviewContract: params.review_contract_version ?? 1, experiment, planPath, planText, planSha, pathEnv, waveCap, laneIterCap, maxLanes, lightGateMax, executor, attester, attesterEffort, executorEffort, executorModel, executorAdvisorModel, executorHigh, executorTimeout, checkTimeout, claimCheckCeiling, discretionaryBudget, gateLanes, qaServers, replanAfter, unattended, auto: params.auto, visualProvider, visualModel, modelBindings, reachabilityRules: params.reachability_rules === true, monotonicGate: params.monotonic_gate === true, planAdherence: params.plan_adherence === true, holdPolicy: params.hold_policy ?? "ask", holdTimeoutSec: params.hold_timeout_sec, attesterModel, routingIn };
      try { cfg.executorGuidance = guidancePolicy(params.executor_guidance); }
      catch (err) { refuse("create.executor_guidance_invalid", err.message); }
      cfg.modelDefaults = rules2 ? modelDefaults() : null;
      cfg.reproHandoff = reproHandoff;
      cfg.reproCite = reproCite;
      cfg.preflight = preflight;
      Object.assign(cfg, preflightPolicy(params));
      cfg.generations = generations ?? {};
      cfg.requireRuntimeCoverage = params.require_runtime_coverage === true;
      cfg.unprovable = params.unprovable;
      cfg.setupCmdsGiven = params.setup_cmds !== undefined;
      if (wsIn) {
        if (params.repro_service !== undefined) refuse("create.repro_service_in_workspace", "repro_service is available only on single-repo builds");
        return createWorkspaceRun(params, wsIn, cfg);
      }

      const top = C.git(repoIn, ["rev-parse", "--show-toplevel"], { allowFail: true });
      if (!top) refuse("create.not_a_repository", `${repoIn} is not a git repository`);
      const repo = fs.realpathSync(top);
      if (fs.realpathSync(repoIn) !== repo) refuse("create.not_the_repository_root", `repo must be the repository root (${repo}), not a subdirectory`);

      let reproContainer;
      try {
        reproContainer = RE.resolveReproContainer({
          rules2, workspace: false, handoff: reproHandoff, services: rules2 ? recipeOf(repo).recipe?.services ?? [] : [],
          checks: runtime?.checks, requested: params.repro_service,
        });
      } catch (err) { refuse("create.path_env_failed", err.message); }
      const trackerFile = path.join(repo, ".spec-ralph", "tracker.json");
      let existing = null;
      if (fs.existsSync(trackerFile)) {
        try {
          existing = JSON.parse(fs.readFileSync(trackerFile, "utf8"));
        } catch (err) {
          refuse("create.tracker_unreadable", `${trackerFile} is unreadable (${err.message}) — inspect it before starting a run`);
        }
      }
      // only an open run is read as state: a closed tracker of any format (a run from an older plugin) is just archived below
      if (existing?.status === "open") H.requireTrackerFormat(existing, trackerFile);
      if (existing?.status === "open") {
        if (existing.kind !== "implement") refuse("create.repo_has_other_run", `${trackerFile} holds an open non-implementation run`);
        if (existing.plan_path !== planPath || existing.plan_sha256 !== planSha)
          refuse("create.run_open", `open run ${existing.run_id} exists for this repo with a different plan or plan hash (${existing.plan_path}); close_impl_run it first`);
        C.requireDirty(repo);
        validateResume(existing, params, cfg);
        if (params.repro_service !== undefined && params.repro_service !== existing.repro_container?.service)
          refuse("create.repro_service_changed", "repro_service cannot change on resume");
        if (preflight) return { ready: true, resume: existing.run_id };
        const index = H.loadIndex();
        if (!Object.hasOwn(index, existing.run_id)) {
          H.withIndexLock(() => {
            const idx = H.loadIndex();
            idx[existing.run_id] = { name: existing.name, mode: existing.mode, base_dir: existing.base_dir, state_path: trackerFile, created_at: existing.created_at, status: "open", kind: "implement" };
            H.writeIndex(idx);
          });
        }
        const s = C.loadImpl(existing.run_id);
        C.ensureIntegration(s);
        resumeSettings(s, params, replanAfter, unattended);
        if (s.contract) C.syncContractDrift(s);
        H.pushEvent(s, "resumed by create_impl_run");
        H.saveRun(s);
        return summary(s, {
          resumed: true,
          ...holdPolicyResumeNote(s, params),
          ...executorHighResumeNote(s, params),
          ...(s.contract ? { contract_changes: (s.contract_changes ?? []).map((c) => ({ ...c })) } : {}),
          note: "call impl_status for the board, then continue from its next[] hints",
        });
      }
      cfg.routingIn.menu = C.routingMenu(params.routing_menu, [attester, visualProvider], executor, cfg.routingIn.ceiling, cfg.modelBindings); // no open run to resume: the menu is checked against this call's own vendors and models
      // a repo of a workspace that an open workspace run holds is that run's until it closes
      const wsAbove = WS.findWorkspace(path.dirname(repo));
      if (wsAbove) {
        // read only: a single-repo run never writes the workspace's state.json (stale claims are dropped by a workspace write)
        const st = WS.readState(wsAbove);
        const held = WS.liveClaims(st, Object.keys(st.claims)).filter((c) => c.path === repo);
        if (held.length) refuse("create.repo_held_by_workspace", `${repo} is held by open workspace run ${held[0].run_id} (${held[0].slug}, repo ${held[0].alias}): close it before starting a run on this repo alone`);
      }
      const parsed = parsePlan(planText, pathEnv, repo, null, C.git(repo, ["rev-parse", "--verify", "HEAD"], { allowFail: true }));
      const repos = { repo };
      if (preflight) {
        const problems = buildProblems(cfg, parsed, repos);
        const out = { ready: !problems.length, problems, warnings: parsed.warnings };
        // a new-rules request with no build problem has its environment checked end to end
        if (!problems.length && !H.legacyRules?.()) Object.assign(out, await environmentChecks(cfg, repos, null, parsed));
        return out;
      }
      checkBuild(cfg, parsed, repos);
      const setupCmds = !H.legacyRules?.() ? setupFromRecipe(repo) : (params.setup_cmds ?? detectSetup(repo));
      const warnings = [...parsed.warnings];
      for (const c of setupCmds) if (!resolves(c, pathEnv, repo)) warnings.push(`setup command "${c}" does not resolve on path_env — lanes will have to install by hand`);
      for (const [name, def] of Object.entries(qaServers)) if (!resolves(def.command, pathEnv, repo)) warnings.push(`QA MCP server "${name}": command "${def.command}" does not resolve on path_env — lanes will not have it`);
      // the AC's own words from the spec beside the plan, kept for the wave gate's AC list
      const acTexts = specAcTexts(planPath, planText);
      for (const a of parsed.acs) if (acTexts[a.ac]) a.text = acTexts[a.ac];
      const slug = slugOf(planPath);
      const refs = C.remoteRefs(repo);
      return H.withIndexLock(() => {
        const onDisk = fs.existsSync(trackerFile) ? JSON.parse(fs.readFileSync(trackerFile, "utf8")) : null;
        const current = onDisk?.status === "open" ? H.requireTrackerFormat(onDisk, trackerFile) : onDisk;
        if (current?.run_id !== existing?.run_id || current?.revision !== existing?.revision)
          refuse("create.tracker_changed_during_check", "implementation tracker changed during creation; rerun preflight");
        checkBuild(cfg, parsed, repos);
        const remoteSnapshot = C.snapRefs(trackerFile, refs);
        const baseSha = C.git(repo, ["rev-parse", "--verify", "HEAD"]);
        fs.mkdirSync(path.dirname(trackerFile), { recursive: true });
        const index = H.loadIndex();
        if (existing) {
          const archive = path.join(path.dirname(trackerFile), `tracker-${existing.run_id ?? "unknown"}-${crypto.randomUUID().slice(0, 8)}.json`);
          fs.renameSync(trackerFile, archive);
          if (existing.run_id && Object.hasOwn(index, existing.run_id)) {
            index[existing.run_id].state_path = archive;
            H.writeIndex(index);
          }
        }
        const runId = `i-${crypto.randomUUID()}`;
        const run8 = runId.slice(2, 10);
        const contractInit = contractCreationFields(cfg, parsed, repos);
        const s = {
          kind: "implement",
          run_id: runId,
          layout: 2, // lane/wave/gate output under .spec-ralph/<run8>/ (see od())
          handover: 1, // closed tasks hold nothing: closeTask hands their obligations over (see normalise())
          seq: 0,
          changes: [],
          name: `spec-ralph ${slug}`,
          mode: "implement",
          base_dir: repo,
          tracker_file: trackerFile,
          created_at: H.nowIso(),
          status: "open",
          outcome: null,
          server_version: H.SERVER_VERSION,
          tracker_format: H.TRACKER_FORMAT,
          ...(experiment ? { experiment } : {}),
          plan_path: planPath,
          plan_sha256: planSha,
          repo,
          slug,
          run8,
          integration_branch: `spec-ralph/${slug}-${run8}/integration`,
          base_sha: baseSha,
          path_env: pathEnv,
          remote_refs: remoteSnapshot,
          wave_cap: waveCap,
          lane_iter_cap: laneIterCap,
          max_lanes: maxLanes,
          replan_after: replanAfter,
          unattended,
          ...(cfg.reachabilityRules ? { reachability_rules: true } : {}),
          ...(cfg.monotonicGate ? { monotonic_gate: true } : {}),
          ...(cfg.planAdherence ? { plan_adherence: true } : {}),
          ...(cfg.holdPolicy !== "ask" ? { ...holdPolicyFields(cfg.holdPolicy, cfg.holdTimeoutSec), hold_policy_note: { at: H.nowIso(), set: cfg.holdPolicy, by: "create_impl_run", reason: null } } : {}),
          light_gate_max_lines: lightGateMax,
          plan_defects: [],
          ...(cfg.engineeringProfile?.profile ? { engineering_profile: cfg.engineeringProfile.profile } : {}),
          ...(Object.keys(cfg.engineeringProfile?.tasksById ?? {}).length ? { engineering_task_profiles: cfg.engineeringProfile.tasksById } : {}),
          review_policy: params.review_policy ?? "standard",
          review_boundary_interval: params.review_boundary_interval ?? 2,
          review_contract_version: params.review_contract_version ?? 1,
          ...(runtime ? { runtime } : {}),
          executor,
          attester,
          attester_effort: attesterEffort ?? null, ...C.routingFields(cfg),
          executor_model: executorModel ?? null,
          executor_advisor_model: executorAdvisorModel ?? null,
          executor_effort: executorEffort ?? null,
          ...(cfg.executorHigh ? { executor_high: cfg.executorHigh } : {}),
          executor_timeout_sec: executorTimeout,
          claim_check_ceiling_sec: claimCheckCeiling,
          ...(cfg.modelDefaults ? { model_defaults: cfg.modelDefaults } : {}),
          ...(cfg.executorGuidance !== "off" ? { executor_guidance: cfg.executorGuidance } : {}),
          repro_handoff: reproHandoff,
          repro_container: reproContainer,
          repro_cite: reproCite,
          stakes: reproCite ? stakesLines(planText) : [],
          contract: contractInit.contract,
          ...(contractInit.contract_warning ? { contract_warning: contractInit.contract_warning } : {}),
          contract_obligations: contractInit.contract_obligations,
          protected_paths: contractInit.protectedPaths,
          test_paths: parsed.testPaths,
          reference_oracles: parsed.referenceOracles,
          reference_freeze: {},
          gate_run_id: null,
          wave: 0,
          cycle: 0,
          task_seq: parsed.maxStep,
          lane_seq: 0,
          acs: parsed.acs,
          merge_checks: parsed.mergeChecks,
          verification: parsed.verification,
          verification_obligations: parsed.verificationObligations,
          manual_verification: parsed.manualVerification,
          ...rulesFields(cfg, repos, runId),
          ...(cfg.proposalGate ? { proposal_gate: 1 } : {}),
          setup_cmds: setupCmds,
          ...(H.legacyRules?.() ? {} : { secret_files: secretFromRecipe(repo) }),
          qa_mcp_servers: qaServers,
          gate_lanes: gateLanes,
          warnings,
          tasks: contractInit.tasks,
          waves: [],
          lanes: [],
          revision: 0,
          events: [],
        };
        H.pushEvent(s, `implementation run created: ${parsed.tasks.length} tasks, ${parsed.mergeChecks.length} merge checks, ${parsed.verification.length} verification commands`);
        index[runId] = { name: s.name, mode: s.mode, base_dir: repo, state_path: trackerFile, created_at: s.created_at, status: "open", kind: "implement" };
        H.writeIndex(index);
        EXP.prepareCapture(s);
        const fd = fs.openSync(trackerFile, "wx");
        try {
          fs.writeFileSync(fd, JSON.stringify(s, null, 2) + "\n");
          if (FSYNC) fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        C.ensureIntegration(s);
        H.finishCapture?.(s);
        if (!H.legacyRules?.()) supersedePassRecords([repo]);
        return summary(s, { resumed: false, note: "route_wave next: propose the plan's task ids as candidates" });
      });
    },
  };

  tools.preflight_impl_run = {
    description: "Validate a proposed implementation run without creating state, branches or lanes. Returns independently detectable plan, worktree and runtime check problems together. For a new-rules request with no such problem it then checks the approved environment recipe of every repo end to end and returns `environment: [{kind, item, ok, detail}]` (ready is false when any item fails; it stops at no failure): in a temporary detached worktree of each repo's base commit, the secret files copied from the checkout, each setup command (with the request's path_env), each tool's argv (exit 0 required), and ONE deployment of the approved recipe on the base commit (a workspace: one deployment of the union of its repos' models, not one per repo) with each listed service reported running and healthy or not. The dry run starts and stops that deployment and removes the temporary worktrees; the operator's checkout is not touched. A full pass writes the pass record create_impl_run needs for this recipe, base commit, path_env and set of repos; every new-rules preflight first reserves a new generation of each of the request's repos, which deletes their pass records (so one refused early leaves none) and supersedes any preflight still running on them: a preflight writes its record only while its generation is current, and a build creation replaces the generation too.",
    schema: tools.create_impl_run.schema,
    async run(params) {
      const generations = !H.legacyRules?.() ? reserveGenerations(requestRepos(params)) : {};
      try {
        return await tools.create_impl_run.run(params, true, generations);
      } catch (err) {
        if (!(err instanceof C.ToolError)) throw err;
        return { ready: false, problems: [err.message] };
      }
    },
  };

  Object.assign(C, {
    testEditReview, rulesView, executorHighOf, isObject, approveCommand, missingRecipeText, secretFilesOf,
    syncWorkspace,
  });
}
