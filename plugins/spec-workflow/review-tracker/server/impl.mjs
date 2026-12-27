// spec-ralph implementation-run tools for review-tracker (v1.7.0).
//
// An implementation run (kind "implement") turns an approved /spec-ralplan plan into waves of
// concurrent lanes. State lives in <repo>/.spec-ralph/tracker.json beside the lane worktrees; the
// run index (runs-index.json) carries it too, with kind "implement". Review tools refuse these runs
// and these tools refuse review runs (loadRun's kind guard).
//
// Flow the tools encode (the skill drives it):
//   create_impl_run -> [route_wave -> assign_lane_iteration / record_lane_iteration /
//   assign_lane_attest / record_lane_attest (per lane) -> assign_wave_merge / record_wave_merge ->
//   open_wave_gate / record_wave_gate] x waves -> close_impl_run
// The plan's "## Pins" are parsed, linted and shown to the wave gate as required coverage; no lane writes a pin's
// tests first.
// The tracker never launches a process: assign_* returns a ready-to-run command (lane-iter.mjs,
// wave-merge.mjs, a companion) for the skill to run as a background task.

import { installRuntime } from "./build/runtime.mjs";
import { installRemote } from "./build/remote.mjs";
import { installContract } from "./build/contract.mjs";
import { installTasks } from "./build/tasks.mjs";
import { installRouting } from "./build/routing.mjs";
import { installCreate } from "./build/create.mjs";
import { installRoute } from "./build/route.mjs";
import { installPrompt } from "./build/prompt.mjs";
import { installRepros } from "./build/repros.mjs";
import { installLanes } from "./build/lanes.mjs";
import { installAttest } from "./build/attest.mjs";
import { installMerge } from "./build/merge.mjs";
import { installGate } from "./build/gate.mjs";
import { installStatus } from "./build/status.mjs";
import { installSettings } from "./build/settings.mjs";
import { installControls } from "./build/controls.mjs";
import { installDecisions } from "./build/decisions.mjs";
import { installHolds } from "./build/holds.mjs";
import { installApprovals } from "./build/approvals.mjs";
import { installResolve } from "./build/resolve.mjs";
import { installClose } from "./build/close.mjs";
import { registerMachine } from "../machine/machine.mjs";
import * as TABLE from "../machine/table.mjs";
import { registerGuards } from "../machine/guards.mjs";
import { IMPL_GUARDS } from "../machine/impl-guards.mjs";
export {
  STEP_CLIP, splitMergeChecks, taskFindings, deliversAcs, waivedAcIds, findingOwner, visibleLines,
  declaredPaths, HOLD_POLICIES, holdPolicyOf, autoPlanReading, unsafeHold, lintCheck, reportLeavesLog,
  PROPERTY_KINDS, parsePropertyFiles, propertyPins, checkProperty, propertyModelDir, propertySource, runsTests,
  ALIAS_RE, planRuntimePins, planRepos, SR_REPO_RE, checkRepo, previewBase, findingCheckReplacementMatches,
  reproSuccessorProblem, knownIssuePresent, parsePlan, globToRe, stepNames, groupVerificationFailures,
  selectWave, canonicalRepoPath, tamperFailures, REPRO_MAX, REPRO_MAX_BYTES, parseRealism, reproRealism,
  parseRepros, normaliseReproPath, weakReportPredicates, hostReproSkipped, reproCmdProblem, reproFactLines,
  REPRO_PROMPT, reproPrompt, REPRO_CITE_MIN, stakesLines, planStakes, requirementAcs, reproContract, parseCite,
  reproCiteProblem, REALISM_LINE, REALISM_RULE, REALISM_RULE_PLAN_ADHERENCE, REALISM_RULE_NO_CITES,
  planAdherencePrompt, reproCitePrompt, reproRealismPrompt, reproStakesPrompt, reproFlagLine, reproCounts,
  reproEnd, reproReportLines, headsSnapshot, receiptRevision, specAcTexts, perfCounters, attestationLocked,
  codeSpans, namedPathsOf, taskLanded, splitVerificationObligations,
} from "./build/base.mjs";
registerMachine(TABLE);
registerGuards(IMPL_GUARDS);

// Each module defines the tools of one phase and shares what the others need on one context object, C: a name is on it once
// its module is installed, so a module's top level reads only the modules before it, and its functions read any.
export function registerImplTools(tools, H) {
  const C = { tools, H };
  installRuntime(C);
  installRemote(C);
  installContract(C);
  installTasks(C);
  installRouting(C);
  installCreate(C);
  installRoute(C);
  installPrompt(C);
  installRepros(C);
  installLanes(C);
  installAttest(C);
  installMerge(C);
  installGate(C);
  installStatus(C);
  installSettings(C);
  installControls(C);
  installDecisions(C);
  installHolds(C);
  installApprovals(C);
  installResolve(C);
  return installClose(C);
}
