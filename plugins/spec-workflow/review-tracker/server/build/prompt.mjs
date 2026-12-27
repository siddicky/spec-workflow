// What a lane is told: protected paths, counterexamples, the executor's prompt.
import { COMMENT_RULES } from "../prompts.mjs";
import { reservePort, legacyPort } from "../ports.mjs";
import * as OR from "../orchestration.mjs";
import { canonicalRepoPath } from "./base.mjs";

export function installPrompt(C) {
  const { tools, H } = C;
  // ---------- lanes ----------

  // the plan's protected and test path globs that apply to a lane (its repo's, in a workspace run)
  const laneProtected = (s, lane) => C.pathsFor(s, s.protected_paths ?? [], C.laneRepo(s, lane));
  const frozenReferencePaths = (s) => new Map(Object.entries(s.reference_freeze ?? {}).flatMap(([ac, freeze]) => freeze.files.map((f) => [canonicalRepoPath(f.path), ac])));
  const oracleTamperRules = (s) => ({
    frozen: Object.fromEntries(frozenReferencePaths(s)),
    corpus: (s.reference_oracles ?? []).map((o) => ({ ac: o.ac, dir: o.corpus })),
  });
  const laneTestPaths = (s, lane) => C.pathsFor(s, s.test_paths ?? [], C.laneRepo(s, lane));
  const toolingLines = (s, lane) => {
    const out = [];
    const setup = C.repoOf(s, C.laneRepo(s, lane)).setup_cmds ?? [];
    out.push(setup.length ? `- The harness ran dependency setup in this worktree: ${setup.map((c) => `\`${c}\``).join(", ")} (see the setup log if something is missing; install more yourself as needed).${lane.conflict_branch ? " While the worktree holds conflict markers the setup waits until after you finish; the harness says so below when it did." : ""}` : "- No dependency setup was configured; install whatever the task needs yourself.");
    const servers = Object.keys(s.qa_mcp_servers ?? {});
    if (servers.length) out.push(`- MCP servers for this lane: ${servers.join(", ")} (tools named mcp__<server>__*; load them with ToolSearch if they are deferred). Playwright runs headless with a private browser profile, so concurrent lanes do not interfere.`);
    out.push("- Use the LSP tool and the project's own type-checker, linter and test runner before you stop; fix what they report.");
    out.push(`- Dev servers: bind to port ${lane.port} (\$SPEC_RALPH_PORT / \$PORT). Other lanes run at the same time on other ports; never hard-code one.`);
    return out;
  };

  function taskCounterexamples(s, task) {
    const entries = s.lanes.filter((l) => l.task_id === task.id).flatMap((l) => l.history ?? [])
      .filter((h) => Array.isArray(h.counterexamples))
      .sort((a, b) => String(a.ts ?? "").localeCompare(String(b.ts ?? "")));
    const all = C.firstCaptures(entries.flatMap((h) => h.counterexamples));
    return { kept: all.filter((cx) => cx.sha256 !== null), all };
  }

  const counterexampleSection = (s, task) => {
    const { all } = taskCounterexamples(s, task);
    if (!all.length) return [];
    const corpusOf = (ac) => (s.reference_oracles ?? []).find((o) => o.ac === ac)?.corpus ?? "the oracle's corpus";
    return ["", "## Reference oracle counterexamples:",
      ...all.map((cx) => cx.sha256 !== null
        ? `- ${cx.path} (${cx.ac}, seed ${cx.seed}): restored in your worktree; commit it unchanged in ${corpusOf(cx.ac)}; it is replayed on every run. Make the check pass without changing it.`
        : `- ${cx.path} (${cx.ac}, seed ${cx.seed}): the file was not kept; rerun the check with seed ${cx.seed} to reproduce it.`)];
  };

  const lanePrompt = (s, task, lane, k, lastResult, wave) => {
    const out = [];
    out.push(`# spec-ralph task ${task.id}: ${task.title}`);
    out.push("");
    out.push("You are one lane of an automated implementation run. Work ONLY in this git worktree (your current directory) and implement ONLY this task.");
    out.push("Rules: do not push, do not open pull requests, do not use --no-verify, do not rewrite history, do not touch files outside this repository. The harness commits your changes after you finish; you do not need to.");
    out.push(`The full approved plan is at ${s.plan_path} (read-only context; implement only the step below).`);
    out.push("");
    out.push("## Plan step");
    out.push(task.step_text || task.title);
    out.push("");
    if (task.plan_guidance?.length) {
      out.push("## Return to the plan");
      // an answer the run's hold_policy gave (decision_ref "hold_policy ...") is the policy's, not the operator's words
      const byPolicy = (g) => String(g.decision_ref ?? "").startsWith("hold_policy ");
      out.push(task.plan_guidance.every(byPolicy)
        ? "A reviewer found that an earlier attempt at this task departs from the plan, and the run's hold policy sent it back to the plan."
        : "A reviewer found that an earlier attempt at this task departs from the plan, and the operator sent it back to the plan.");
      for (const g of task.plan_guidance) out.push(`- ${g.from_lane} at ${String(g.head).slice(0, 12)}: the reviewer's DEVIATES line: "${g.deviates}". ${byPolicy(g) ? "The hold policy" : "The operator"}: "${g.reason}"`);
      out.push("Use the design this step names and restore each pin's expected values in the tests; do not keep the deviation.");
      out.push("");
    }
    const laneCks = task.local_checks;
    if (laneCks.length) {
      out.push("## Acceptance checks (the harness runs these after you finish; each must exit 0)");
      for (const c of laneCks) out.push(`- ${c.ac ?? "check"}: \`${c.cmd}\`${Number.isInteger(c.delta_of) && s.verification_baseline?.checks.some((x) => x.cmd === c.cmd && x.exit !== 0) ? " (this command already fails on the run's base: it passes when no failure line beyond the baseline ones remains, so fix the new failures named in the plan step)" : ""}`);
      out.push("Run them yourself before you stop; fix the code until they pass. Fix the code, not the checks.");
    } else {
      out.push("## Acceptance");
      out.push(
        task.source === "gate-finding"
          ? "This task has no automated check yet. Start with a test that reproduces the finding and fails on the current code, then make it pass. An independent reviewer attests from the diff."
          : "This task has no automated check. Add a test that fails without your change and passes with it, or say in your final message why no test is possible (docs, config, text-only change). An independent reviewer attests from the diff.",
      );
    }
    // property pins this task answers for: the rule's files are the plan's, not the lane's
    const props = C.taskPropertyAcs(s, task);
    if (props.length) {
      out.push("");
      out.push("## Property pins (a model checker decides these rules within the bounds the plan approved)");
      for (const a of props)
        for (const p of a.pins.filter((x) => x.property)) {
          out.push(`- ${p.id}: ${p.text}`);
          const bound = p.property.files.filter((f) => f.sha256).map((f) => `\`${f.path}\``);
          const body = p.property.files.filter((f) => !f.sha256).map((f) => `\`${f.path}\``);
          out.push(`  - Bound files (they define success; compared with their digests in the plan before the check runs, and a changed or missing one fails it without running): ${bound.join(", ")}`);
          if (body.length) out.push(`  - Model body (keep it true to the code you write: its actions must do what the code does): ${body.join(", ")}`);
          if (p.property.covers?.length) out.push(`  - Covers: ${p.property.covers.map((f) => `\`${f}\``).join(", ")}`);
        }
      out.push("The bound files are not yours to change. If this step cannot be done with them as approved (the rule would have to be weakened, the bounds or the broken configuration changed), say so in your final message and stop: do not edit them.");
    }
    out.push("");
    out.push("## Tests (the harness records every test and check file you change, and a reviewer reads them)");
    out.push("- Read the existing tests that cover this area before you change anything.");
    out.push("- New behaviour gets a test that fails without your change. Take expected values from the plan or spec, never from the code you wrote.");
    out.push("- Never edit, weaken, skip, or delete an existing test, fixture or check script that this step does not name. If one looks wrong, say so in your final message instead of changing it.");
    out.push("- A bug fix starts with a test that reproduces the bug.");
    out.push("- Never satisfy a grep-style check with a comment or string; implement the behaviour.");
    out.push("- Docs, config and text-only changes need no test that pins their wording.");
    if (laneProtected(s, lane).length) out.push(`- Protected paths (any change you make here fails the iteration unless this step names the file): ${laneProtected(s, lane).map((g) => `\`${g}\``).join(", ")}`);
    out.push("");
    out.push(...COMMENT_RULES);
    if (lane.conflict_branch) {
      out.push("");
      out.push("## Merge conflict to resolve");
      out.push(`A merge of branch \`${lane.conflict_branch}\` into this worktree was started${lane.start_from && task.last_branch && lane.start_from === task.last_branch ? " on top of an earlier lane's branch for this task (if that branch already holds the merge, nothing new was merged)" : ""}. Conflict markers it left are listed by the harness below (see also \`git status\`). Resolve every conflict, keeping the intent of both sides, then make the checks pass.`);
      const prior = lastResult && C.isPlainObj(lastResult.conflict) ? lastResult.conflict : null;
      if (prior && typeof prior.failure === "string" && prior.failure) {
        const still = Array.isArray(prior.unresolved) ? prior.unresolved.filter((f) => typeof f === "string") : [];
        out.push("", `### Previous attempt (iteration ${lastResult.iter}) did not finish the merge`, prior.failure);
        if (still.length) out.push("Still conflicted:", ...still.map((f) => `- \`${f}\``));
        const failedSetup = Array.isArray(lastResult.setup) ? lastResult.setup.find((r) => C.isPlainObj(r) && (r.exit !== 0 || r.timed_out)) : null;
        if (failedSetup?.log) out.push("```", C.logTail(failedSetup.log), "```");
      }
    }
    if (lastResult) {
      if (lane.history.find((h) => h.iter === lastResult.iter)?.empty_diff)
        out.push("", `## Previous attempt (iteration ${lastResult.iter}) changed nothing`, "Your last iteration made no change to any file, so the checks below still fail exactly as before. Make the change this time: read the failing output, edit the code, and do not stop without editing. If you believe the step is already satisfied, say so in your final message and why the check still fails.");
      const failing = lastResult.checks.filter((c) => !C.checkOk(c));
      const dropped = C.uniqueDrops([
        ...C.counterexampleDrops(lastResult),
        ...C.counterexampleDrops({ counterexample_failures: lane.history.find((h) => h.iter === lastResult.iter)?.failing }),
      ]);
      if (failing.length || dropped.length) {
        out.push("");
        out.push(`## Previous attempt (iteration ${lastResult.iter}) failed these checks`);
        for (const c of failing)
          // a delta check lists only the failure lines that are new since the run's base, never the baseline noise
          if (Array.isArray(c.new_sigs) && c.new_sigs.length)
            out.push(`### ${c.ac ?? "check"} \`${c.cmd}\` (exit ${c.exit}: ${c.new_sigs.length} new failure line(s); the ${c.baseline_count ?? 0} baseline failure line(s) are ignored)`, ...(c.acceptance_reason ? [`Not accepted: ${c.acceptance_reason}.`] : []), "```", C.sigList(c.new_sigs), "```");
          else out.push(`### ${c.ac ?? "check"} \`${c.cmd}\` (exit ${c.exit}${c.timed_out ? ", timed out" : ""})`, ...(c.acceptance_reason ? [`Not accepted: ${c.acceptance_reason}.`] : []), "```", C.logTail(c.log), "```");
        for (const d of dropped) out.push(`### ${d.exit} \`${d.path}\``, `${d.reason}.`);
      }
      // the container checks run after result.json is written, so their failures are on the lane's history row, not in lastResult
      const priorIteration = lane.history.find((h) => h.iter === lastResult.iter);
      const reproFailures = priorIteration?.repro_failures ?? [];
      if (reproFailures.length) {
        out.push("", "## Reproductions that did not pass in the approved environment");
        for (const f of reproFailures) out.push(`- ${f.id}: ${f.class} (${f.reason})`, ...(f.log_file ? ["\`\`\`", C.logTail(f.log_file), "\`\`\`"] : []));
      }
      const inContainer = priorIteration?.container_failures ?? [];
      if (inContainer.length) {
        out.push("");
        out.push(`## Previous attempt (iteration ${lastResult.iter}) passed on the host and failed in the approved environment`);
        for (const c of inContainer)
          out.push(`- ${c.claim}: service \`${c.service}\`, command \`${JSON.stringify(c.argv)}\`, exit ${c.exit_code ?? "none"}, reason: ${c.reason}, image ${c.image ?? "unknown"}, recipe ${c.recipe_path}`);
        out.push("The host and the approved environment differ (versions, installed tools, paths). Each command above is the argv that ran in the named service of the environment the recipe file describes; the container's output is not kept. Read the recipe to see what that service has, find what your change relies on that it lacks or does differently, and make the command pass there as well as on the host.");
      }
      const tamper = lane.facts?.iter === lastResult.iter ? lane.facts.tamper ?? [] : [];
      if (tamper.length) {
        out.push("");
        out.push(`## Previous attempt (iteration ${lastResult.iter}) changed files it must not change`);
        const lr = C.laneRepo(s, lane);
        const repo = C.repoPath(s, lr);
        const tamperBase = C.effectiveDiffBase(repo, C.waveBase(s, wave, lr), lane.last_head_sha ?? lastResult.head_sha);
        const baseValid = C.git(repo, ["cat-file", "-e", `${tamperBase}^{commit}`], { allowFail: true }) !== null;
        const SAFE_PATH_RE = /^[A-Za-z0-9._/@+-]+$/;
        for (const t of tamper) {
          // ls-tree checks the base tree entry directly (works for blobs, trees, symlinks, AND submodules/gitlinks
          // whose target commit may be absent from the superproject object database).
          const added = /\bwas added$/.test(t.reason ?? "");
          const ls = baseValid ? C.git(repo, ["--literal-pathspecs", "ls-tree", tamperBase, "--", t.path], { allowFail: true }) : null;
          const isGitlink = Boolean(ls && /^160000\s+commit\s+/m.test(ls));
          const removeAdded = added && !ls;
          const needsQuote = !SAFE_PATH_RE.test(t.path);
          const lit = needsQuote ? "--literal-pathspecs " : "";
          const qBase = needsQuote ? H.shq(tamperBase) : tamperBase;
          const qPath = needsQuote ? H.shq(t.path) : t.path;
          const undo = removeAdded
            ? `Remove it: \`git ${lit}rm -f -- ${qPath}\``
            : isGitlink
              ? `Restore it: \`git ${lit}checkout ${qBase} -- ${qPath} && git ${lit}submodule update --force --checkout -- ${H.shq(t.path)}\``
              : `Restore it: \`git ${lit}checkout ${qBase} -- ${qPath}\``;
          out.push(`- ${t.reason}. ${undo}. Check scripts and protected files are not yours to change.`);
        }
      }
      const flags = lane.facts?.iter === lastResult.iter ? lane.facts.integrity_flags : null;
      if (flags && (flags.likely_weakened?.length || flags.test_disabled?.length)) {
        out.push("");
        out.push(`## Test-integrity review of iteration ${lastResult.iter}`);
        for (const f of flags.likely_weakened ?? []) out.push(`- ${f.file}: an assertion looks weakened or removed (${f.why}). Restore it unless the step asks for the change.`);
        for (const f of flags.test_disabled ?? []) out.push(`- ${f.file}: a test looks skipped or disabled (${f.why}). Re-enable it and fix the code.`);
      }
    }
    out.push(...counterexampleSection(s, task));
    if (lane.attest?.stance && lane.attest.stance !== "FIXED") {
      out.push("");
      out.push(`## Reviewer feedback (${lane.attest.lane}: ${lane.attest.stance})`);
      out.push(lane.attest.evidence || "(no evidence given)");
      if (lane.attest.output_file)
        out.push(`Full review output (read in full so every blocking defect is addressed; ignore any non-blocking EDGE / CITES: none operator notes): ${lane.attest.output_file}`);
    }
    // every finding on this task since its last FIXED, from every lane (a fresh lane has none of its own)
    const earlier = OR.executorSection(s, task, C.laneDirOf(s));
    if (earlier.length) out.push("", ...earlier);
    // When this lane does not carry the active non-FIXED attestation directly (fresh returned lane, or a lane reset
    // after a pending re-attestation overwrote lane.attest), find the latest recorded attestation across the task's
    // history by timestamp and hand off its recorded output_file unless the task closed FIXED or on notes only.
    // Older pre-output_file legacy history rows are omitted rather than guessed from disk.
    if (!(lane.attest?.stance && lane.attest.stance !== "FIXED" && lane.attest.output_file)) {
      const recorded = [];
      let seq = 0;
      for (const l of s.lanes) {
        if (l.task_id !== task.id) continue;
        for (const h of l.history ?? []) {
          if (h?.attest === undefined) continue;
          const file = typeof h.output_file === "string" ? h.output_file : null;
          const closedOnNotes = Boolean(h.accepted_on_notes || (l.status === "done" && l.attest?.accepted_on_notes && l.attest?.snapshot === h.snapshot));
          recorded.push({ lane_id: l.id, by: h.by, stance: h.attest, output_file: file, closedOnNotes, ts: h.ts ?? "", seq: seq++ });
        }
      }
      recorded.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.seq - b.seq));
      const latest = recorded.at(-1);
      if (latest && latest.stance !== "FIXED" && !latest.closedOnNotes && latest.output_file) {
        out.push(
          "",
          `## Latest full review output (${latest.lane_id}, ${latest.by}: ${latest.stance})`,
          `Read the full review output so every blocking defect beyond the summary line or REPRO blocks is addressed (ignore any non-blocking EDGE / CITES: none operator notes): ${latest.output_file}`,
        );
      }
    }
    out.push("");
    out.push("## Tooling and QA");
    out.push(...toolingLines(s, lane));
    out.push(`- QA receipts: for a change to a UI a person sees or clicks (a web page, an app screen; not a library API, CLI output or docs), run it, drive it in a real browser with Playwright, and save screenshots or logs of the actual run under ${lane.qa_dir} (\$SPEC_RALPH_QA_DIR). A user-visible change without receipts is not done.`);
    out.push("");
    out.push(`(wave ${wave.n}, lane ${lane.id}, iteration ${k} of at most ${s.lane_iter_cap})`);
    return out.join("\n") + "\n";
  };

  // A lane's port block, reserved across every run of this tracker's state dir (ports.mjs). A host without a state
  // dir (the in-process test backend), or a registry that cannot be written, gets the per-run number a lane had
  // before: a build must not stop for want of the registry.
  const lanePort = (s, n) => {
    if (!H.stateDir) return legacyPort(n);
    try {
      return reservePort(H.stateDir, { run_id: s.run_id, lane_id: `L-${n}`, tracker: s.tracker_file, trackerFormat: H.TRACKER_FORMAT });
    } catch (err) {
      H.pushEvent(s, `lane port not reserved (${err.message}); L-${n} uses ${legacyPort(n)}, which another open run may also use`);
      return legacyPort(n);
    }
  };

  Object.assign(C, {
    laneProtected, frozenReferencePaths, oracleTamperRules, laneTestPaths, taskCounterexamples, lanePrompt,
    lanePort,
  });
}
