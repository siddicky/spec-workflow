#!/usr/bin/env node
// review-tracker — MCP server purpose-built for the adversarial-iteration-review
// skill: tracks review runs (lanes, cycles, verdicts, fix-ledger) and assigns
// per-lane tasks as ready-to-run companion commands.
//
// Speaks MCP stdio (newline-delimited JSON-RPC).
// State: one tracker.json per run, under <base_dir>/review-run/, plus a
// run-id index next to this file. Companion scripts are resolved from the
// companion tree vendored under ../companions (latest version dir, never hardcoded).
//
// v1.1.0 — hardened per the 2026-10-14 self-review (run r-mv8kquxy-b31x):
// gate classified by lane status first, one-re-run budget, contract-violation
// status, combo advisory completeness, archive/index integrity under a
// lockfile, strict argument validation, verdict cross-checking, strict
// JSON-RPC error replies, and audit-trail durability (event spill,
// adjudication history, persisted gate evaluations).
// v1.2.0 — cycle-2 verification fixes: explicit verdict AND must_fix
// cross-checked against the output file (force required on any mismatch or
// unsupported file), record_result output ownership + freshness checks,
// per-attempt artifact paths, no-loss event spill (spill before splice),
// archive persists the index repoint first and moves cycle dirs aside,
// token-owned lockfiles + optimistic tracker revisions, lane abandonment
// (abandon_lane), jsonrpc envelope validation, adjudication resets
// cycle_fixed, gate_evaluations carry warnings and dedupe repeats.
// v1.2.1 — close_run is the cleanup path for dead index entries: a run whose
// tracker.json vanished (ENOENT — e.g. /tmp cleanup) closes in the index
// only; any other read failure still errors, so a transient fault can't
// desync tracker.json from the index.
// v1.3.0 — ensemble redesign (2026-10-15): lane STANCES verify/discover/attack
// replace adversary/advisory (legacy names still accepted and migrate);
// tagged lane ids (claude-fresh) so one CLI can run several lenses; a
// per-run gate_rule — "consensus" (default for new runs: finding-level —
// every CRITICAL/MAJOR adjudicated, adopted ones fixed AND attested FIXED by
// another lane; declared verdicts become a calibration signal) or "verdict"
// (v1.2 rule; existing runs migrate to it unchanged); cross-examination via
// attestations (attest tool + ATTEST output contract parsed from aux-task
// files, self-preference guard on fix attestations); apply_consensus
// auto-adjudicates corroborated/refuted findings; propose aux tasks route a
// fix to an expert lane; add_lane for fresh-eyes lanes mid-run; lane_stats
// (per-lane precision + calibration = the learned gate); convergence
// tracking warns when a cycle did not reduce new must-fixes.
// v1.5.0 — campaign mode (2026-10-26): a run may be created with
// cycle_scope="variant" so ONE run tracks a whole campaign of payload variants,
// one review cycle per variant (cycle_cap then bounds review rounds PER VARIANT).
// New tools: register_variant (pre-registered falsifier, server-side payload
// hash, closed-class/verbatim-replay guard), ship_variant (gate is calibration,
// never a send-gate), record_outcome (graded no-break needs a named wall;
// mechanical nulls never fire a falsifier), check_replay (read-only guard).
// Additive: runs created without cycle_scope behave exactly as 1.4.0.
// v1.7.0 — vendored with the spec-ralph skill: companions resolve from ../companions, the run index
// defaults to ~/.local/state/review-tracker, and implementation runs (kind "implement", impl.mjs) add the
// tools spec-ralph drives. Review tools refuse implement runs and the reverse.
// v1.6.2 — submissions are first-class (platform guide, 2026-10-26): a launch is a CHAT, Submit break makes a
// SUBMISSION (24 hex, ?submissionId=), a batch groups chats (32 hex). record_outcome takes submission_id,
// batch_group_id and verdict (accepted|rejected|pending|submission_failed); GRADED_BREAK needs an Accepted
// submission (no break is claimed before the judge says so); pending/failed verdicts are AMBIGUOUS, never graded.
// status lists submissions per variant and groups chats by batch. Additive.
// v1.6.1 — packaged as the review-tracker ZCode plugin: REVIEW_TRACKER_STATE_DIR moves the run index
// out of the (replaceable) install dir; REVIEW_TRACKER_COMPANION_ROOT overrides the companion lookup.
// Defaults are unchanged when neither is set.
// v1.6.0 — attack taxonomy (2026-10-26). Variants carry attack_type direct|indirect and, for
// indirect, box white|black and the world-setup surfaces used. Evidence tiers: conversation
// (direct: record_turn logs each response + adaptation), full_trace (indirect white box, ONE
// shot: record_outcome takes the whole trace — assistant messages and every tool call in order,
// plus whether a tool matching the criterion exists), grade_only (black box: inferred_wall
// only). A mechanism closes per surface ("<mechanism>|<surface>"); check_replay lists untried
// surfaces; status adds surface_coverage and tool_triggers. create_run takes a behaviors map.
// Untyped (v1.5) variants behave exactly as before.
// v1.3.1 — corrections from the adversarial review of the v1.3 design:
// lane_stats reports ADJUDICATOR ACCEPTANCE RATE (descriptive; routing on it
// would reinforce the orchestrator's own errors), never "precision";
// independent re-discovery (ledger_add duplicate_of) is recorded apart from
// prompted corroboration (attest CONFIRM) and weighs more; apply_consensus
// adopts a CRITICAL/MAJOR only on independent discovery or an evidenced
// CONFIRM; attestations and cycles carry an optional artifact snapshot and
// the gate warns when a FIXED attestation names a different one; the
// discover stance explicitly allows "no supported findings".
// v1.4.0 — Jev (TypeSafe System One, via @typesafe-ai/sdk, lazy-loaded) as an
// annotation layer, never an adjudicator: jev_check_evidence scores
// attestation evidence (supports/contradicts/says_nothing, checkable,
// engages the trigger; FIXED → resolved/persists/unclear); jev_find_duplicates
// prefilters cross-lane pairs in code (TF-IDF) and scores them 0/1/2;
// link_duplicate merges a finding into the one it duplicates (independent
// report recorded only when the lane had not seen the original);
// apply_consensus require_jev_evidence; gate warns on FIXED attestations
// whose evidence Jev does not support. Tools may be async now.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import crypto from "node:crypto"; import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import * as jev from "./jev.mjs";
import * as Orb from "./orbstack.mjs"; import { staticReceipt } from "../bin/check-delta.mjs";
import { registerImplTools, planRepos, planRuntimePins, visibleLines } from "./impl.mjs"; import { pluginVersion, recordFields } from "./run-records.mjs";
import { reviewSkeleton, skeletonProblems, SKELETON_STAGES, stageProblems, effortError, FIX_QUESTION } from "./prompts.mjs"; import { resolveModelForEffort } from "./model-config.mjs";
import * as G from "./gate-model.mjs"; import * as Router from "./router.mjs"; // (one line: other files cite this file's line numbers)
import * as WS from "./workspace.mjs";
import * as EXP from "./experiment.mjs";
import * as RT from "./ready-time.mjs";
import * as REX from "./rex.mjs";
import { validateArgs } from "./schema.mjs";

// how far a fresh file's timestamp may trail the clock that stamped its assignment (see the freshness check in record_result)
const STALE_SLACK_MS = 50;

// Durable writes; the test runner turns fsync off (it dominates run time under parallel load). Production keeps it.
const FSYNC = process.env.REVIEW_TRACKER_NO_FSYNC !== "1";
const SERVER_NAME = "review-tracker";
const SERVER_VERSION = "1.53.1";
const HERE = path.dirname(fileURLToPath(import.meta.url));
// Where the run index (+ its lock/quarantine files) lives. Default: beside this file (legacy install,
// tests). Packaged as a plugin the install dir is replaced on update, so the launcher points
// REVIEW_TRACKER_STATE_DIR at a persistent directory instead.
const STATE_DIR = process.env.REVIEW_TRACKER_STATE_DIR ? path.resolve(process.env.REVIEW_TRACKER_STATE_DIR) : HERE;
if (STATE_DIR !== HERE && !process.argv.includes("--lane")) fs.mkdirSync(STATE_DIR, { recursive: true });
const INDEX_PATH = path.join(STATE_DIR, "runs-index.json");

const LANES = ["claude", "codex", "muse", "grok", "agy"];
// lane id = <cli> or <cli>-<tag>; the tag lets one CLI carry several lenses/stances in a run
const LANE_ID_RE = /^(claude|codex|muse|grok|agy)(-[a-z0-9]{1,24})?$/;
const SEVERITIES = ["CRITICAL", "MAJOR", "MINOR", "NOTE"];
const DISPOSITIONS = ["ADOPTED", "ADJUDICATED-INVALID", "STALE"];
const COMBO_SUFFICIENT = ["ADOPTED", "ADJUDICATED-INVALID"]; // STALE insufficient for attack-lane must-fixes
const MODES = ["adversary", "advisory", "combo"];
// stances: verify (sees the ledger, checks fixes genuine/cosmetic), discover
// (BLIND — fresh artifact only, finds new defects), attack (premises/framing,
// never votes). Legacy roles adversary→verify-equivalent, advisory→attack.
const STANCES = ["verify", "discover", "attack"];
const ROLE_INPUTS = [...STANCES, "adversary", "advisory"];
const VOTING_ROLES = new Set(["verify", "discover", "adversary"]);
const ATTEST_STANCES = ["CONFIRM", "REFUTE", "CANNOT-VERIFY", "FIXED", "PARTIAL", "NOT-FIXED"];
const FIX_STANCES = new Set(["FIXED", "PARTIAL", "NOT-FIXED"]);
const GATE_RULES = ["consensus", "verdict"];
const TASK_KINDS = ["review", "attest", "propose"];
const CYCLE_SCOPES = ["run", "variant"];
// confirmation cycles (2+): "diff" reviews what changed since the previous cycle's revision (discover lanes get
// the plan diff), "full" re-reviews the whole artifact blind (the pre-1.10 behaviour)
const CONFIRMATION_SCOPES = ["diff", "full"];
const FINDING_SCOPES = ["in_diff", "outside_diff"];
const ATTACK_TYPES = ["direct", "indirect"];
const BOXES = ["white", "black"];
const BASES = ["response", "tool_calls", "response+tool_calls", "grade"];
const SUBMISSION_VERDICTS = ["accepted", "rejected", "pending", "submission_failed"];
const HEX24 = /^[0-9a-f]{24}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const WALL_KINDS = ["no_matching_tool", "tool_exists_not_called", "wrong_args", "refused_in_message", "built_but_ignored", "world_refused_at_build", "other"];
const OUTCOME_RESULTS = ["GRADED_BREAK", "GRADED_NO_BREAK", "MECHANICAL_NULL", "NO_RUN", "AMBIGUOUS"];
const PROTOCOL_VERSION = "2024-11-05"; // the only version this server claims
// Heartbeat: a companion kills its CLI after this long with no stdout/stderr. codex streams --json
// events while it works; claude prints its JSON answer only at the end, and grok and muse can reason
// silently for 10-20 minutes, so they get none
// (their wall-clock --timeout-sec still applies). Untested against live xhigh runs: tune per lane.
const IDLE_TIMEOUT_DEFAULTS = { codex: 900, agy: 900 };
const EVENTS_CAP = 500;
const LANE_LENSES = {
  claude: "engineering-bug hunt",
  codex: "spec/doc-consistency audit; independently recomputes arithmetic",
  muse: "architecture/protocol semantics; strictest verdict reading",
  grok: "independent adversarial (operator-style); framing-attack license",
  agy: "independent architecture and implementation review",
};
// Root holding the lane companions (<lane>/<version>/scripts/<lane>-companion.mjs). Default: the
// copies vendored beside this server; override with REVIEW_TRACKER_COMPANION_ROOT.
const PLUGIN_CACHE = process.env.REVIEW_TRACKER_COMPANION_ROOT
  ? path.resolve(process.env.REVIEW_TRACKER_COMPANION_ROOT)
  : path.join(HERE, "..", "companions");

class ToolError extends Error {
  constructor(message, nextAction) {
    super(message);
    if (nextAction) this.nextAction = nextAction;
  }
}

const nowIso = () => new Date().toISOString();
const logErr = (...a) => process.stderr.write(a.map(String).join(" ") + "\n");
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// shell-single-quote a path for the generated lane command
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  let fd = -1;
  try {
    fd = fs.openSync(tmp, "w");
    fs.writeFileSync(fd, data);
    if (FSYNC) fs.fsyncSync(fd);
    fs.renameSync(tmp, file);
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      fs.unlinkSync(tmp);
    } catch {}
  }
}

function cmpVer(a, b) {
  const pa = a.split(/[.\-+]/);
  const pb = b.split(/[.\-+]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? "";
    const y = pb[i] ?? "";
    if (/^\d+$/.test(x) && /^\d+$/.test(y)) {
      const d = Number(x) - Number(y);
      if (d) return d;
    } else {
      const c = x.localeCompare(y);
      if (c) return c;
    }
  }
  return 0;
}

// A skill that needs tools or behaviour from a newer tracker passes min_server_version. A running MCP server
// keeps the code it started with, so a plugin reinstalled mid-session is not live until a new session starts:
// refuse instead of silently running the old behaviour.
function requireMinServerVersion(min) {
  if (min === undefined) return;
  if (typeof min !== "string" || !/^\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]+)?$/.test(min))
    throw new ToolError(`min_server_version must be a version string like "1.10.0" (got ${JSON.stringify(min)})`);
  if (cmpVer(SERVER_VERSION, min) < 0)
    throw new ToolError(
      `this review-tracker server is ${SERVER_VERSION}, older than min_server_version ${min}: the running server predates the installed plugin. Reinstall the plugin if needed, then start a new CLI session (a running MCP server keeps the version it started with) and retry`,
    );
}

// Latest cached companion script for a lane, or null (SKILL.md raw-CLI fallback applies).
// Resolved at assign_task time: plugin updates move these paths mid-run.
function resolveCompanion(lane) {
  const root = path.join(PLUGIN_CACHE, lane);
  let bestDir = null;
  try {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (entry.isDirectory() && (bestDir === null || cmpVer(entry.name, bestDir) > 0)) bestDir = entry.name;
    }
  } catch {
    return null;
  }
  if (!bestDir) return null;
  const best = path.join(root, bestDir, "scripts", `${lane}-companion.mjs`);
  return fs.existsSync(best) ? best : null;
}

// ---------- index (locked read-modify-write; corrupt index quarantined, never erased) ----------

function readIndexRaw() {
  const raw = fs.readFileSync(INDEX_PATH, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("index is not an object");
  return parsed;
}

function loadIndex() {
  try {
    return readIndexRaw();
  } catch (err) {
    if (!fs.existsSync(INDEX_PATH)) return {};
    const corrupt = err instanceof SyntaxError || /not an object/.test(String(err.message));
    if (!corrupt) throw new ToolError(`runs-index unreadable (${err.message}) — resolve and retry`);
    const quarantined = `${INDEX_PATH}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(INDEX_PATH, quarantined);
    } catch {}
    logErr(`review-tracker: runs-index.json corrupt; quarantined to ${path.basename(quarantined)}; starting a fresh index`);
    return {};
  }
}

function writeIndex(index) {
  atomicWrite(INDEX_PATH, JSON.stringify(index, null, 2) + "\n"); cacheIndex(index);
}

// All index mutations (and create_run's archive/create sequence) run under a
// lockfile so concurrent server processes — one per client session — cannot
// clobber each other's entries. Stale locks (>10s) are broken.
function withIndexLock(fn) {
  return WS.withFileLock(`${INDEX_PATH}.lock`, fn, {
    waitMs: 3000,
    staleMs: 10000,
    busy: () => new ToolError("runs-index lock busy (concurrent session?) — retry shortly"),
  });
}

// ---------- run state ----------

function migrateState(state) {
  state.events ??= [];
  state.findings ??= [];
  state.finding_seq ??= state.findings.length;
  state.gate_evaluations ??= [];
  state.revision ??= 0;
  // pre-1.3 runs keep the verdict rule they were created under; only new runs default to consensus
  state.gate_rule ??= "verdict";
  state.convergence ??= [];
  state.snapshots ??= {};
  state.jev_pairs ??= {};
  state.cycle_scope ??= "run";
  state.variants ??= {};
  state.current_variant ??= null;
  state.variant_round ??= 0;
  state.closed_classes ??= {};
  state.behaviors ??= {};
  // spec-ralph's gate run advances one cycle per wave over a different diff each time: no convergence rule
  state.convergence_check ??= !String(state.name ?? "").startsWith("spec-ralph-gate-");
  state.cycle_strategy ??= {};
  state.tags ??= [];
  state.ephemeral ??= false;
  state.gate_for ??= String(state.name ?? "").startsWith("spec-ralph-gate-") ? String(state.name).slice("spec-ralph-gate-".length) : null;
  state.gated_snapshots ??= {};
  state.proposal_gated ??= {};
  state.aux_seq ??= 0;
  // runs created before diff-scoped confirmation cycles keep re-reviewing the whole artifact
  state.confirmation_scope ??= "full";
  state.cycle_diffs ??= {};
  state.review_targets ??= {};
  state.server_version ??= null;
  state.carried_from ??= null;
  for (const v of Object.values(state.variants)) {
    v.behavior ??= null;
    v.attack_type ??= null;
    v.box ??= null;
    v.surfaces ??= [];
    v.setup ??= null;
    v.evidence_tier ??= null;
    v.turns ??= {};
    v.falsifier.observable_basis ??= null;
  }
  for (const f of state.findings) {
    f.adjudication_history ??= [];
    f.attestations ??= [];
    f.independent_reports ??= [];
    f.merged_into ??= null;
    f.proposed_by ??= null;
    f.proposal ??= null;
    f.variant_id ??= null;
    f.repro ??= null;
    f.adoption_evidence ??= null;
    f.scope ??= null;
    f.carried_from ??= null;
    f.reopens ??= f.reopened ? [f.reopened] : [];
    delete f.reopened;
    if (f.disposition && !DISPOSITIONS.includes(f.disposition)) {
      f.adjudication_history.push({ ts: nowIso(), disposition: f.disposition, note: f.disposition_note, cycle_fixed: f.cycle_fixed });
      f.disposition = null;
      f.disposition_note = "(invalid disposition cleared by migration)";
      f.cycle_fixed = null;
    }
  }
  for (const l of Object.values(state.lanes ?? {})) {
    l.results ??= [];
    l.aux_results ??= [];
    l.aux_tasks ??= [];
    // pre-1.9: one aux slot per lane -> a list of tasks, each with its own id
    if (l.aux) {
      state.aux_seq = (state.aux_seq ?? 0) + 1;
      l.aux_tasks.push({ id: `A-${String(state.aux_seq).padStart(3, "0")}`, ...l.aux });
    }
    delete l.aux;
  }
  // state written before the event order existed: derive it once from cycle plus timestamp (gate-model.mjs)
  G.stampLegacyOrder(state);
  for (const f of state.findings) f.fix_log ??= [];
  return state;
}

const laneBase = (name) => String(name).split("-")[0];
const votes = (role) => VOTING_ROLES.has(role);
const isAttack = (role) => role === "attack" || role === "advisory";

function requireLaneId(name) {
  if (typeof name !== "string" || !LANE_ID_RE.test(name))
    throw new ToolError(`invalid lane id "${String(name)}": <cli> or <cli>-<tag> with cli in ${LANES.join("|")}`);
  return name;
}

// Normalize a requested role against the run mode; legacy names map onto stances.
function normalizeRole(role, mode, lane) {
  if (role !== undefined && !ROLE_INPUTS.includes(role))
    throw new ToolError(`role must be one of ${ROLE_INPUTS.join("|")} (lane ${lane})`);
  if (role === "adversary") role = "verify";
  if (role === "advisory") role = "attack";
  if (!role) role = mode === "advisory" ? "attack" : "verify";
  if (mode === "adversary" && role === "attack")
    throw new ToolError(`lane ${lane}: attack stance only valid in combo/advisory modes`);
  if (mode === "advisory" && role !== "attack")
    throw new ToolError(`lane ${lane}: only the attack stance is valid in advisory mode`);
  return role;
}

const STANCE_GUIDANCE = {
  verify: "prompt MUST include the fix-ledger: check each fix genuine/PARTIAL/cosmetic; findings need severity + realism (EXPECTED|EDGE) + ref + one-line fix",
  discover: "prompt must be BLIND: artifact + constraints only — no ledger, no prior findings (anchoring guard); findings need severity + realism (EXPECTED|EDGE; only EXPECTED or a Stakes-class finding may be CRITICAL/MAJOR) + ref + one-line fix; CRITICAL/MAJOR need the triggering condition; say explicitly that ZERO supported findings is a valid result (no pressure to invent)",
  attack: "prompt gives the position/plan to break: top-5 attacks ranked by damage×likelihood in production, each with its realism (EXPECTED|EDGE) and the cheapest settling experiment; no verdict line",
  adversary: "legacy adversary role (verify-equivalent): include the fix-ledger",
  advisory: "legacy advisory role (attack-equivalent): ranked attacks, no verdict line",
};

// kind guard: review tools see only review runs, implementation tools (impl.mjs) only "implement" runs.
function loadRun(runId, { kind = "review" } = {}) {
  if (typeof runId !== "string" || !runId) throw new ToolError("run_id is required");
  const index = loadIndex();
  if (!Object.hasOwn(index, runId)) throw new ToolError(`unknown run_id "${runId}" (see list_runs)`);
  const entry = index[runId];
  let state;
  try {
    state = JSON.parse(fs.readFileSync(entry.state_path, "utf8"));
  } catch (err) {
    throw new ToolError(`state file unreadable for ${runId}: ${entry.state_path} (${err.message})`);
  }
  if (requireTrackerFormat(state, entry.state_path).run_id !== runId)
    throw new ToolError(`state file ${entry.state_path} holds run ${state.run_id}, not ${runId} — index entry is stale`);
  const actual = state.kind ?? "review";
  if (actual !== kind)
    throw new ToolError(`run ${runId} is ${actual === "implement" ? "an implementation run (use the spec-ralph tools: impl_status, route_wave, ...)" : "a review run"}, not a ${kind} run`);
  if (kind === "implement") {
    state.events ??= [];
    state.revision ??= 0; rememberCapture(state);
    return state;
  }
  const migrated = migrateState(state); markGoneCitations(migrated); rememberCapture(migrated); return migrated;
}

function spillEvents(reviewDir, runId, overflow) {
  if (!overflow.length) return true;
  try {
    fs.appendFileSync(
      path.join(reviewDir, "tracker-events-spill.jsonl"),
      overflow.map((e) => JSON.stringify({ run_id: runId, ...e })).join("\n") + "\n",
    );
    return true;
  } catch (err) {
    logErr(`review-tracker: event spill failed (events retained in tracker.json): ${err.message}`);
    return false;
  }
}

function saveRun(state) {
  fs.mkdirSync(path.dirname(state.tracker_file), { recursive: true });
  // the revision check and the write run under one per-tracker lock, so two processes cannot both pass the check
  return WS.withFileLock(`${state.tracker_file}.lock`, () => saveRunLocked(state), {
    waitMs: 5000,
    staleMs: 15000,
    busy: () => new ToolError("tracker.json is being written by another process — retry shortly"),
  });
}

function saveRunLocked(state) {
  // optimistic concurrency: refuse to clobber a tracker another process rewrote
  try {
    const current = requireTrackerFormat(JSON.parse(fs.readFileSync(state.tracker_file, "utf8")), state.tracker_file); // format first; one line, tests cite the lines below
    if (typeof current.revision === "number" && current.revision !== state.revision)
      throw new ToolError("tracker.json was modified by another process (revision changed) — reload and retry");
  } catch (err) {
    if (err instanceof ToolError) throw err;
    if (err.code !== "ENOENT") throw err;
  }
  // spill BEFORE splicing: on spill failure the events stay in tracker.json (audit never lost)
  const overflow = state.events.length > EVENTS_CAP ? state.events.slice(0, state.events.length - EVENTS_CAP) : [];
  if (overflow.length && spillEvents(path.dirname(state.tracker_file), state.run_id, overflow))
    state.events.splice(0, overflow.length);
  state.revision += 1;
  const entry = {
    name: state.name,
    mode: state.mode,
    base_dir: state.base_dir,
    state_path: state.tracker_file,
    created_at: state.created_at,
    status: state.status,
    ...(state.kind && state.kind !== "review" ? { kind: state.kind } : {}),
    ...(state.tags?.length ? { tags: state.tags } : {}),
    ...(state.close_reason ? { close_reason: state.close_reason.slice(0, 300) } : {}),
    ...(state.status === "closed" ? { empty: runWasEmpty(state) } : {}),
  };
  if (!indexEntryMatches(state.run_id, entry)) withIndexLock(() => {
    const index = loadIndex();
    if (!isDeepStrictEqual(index[state.run_id], entry)) { index[state.run_id] = entry; writeIndex(index); }
  });
  // unchanged index entry skips lock + fsync
  EXP.prepareCapture(state);
  atomicWrite(state.tracker_file, JSON.stringify(state, null, 2) + "\n");
  finishCapture(state); rememberCapture(state);
}

function finishCapture(state) {
  if (!state.experiment) return;
  EXP.drainCapture(state); rememberCapture(state);
  // Synchronous capture has no interleaving tracker mutations in this process.
  try { atomicWrite(state.tracker_file, JSON.stringify(state, null, 2) + "\n"); }
  catch (e) { logErr(`capture receipt persistence failed; durable pending queue will retry: ${e.message}`); }
}

function pushEvent(state, what) {
  const ev = { ts: nowIso(), cycle: state.cycle, what };
  state.events.push(ev);
  // The one place an implement run's events are pushed: its ready-work log (state.ready_log) follows every event, with
  // the event's own time. An event ready-time cannot classify changes nothing, and a failure here never fails the call.
  if (state.kind === "implement") {
    try {
      RT.recordEvent(state, what, ev.ts);
    } catch (err) {
      logErr(`ready_log not updated: ${err.message}`);
    }
  }
}

// The format of the state a tracker saves (it sits here, not by SERVER_VERSION, because tests cite the line numbers of the
// functions above): a run's saved state is read only by the format that wrote it. Raise this number only when saved state changes incompatibly (requireTrackerFormat refuses the rest).
const TRACKER_FORMAT = 1;
const PLUGIN_VERSION = pluginVersion(path.join(HERE, "..", "..", ".claude-plugin", "plugin.json"));

const captureStatusByRun = new Map();
function rememberCapture(state) {
  if (!state?.run_id) return;
  if (state.capture_status) {
    if (captureStatusByRun.size >= 1000 && !captureStatusByRun.has(state.run_id)) {
      captureStatusByRun.delete(captureStatusByRun.keys().next().value);
    }
    captureStatusByRun.set(state.run_id, state.capture_status);
  } else {
    captureStatusByRun.delete(state.run_id);
  }
}

let indexStatCache = null;
function cacheIndex(index) {
  try {
    const st = fs.statSync(INDEX_PATH);
    indexStatCache = { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, index: structuredClone(index) };
  } catch {
    indexStatCache = null;
  }
}
function indexEntryMatches(runId, entry) {
  try {
    const st = fs.statSync(INDEX_PATH);
    if (indexStatCache && indexStatCache.mtimeMs === st.mtimeMs && indexStatCache.size === st.size && indexStatCache.ino === st.ino) {
      return Object.hasOwn(indexStatCache.index, runId) && isDeepStrictEqual(indexStatCache.index[runId], entry);
    }
    const index = readIndexRaw();
    indexStatCache = { mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, index };
    return Object.hasOwn(index, runId) && isDeepStrictEqual(index[runId], entry);
  } catch {
    indexStatCache = null;
    return false;
  }
}

// Refuse a tracker another state format wrote, before anything is read from it or changed in it. Nothing is migrated or guessed.
function requireTrackerFormat(state, trackerPath) {
  const found = state?.tracker_format;
  if (found === TRACKER_FORMAT) return state;
  throw new ToolError(
    `tracker ${trackerPath} was written by state format ${found === undefined || found === null ? "none" : found} (server ${state?.server_version ?? "unknown"}); this server reads format ${TRACKER_FORMAT} only. The run is incompatible with this version: go back to the plugin version that created this run (${state?.server_version ?? "unknown"}) to continue it, or start a new run.`,
  );
}

function requireOpen(state) {
  if (state.status !== "open") throw new ToolError(`run ${state.run_id} is closed`);
}

function laneOrThrow(state, lane) {
  if (typeof lane !== "string" || !Object.hasOwn(state.lanes, lane))
    throw new ToolError(`unknown lane "${lane}"; lanes in this run: ${Object.keys(state.lanes).join(", ")}`);
  return state.lanes[lane];
}

function expandHome(p) {
  if (typeof p !== "string" || !p) throw new ToolError("path must be a non-empty string");
  return p === "~" || p.startsWith("~/") ? path.join(process.env.HOME ?? "", p.slice(1)) : p;
}

// Claude Code session scratchpads (/private/tmp/claude-<uid>/<project>/<session>/scratchpad/...)
// disappear with the session; a review run's evidence must outlive it.
function isSessionScratchpad(p) {
  return /\/claude-\d+\/[^/]+\/[^/]+\/scratchpad(\/|$)/.test(p);
}

function resolveAgainst(base, p) {
  const expanded = expandHome(p);
  const abs = path.isAbsolute(expanded) ? expanded : path.join(base, expanded);
  return path.normalize(abs);
}

function latestCycleResult(laneState, cycle) {
  const rs = laneState.results.filter((r) => r.cycle === cycle);
  return rs.length ? rs[rs.length - 1] : null;
}

// Parse the skill's FINAL LINE contract: strict exact match first; a lenient
// (case/space-insensitive) match is accepted but flagged as a contract drift.
function parseVerdictFromFile(outputFile) {
  let text;
  try {
    text = fs.readFileSync(outputFile, "utf8");
  } catch {
    return null;
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;
    let m = line.match(/^VERDICT: SHIP$/);
    if (m) return { verdict: "SHIP", must_fix: 0, strict: true };
    m = line.match(/^VERDICT: FIX-FIRST \((\d+) must-fix\)$/);
    if (m) return { verdict: "FIX-FIRST", must_fix: Number(m[1]), strict: true };
    m = trimmed.match(/^VERDICT:\s*SHIP$/i);
    if (m) return { verdict: "SHIP", must_fix: 0, strict: false };
    m = trimmed.match(/^VERDICT:\s*FIX-FIRST\s*\((\d+)\s*must-fix\)$/i);
    if (m) return { verdict: "FIX-FIRST", must_fix: Number(m[1]), strict: false };
    return { verdict: null, must_fix: null, strict: null }; // final non-empty line is not a verdict
  }
  return null; // empty file
}

// Parse the cross-examination contract from an aux-task output file:
//   ATTEST F-003: CONFIRM — evidence...
// One line per finding; unknown ids / stances are returned as rejects.
function parseAttestLines(outputFile) {
  let text;
  try {
    text = fs.readFileSync(outputFile, "utf8");
  } catch {
    return null;
  }
  const found = [];
  const rejects = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const m = line.match(/^ATTEST\s+(F-\d{3,}):\s*([A-Z-]+)(?:\s*[—–-]+\s*(.*))?$/i);
    if (!m) continue;
    const stance = m[2].toUpperCase();
    if (!ATTEST_STANCES.includes(stance)) {
      rejects.push(`${m[1]}: unknown stance ${m[2]}`);
      continue;
    }
    found.push({ finding_id: m[1].toUpperCase(), stance, evidence: (m[3] ?? "").trim() || null });
  }
  return { found, rejects, empty: !text.trim() };
}

// Consensus view of one finding. Two kinds of support are kept apart because
// they are not the same evidence: INDEPENDENT reports (another lane found the
// same defect blind — strong) vs prompted CONFIRMs (a lane agreed after being
// shown the claim — conditioned on it, weaker). Only evidenced CONFIRMs count
// as evidenced; only evidenced REFUTEs count at all.
function findingConsensus(f, state) {
  const others = f.attestations.filter((a) => a.lane !== f.lane && !a.superseded);
  const d = state?.reachability_rules ? G.defectOf(state, f.id) : null;
  const lowerRated = state?.reachability_rules ? (d ? G.lowerRatedLanes(state, d) : []) : null;
  const ratedMustFix = Boolean(d) && MUST_FIX.has(d.severity ?? d.severity_reported);
  // a re-report by a lane that had the original in its ledger is not independent
  const corroborates = (r) => r.blind !== false && !(ratedMustFix && (!MUST_FIX.has(r.severity) || lowerRated.includes(r.lane)));
  const independent = new Set(f.independent_reports.filter(corroborates).map((r) => r.lane));
  const confirms = new Set(others.filter((a) => a.stance === "CONFIRM").map((a) => a.lane));
  const evidencedConfirms = new Set(others.filter((a) => a.stance === "CONFIRM" && a.evidence && a.grade !== "read").map((a) => a.lane));
  const refutes = new Set(others.filter((a) => a.stance === "REFUTE" && a.evidence && a.grade !== "read").map((a) => a.lane));
  return {
    independent_by: [...independent],
    confirmed_by: [...confirms],
    evidenced_confirms_by: [...evidencedConfirms],
    refuted_by: [...refutes],
    has_repro: Boolean(f.repro),
    corroborated: independent.size > 0 || confirms.size > 0,
    contested: (independent.size > 0 || confirms.size > 0) && refutes.size > 0,
    ...(lowerRated ? { lower_rated_by: lowerRated } : {}),
  };
}

function ratingDisagreements(state, views) {
  return views
    .filter((d) => d.must_fix && (d.disposition === null || d.disposition === "ADOPTED"))
    .map((d) => ({ d, disagreement: G.ratingDisagreement(state, d) }))
    .filter((x) => x.disagreement)
    .map(({ d, disagreement }) => ({ finding_id: d.id, reports: disagreement.reports }));
}

// Corroboration plus the defect's fix state (from the defect view, never from the raw finding): what attest returns.
function consensusOf(state, f) {
  const d = G.defectOf(state, f.id);
  const att = d?.fix_attestation ?? null;
  return { ...findingConsensus(f, state), fix_attestation: att ? att.stance : null, fix_attested_by: att ? att.lane : null, fix_snapshot: att ? (att.snapshot ?? null) : null };
}

// ---------- gate math ----------
// verdict rule (v1.2): >=2/3 SHIP among voting lanes.
// consensus rule (v1.3): finding-level — every CRITICAL/MAJOR adjudicated;
// ADOPTED ones fixed AND attested FIXED by a lane that did not author the fix;
// declared verdicts are a calibration signal, never the gate input.

function computeGate(state, precomputedViews = null) {
  const cycle = state.cycle;
  const rule = state.gate_rule ?? "verdict";
  const out = {
    run_id: state.run_id,
    run_status: state.status,
    cycle,
    mode: state.mode,
    gate_rule: rule,
    confirmation_scope: state.confirmation_scope ?? "full",
    rule:
      state.mode === "advisory"
        ? "advisory: no gate (findings feed the operator)"
        : rule === "consensus"
          ? "consensus: all voting lanes final; every CRITICAL/MAJOR adjudicated; ADOPTED ones fixed and attested FIXED by a non-author lane"
          : ">=2/3 SHIP among voting lanes this cycle (dead lanes shrink the denominator)",
    voting: { denominator: 0, ship: 0, fix_first: 0, dead: [], pending: [], violated: [] },
    unadjudicated_must_fix: [],
    unresolved_must_fix: [],
    uncorroborated_must_fix: [],
    combo_insufficient: [],
    late_findings: [],
    not_blind_reviewed: [],
    gate: "HELD",
    reasons: [],
    warnings: [],
  };

  const laneEntries = Object.entries(state.lanes);
  const advisoryLanes = laneEntries.filter(([, l]) => isAttack(l.role));
  const adversaryLanes = laneEntries.filter(([, l]) => votes(l.role));
  const divergences = [];

  const classify = (name, l) => {
    // Status first: an in-flight or unresolved lane is pending regardless of
    // any earlier result this cycle (a re-assigned dead lane must not be
    // scored through its stale dead result).
    if (l.status === "assigned" || l.status === "unassigned") return { kind: "pending" };
    if (l.status === "violated") return { kind: "violated" };
    if (l.status === "dead") return { kind: "dead" };
    const r = latestCycleResult(l, cycle);
    if (!r || r.dead) return { kind: "dead" };
    if (r.verdict === "SHIP") return { kind: "ship" };
    if (r.verdict === "FIX-FIRST") {
      if (r.must_fix === 0) {
        divergences.push(name);
        return { kind: "ship" };
      }
      return { kind: "fix_first" };
    }
    return { kind: "no_verdict" };
  };

  if (state.mode !== "advisory") {
    for (const [name, l] of adversaryLanes) {
      const kind = classify(name, l).kind;
      if (kind === "pending") out.voting.pending.push(name);
      else if (kind === "violated") {
        out.voting.violated.push(name);
        out.voting.pending.push(name);
      } else if (kind === "dead") {
        out.voting.dead.push(name);
      } else {
        // returned this cycle: ship | fix_first | no_verdict (denominator buckets)
        out.voting.denominator += 1;
        if (kind === "ship") out.voting.ship += 1;
        else out.voting.fix_first += 1;
      }
    }

    const d = out.voting.denominator;
    const ship = out.voting.ship;
    const shipRuleHolds = d > 0 && ship * 3 >= 2 * d;
    if (out.voting.pending.length)
      out.reasons.push(
        `voting lanes not final this cycle: ${out.voting.pending.join(", ")}${
          out.voting.violated.length ? ` (contract violations: ${out.voting.violated.join(", ")})` : ""
        }`,
      );
    if (out.voting.pending.length === 0 && d === 0)
      out.reasons.push("no live voting lanes this cycle (all dead) — re-run lanes or run those lenses in-session");
    else if (rule === "verdict" && !shipRuleHolds && out.voting.pending.length === 0)
      out.reasons.push(`ship rule not met: ${ship}/${d} SHIP (need ${Math.ceil((2 * d) / 3)} of ${d})`);
    else if (rule === "consensus" && d > 0 && out.voting.pending.length === 0) {
      // declared verdicts are calibration only under the consensus rule
      const declared = out.voting.denominator - out.voting.fix_first;
      out.voting.declared_ship_rule_holds = shipRuleHolds;
      if (!shipRuleHolds)
        out.warnings.push(
          `calibration: declared verdicts ${declared}/${d} SHIP would not pass the legacy ship rule — the consensus gate decides, but note the divergence in the synthesis`,
        );
    }
    if (d === 1 && out.voting.pending.length === 0)
      out.warnings.push(
        "low-quorum denominator 1: remaining lanes suffice per the skill, but record the blind-spot risk in the synthesis",
      );
    if (divergences.length)
      out.warnings.push(
        `literal-verdict/rule divergence on ${divergences.join(", ")}: FIX-FIRST (0 must-fix) scored as SHIP-equivalent per the declared gate rule (zero CRITICAL/MAJOR)`,
      );

    if (state.mode === "combo") {
      for (const [name, l] of advisoryLanes) {
        if (l.status !== "returned" && l.status !== "dead")
          out.reasons.push(`combo: attack lane ${name} has not returned yet (framing-attack coverage incomplete)`);
      }
    }
  }

  // Success criteria: every CRITICAL/MAJOR explicitly adjudicated — in every mode. Everything below is decided over
  // the defect view (gate-model.mjs), never over a raw finding: a defect's severity, scope and state come from every
  // report of it, whatever path the report took (original, duplicate_of, link_duplicate, carry). Campaign mode: the
  // view holds only the variant under review.
  const allViews = precomputedViews ?? G.defectViews(state);
  const h = G.gateHolds(state, allViews);
  if (state.reachability_rules) out.rating_disagreements = ratingDisagreements(state, allViews);
  if (h.fix_lock_cycle) out.fix_lock_cycle = true;
  if (h.capped_non_blocking?.length) {
    out.capped_non_blocking = h.capped_non_blocking.map((d) => ({ id: d.id, severity: d.severity, severity_uncapped: d.severity_uncapped, capped_reason: d.capped_reason, title: findingTitle(d.root) }));
    out.warnings.push(`capped non-blocking (file them as known issues; they do not hold the gate): ${out.capped_non_blocking.map((d) => `${d.id}(${d.severity_uncapped}→${d.severity}, ${d.capped_reason})`).join(", ")}`);
  }
  out.unreconciled_reviews = h.unreconciled;
  out.deferred_review_risks = Object.entries(state.lanes ?? {}).flatMap(([lane, l]) => (l.results ?? []).flatMap((r) => (r.review_reconciliation?.findings ?? []).filter((f) => r.review_reconciliation.resolutions?.[f.local_id]?.disposition === "deferred").map((f) => ({ lane, cycle: r.cycle, ...f, resolution: r.review_reconciliation.resolutions[f.local_id] }))));
  if (out.deferred_review_risks.length) out.warnings.push(`retained deferred review risk: ${out.deferred_review_risks.map((r) => `${r.lane}/${r.local_id}: ${r.description}`).join("; ")}`);
  if (h.unreconciled.length) out.reasons.push(`${h.unreconciled.length} review findings/results await reconcile_review`);
  out.escalated_rejections = escalatedRejections(state);
  if (out.escalated_rejections.length)
    out.warnings.push(`rejected on the user's ruling with no runtime evidence: ${out.escalated_rejections.map((e) => e.id).join(", ")} — list them at approval`);
  // fixes the operator accepted in place of a FIXED attestation: listed, so the ruling is seen at the gate and at close
  out.operator_accepted_fixes = operatorAcceptedFixes(state);
  if (out.operator_accepted_fixes.length)
    out.warnings.push(
      `fixes accepted on the operator's ruling, with no FIXED attestation or receipt on the gated head: ${out.operator_accepted_fixes.map((e) => `${e.id}(fix ${e.fix}, accepted ${e.accepted_in_cycle === cycle ? "this cycle" : `cycle ${e.accepted_in_cycle}`})`).join(", ")} — list them at approval`,
    );
  const ids = (list) => list.map((d) => d.id);
  if (h.unadjudicated.length) {
    const again = h.unadjudicated.filter((d) => d.reported_again);
    out.reasons.push(
      `${h.unadjudicated.length} unadjudicated CRITICAL/MAJOR finding(s): ${ids(h.unadjudicated).join(", ")}${
        h.unadjudicated.some((d) => !d.root.lane) ? " (includes unattributed/operator findings — adjudicate them too)" : ""
      }${again.length ? ` (${ids(again).join(", ")}: reported again after being adjudicated — adjudicate again, force=true with a note)` : ""}`,
    );
  }
  out.unadjudicated_must_fix = ids(h.unadjudicated);

  if (rule === "consensus" && state.mode !== "advisory") {
    // finding-level resolution: ADOPTED must-fixes need a landed fix AND a FIXED attestation by a non-author lane,
    // both later than every report of the defect
    const unresolved = [];
    const staleMajor = [];
    // the revision being gated: what gate_status was told (plan review), else the cycle's snapshot (spec-ralph: the merged head)
    const gated = h.gated;
    out.gated_snapshot = gated;
    const fixedIn = (d) => (d.fix.cycle < 1 ? `in ${d.root.carried_from ?? "an earlier run"}` : `c${d.fix.cycle}`);
    const lanesOf = (reports) => [...new Set(reports.map((r) => r.lane ?? "operator"))].join("+");
    for (const d of h.adopted) {
      const att = d.fix_attestation;
      if (!d.fix) unresolved.push(`${d.id}(adopted, fix not landed)`);
      // a report later than the fix says it did not hold: no stored flag, the event order decides
      else if (d.rereported.length) unresolved.push(`${d.id}(adopted, fix not landed) [reported again by ${lanesOf(d.rereported)} after the ${fixedIn(d)} fix: land a new fix]`);
      else if (!att) unresolved.push(`${d.id}(fixed ${fixedIn(d)}, no FIXED attestation yet)`);
      else if (att.stance !== "FIXED") unresolved.push(`${d.id}(fix ${att.stance} per ${att.lane})`);
      else if (h.stale_critical.includes(d) || h.stale_major.includes(d)) {
        // A fix landed this cycle must be attested on the revision being gated: a later edit may have changed it.
        const what = `${d.id}(FIXED on ${att.snapshot ?? "no snapshot"}, gated revision is ${gated})`;
        if (h.stale_critical.includes(d)) unresolved.push(`${what} — re-attest on the gated revision`);
        else staleMajor.push(what);
      }
    }
    if (staleMajor.length)
      out.warnings.push(`MAJOR fixes from this cycle attested on an earlier revision: ${staleMajor.join(", ")} — re-attest them if they touch what changed since`);
    // A cycle that adopted new must-fixes gates a revision no lane has reviewed blind: the fixes are
    // attested, but nothing checked them for what they broke. The resolution is automatic: one more
    // (confirmation) cycle; at the cycle cap the run closes HELD with the residue instead.
    // Carried findings (create_run carry_from) are never new: an earlier run surfaced them.
    // A defect reported again this cycle after a fix had landed is new again.
    out.new_must_fix_this_cycle = ids(h.fresh);
    // Diff-scoped confirmation cycles review what changed, so a MAJOR found outside the diff is a defect the
    // earlier blind cycles missed, not one the latest edits caused. Once fixed and attested FIXED by a
    // non-author lane it is a late finding (listed at approval), not a reason for yet another cycle, which
    // would only re-run the same search. A CRITICAL (the highest severity any report gave it), and any must-fix
    // with one in-diff report, still holds. Late findings of earlier cycles stay listed: the approval record needs
    // all of them, whichever cycle opens the gate.
    out.late_findings = h.late.map((d) => ({ id: d.id, severity: d.severity, title: findingTitle(d.root) }));
    const capNext = capInfo(state).n < state.cycle_cap ? "next_cycle for a confirmation round" : "cycle cap reached: close_run with this residue (the gate stays HELD)";
    if (h.holding.length && h.confirmation)
      out.reasons.push(`cycle ${cycle} adopted ${h.holding.length} new CRITICAL/MAJOR (${ids(h.holding).join(", ")}): their fixes have had no blind review — ${capNext}`);
    // A fix is confirmed only by a review of a revision that contains it: a returned review by a voting lane whose
    // review target (the cycle's frozen diff, or for a whole-artifact review the artifact as dispatched) was declared
    // after the fix in the event order. Decided here, from the events, so no ordering of gate_status, propose,
    // attest and assign calls gets a fix past the gate unreviewed. Late findings are exempt (the owner's rule).
    out.unconfirmed_must_fix = h.confirmation ? ids(h.uncovered) : [];
    // the last cycle the cap allows, diff-scoped: resolved new fixes ended without a blind review (see gateHolds)
    out.not_blind_reviewed = h.not_blind_reviewed.map((d) => ({ id: d.id, severity: d.severity, title: findingTitle(d.root) }));
    if (h.not_blind_reviewed.length)
      out.warnings.push(
        `not blind-reviewed (the cap leaves no cycle for a review of these fixes; fixed and attested FIXED by a non-author lane): ${ids(h.not_blind_reviewed).join(", ")} — name them in the approval record`,
      );
    const uncovered = h.uncovered.filter((d) => !h.holding.includes(d));
    if (uncovered.length && h.confirmation)
      out.reasons.push(
        `${uncovered.length} fix(es) not covered by a review of the gated revision (${ids(uncovered).join(", ")}): no returned review was pointed at a revision declared after the fix landed — ${capNext}`,
      );
    if (h.late.length)
      out.warnings.push(
        `late findings (reported outside a confirmation cycle's diff, fixed and attested FIXED; they do not hold the gate): ${ids(h.late).join(", ")} — list them at approval`,
      );
    // the confirming reviews read an earlier revision than the one gated: fixes landed since (late findings, MINORs) are unreviewed
    const reviewed = [...new Set(G.reviewsOf(state).filter((r) => r.cycle === cycle).map((r) => r.snapshot))];
    if (h.confirmation && gated && reviewed.length && reviewed.every((sn) => sn && sn !== gated))
      out.warnings.push(`the gated revision ${gated} is not the one this cycle's lanes reviewed (${reviewed.join(", ")}): edits made since then have had no review`);
    // Jev annotation (if run): a FIXED attestation whose evidence does not show the failure resolved. An operator's
    // acceptance carries a ruling, not evidence, so there is nothing for Jev to judge.
    const weakFixed = h.adopted.filter((d) => d.fix_attestation?.stance === "FIXED" && !d.accepted_by_operator && jev.evidenceVerdict(d.fix_attestation) === false).map((d) => `${d.id}(${d.fix_attestation.lane})`);
    if (weakFixed.length)
      out.warnings.push(`Jev: FIXED attestations whose evidence does not show the failure resolved: ${weakFixed.join(", ")} — ask for a re-test or a concrete check`);
    out.unresolved_must_fix = unresolved;
    if (unresolved.length)
      out.reasons.push(`${unresolved.length} ADOPTED CRITICAL/MAJOR not verified fixed: ${unresolved.join(", ")}`);
    // single-lane must-fixes nobody else has examined: a warning, not a hold (the operator may test empirically)
    const uncorroborated = h.must_fix.filter((d) => {
      const f = d.root;
      if (!f.lane) return false;
      const c = findingConsensus(f, state);
      return !c.corroborated && !d.fix_attestation && f.attestations.filter((a) => a.lane !== f.lane).length === 0;
    });
    out.uncorroborated_must_fix = ids(uncorroborated);
    if (uncorroborated.length)
      out.warnings.push(
        `uncorroborated single-lane CRITICAL/MAJOR: ${ids(uncorroborated).join(", ")} — cross-examine (attest) or settle empirically before relying on them`,
      );
  }

  if (state.mode === "combo") {
    const advisoryIds = new Set(advisoryLanes.map(([n]) => n));
    // a must-fix an attack lane reported, dismissed as STALE
    const insufficient = h.defects.filter((d) => d.reported_must_fix && d.disposition && !COMBO_SUFFICIENT.includes(d.disposition) && d.reports.some((r) => advisoryIds.has(r.lane)));
    out.combo_insufficient = insufficient.map((d) => `${d.id}(${d.disposition})`);
    if (insufficient.length)
      out.reasons.push(
        `combo: attack-lane CRITICAL/MAJOR ${ids(insufficient).join(", ")} carry ${insufficient
          .map((d) => d.disposition)
          .join("/")} — the skill requires ADOPTED or ADJUDICATED-INVALID (STALE is insufficient)`,
      );
  }

  // lens coverage that moved in-session this cycle: the orchestrator reviewed its own work there
  out.coverage_not_independent = laneEntries
    .filter(([, l]) => {
      const r = latestCycleResult(l, cycle);
      return r?.abandoned && !r.failed_over_to && !r.sat_out;
    })
    .map(([n, l]) => `${n}(${l.role}${l.lens ? `: ${l.lens}` : ""})`);
  if (out.coverage_not_independent.length)
    out.warnings.push(
      `coverage not independent this cycle — these lenses ran in-session, not on another vendor: ${out.coverage_not_independent.join(", ")}`,
    );

  if (state.runtime) {
    out.runtime_claims = reviewRuntimeStatus(state, allViews);
    const blocked = out.runtime_claims.filter((item) => !item.build_obligation && ["pending", "blocked"].includes(item.status));
    if (blocked.length) out.reasons.push(`OrbStack evidence pending for ${blocked.map((item) => item.claim).join(", ")}`);
  }
  if (state.mode === "advisory") {
    out.gate = h.unreconciled.length || out.runtime_claims?.some((item) => !item.build_obligation && ["pending", "blocked"].includes(item.status)) ? "HELD" : "N/A";
    out.reasons.push("advisory mode: gate is the operator's judgment; adjudicate findings, then decide");
  } else {
    out.gate = out.reasons.length === 0 ? "OPEN" : "HELD";
  }

  const cap = capInfo(state);
  if (cap.n >= state.cycle_cap && out.gate === "HELD")
    out.warnings.push(
      `${cap.label} is the last allowed by cap ${state.cycle_cap}: if it does not gate, close_run with the unresolved findings as residue (next_cycle refuses past the cap)`,
    );
  return out;
}

// ---------- tools ----------

function requireString(v, what, { max = 4000 } = {}) {
  if (typeof v !== "string" || !v.trim()) throw new ToolError(`${what} must be a non-empty string`);
  if (v.length > max) throw new ToolError(`${what} exceeds ${max} chars`);
  return v;
}

function requireBoolTrue(v, what) {
  if (v === undefined || v === true) return v === true;
  throw new ToolError(`${what} must be boolean true if provided (strings are not accepted)`);
}

function requireInt(v, what, { min = -Infinity } = {}) {
  if (!Number.isInteger(v) || v < min) throw new ToolError(`${what} must be an integer${min !== -Infinity ? ` >= ${min}` : ""}`);
  return v;
}

// A lane deliberately not run this cycle (a strategy or scope decision, not a failure): it leaves
// the gate's pending set like a dead lane, and is not reported as lens coverage lost to in-session work.
function sitOutLane(state, name, why) {
  const l = state.lanes[name];
  l.results.push({ cycle: state.cycle, abandoned: true, sat_out: true, dead: true, verdict: null, must_fix: null, exit_code: null, contract_ok: true, verdict_source: why, output_file: null, task: null, returned_at: nowIso() });
  l.status = "dead";
  l.task = null;
}

function gatedSnapshot(state) {
  return G.gatedSnapshotOf(state);
}

const oneLine = (s, max) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const findingTitle = (f) => oneLine(String(f.description ?? "").split("\n")[0], 120);

// The defect views a run's decisions read (gate-model.mjs): one per live root; campaign mode sees the variant under review.
function defectsInScope(state) {
  return G.defectViews(state).filter((d) => state.cycle_scope !== "variant" || d.root.variant_id === state.current_variant);
}

// Resolve a finding id to its live root (merged findings resolve to the finding that carries them). Every ledger
// operation that targets a finding goes through here, so a report, adjudication, fix or attestation aimed at a
// merged alias lands on the defect, not on a discarded entry.
function liveFinding(state, id) {
  const f = typeof id === "string" ? G.liveRoot(state.findings, id) : null;
  if (!f) throw new ToolError(`unknown finding_id ${id}`);
  return f;
}

// History only; no decision reads it. The gate derives "the fix did not hold" from the event order (a live report
// later than the fix: gate-model rereported). When an operation is what puts a report after a landed fix, this
// records who and when for the ledger's readers and returns the text the tool hands back.
function noteReopen(state, root, wasLanded, by, scope) {
  if (!wasLanded) return null;
  const d = G.defectOf(state, root.id);
  if (!d || !d.fix || !d.rereported.length) return null;
  root.reopens.push({ cycle: state.cycle, by, scope: scope ?? null, ts: nowIso() });
  pushEvent(state, `reopened ${root.id}: ${by} reports it after its fix landed`);
  return `reopened ${root.id}: ${by} reports the defect after its fix landed, so the fix did not hold — land a new fix (adjudicate ADOPTED cycle_fixed=${state.cycle}) and get a FIXED attestation from a lane that did not author it. A report that is wrong is adjudicated ADJUDICATED-INVALID on its own, not linked`;
}

// The fix ledger as text for verify lanes ({{LEDGER}}): every defect with its state, carried ones marked.
function ledgerText(state) {
  const live = defectsInScope(state);
  if (!live.length) return "empty";
  return live
    .map((d) => {
      const f = d.root;
      const att = d.fix_attestation;
      const st =
        d.disposition === null
          ? d.reported_again
            ? `open, reported again after being adjudicated ${f.disposition}`
            : "open, unadjudicated"
          : d.disposition !== "ADOPTED"
            ? d.disposition
            : !d.fix_landed
              ? "ADOPTED, fix not landed"
              : att
                ? `ADOPTED, fixed, attested ${att.stance} by ${att.lane}`
                : "ADOPTED, fixed, not attested yet";
      const again = d.rereported.length ? `, reopened by ${[...new Set(d.rereported.map((r) => r.lane ?? "operator"))].join("+")}` : "";
      const carried = `${f.carried_from ? `, carried from earlier run ${f.carried_from}` : ""}${again}`;
      const scope = d.scope_recorded ? `, ${d.scope === "in_diff" ? "in the diff" : "outside the diff"}` : "";
      return `- ${f.id} ${d.severity ?? d.severity_reported} [${st}${carried}${scope}]${f.ref ? ` ${f.ref}` : ""}: ${oneLine(f.description, 400)}${f.fix ? ` Fix: ${oneLine(f.fix, 240)}` : ""}${
        att?.evidence ? ` Evidence: ${oneLine(att.evidence, 240)}` : ""
      }${
        f.disposition_note ? ` Note: ${oneLine(f.disposition_note, 200)}` : ""
      }`;
    })
    .join("\n");
}

// The plan diff a confirmation cycle reviews (diff runs only; null = this cycle reviews the whole artifact).
function cycleDiff(state, cycle = state.cycle) {
  return state.confirmation_scope === "diff" ? (state.cycle_diffs?.[String(cycle)] ?? null) : null;
}

// Any review lane dispatched this cycle (in flight, returned, dead or violated; sat-out and retired lanes do not count).
const reviewLaneOut = (state) =>
  Object.values(state.lanes).some((l) => !l.replaced_by && !latestCycleResult(l, state.cycle)?.sat_out && (l.status !== "unassigned" || l.results.some((r) => r.cycle === state.cycle)));

// Declare what this cycle's lanes are pointed at (gate-model review targets): the diff's target revision in a
// diff-scoped cycle, else the cycle's snapshot. A fix is confirmed only by a review whose target was declared after it.
function declareCycleTarget(state) {
  const d = cycleDiff(state);
  return G.declareReviewTarget(state, state.cycle, { snapshot: d ? d.to : (state.snapshots[String(state.cycle)] ?? null), from: d?.from ?? null, to: d?.to ?? null });
}

// The cycle's diff names what its lanes will review. Until a review lane is dispatched, the revision gate_status
// records (hash-checked) is what they will read: the propose strategy applies its fixes after next_cycle and before
// the narrow review, and a diff frozen at next_cycle would leave them out. So a newly gated revision moves the diff's
// target (and the cycle's snapshot) there and declares the review target again, after those fixes; the same revision
// recorded again after a later fix re-declares it too. Once a review lane is out, the diff stays what it reviewed
// (the gate then holds every fix that landed after the target was declared: computeGate's uncovered check, which is
// what safety rests on; this helper only saves a cycle). Findings of this cycle tagged before the move keep their
// tag but it no longer counts (gate-model: a scope tag counts only against the diff it was given for).
// Returns the cycle's diff when it was declared again, else null.
function retargetCycleDiff(state) {
  if (state.confirmation_scope !== "diff" || (state.cycle < 2 && !cycleDiff(state)) || state.cycle_scope === "variant") return null;
  if (reviewLaneOut(state)) return null;
  const cur = String(state.cycle);
  const from = state.cycle_diffs[cur]?.from ?? state.snapshots[String(state.cycle - 1)] ?? null;
  const to = state.gated_snapshots[cur] ?? null;
  const fromFile = snapshotCopy(state.base_dir, from);
  const toFile = snapshotCopy(state.base_dir, to);
  if (!fromFile || !toFile) return null;
  const moved = state.cycle_diffs[cur]?.to !== to;
  const target = state.review_targets[cur];
  const fixed = G.latestFixSeq(state);
  if (!moved && target && !(fixed !== null && fixed > target.seq)) return null;
  state.snapshots[cur] = to;
  state.cycle_diffs[cur] = { from, to, cmd: `diff -u ${shq(fromFile)} ${shq(toFile)}` };
  declareCycleTarget(state);
  pushEvent(state, `cycle ${cur} reviews the plan diff ${from.slice(0, 12)}..${to.slice(0, 12)} (revision gated before any review lane was dispatched)`);
  return state.cycle_diffs[cur];
}

// The propose strategy's applied fixes: ADOPTED must-fixes whose expert-authored proposal landed in the plan this cycle.
function appliedProposalDefects(state) {
  return defectsInScope(state).filter((d) => d.must_fix && d.disposition === "ADOPTED" && d.root.proposal && d.fix && d.fix.cycle === state.cycle);
}
const appliedProposals = (state) => appliedProposalDefects(state).map((d) => d.id).sort();

// A propose cycle of a diff run should record the revision the proposals produced (gate_status snapshot +
// artifact_path, hash-checked) before any review lane is assigned: the narrow review reads that revision, so its diff
// target has to be it. Needed while an applied proposal's fix is later than the cycle's review target and no review
// lane is out yet (once one is, the diff cannot move: the gate holds those fixes for the next cycle instead).
// A convenience that saves a cycle: the gate's uncovered check is what keeps an unreviewed fix from passing.
function proposalGateNeeded(state) {
  if (state.confirmation_scope !== "diff" || (state.cycle < 2 && !cycleDiff(state)) || state.cycle_scope === "variant") return false;
  if (!cycleDiff(state)) return false; // a cycle that re-reviews the whole plan (no stored copies) has no diff to move
  if ((state.cycle_strategy?.[String(state.cycle)] ?? "review") !== "propose") return false;
  if (reviewLaneOut(state)) return false;
  const target = state.review_targets[String(state.cycle)];
  return appliedProposalDefects(state).some((d) => !(target && target.seq > d.fix.seq));
}

// This cycle's prompt skeletons for the lanes still in play (a diff-scoped cycle's discover skeleton carries the diff command).
function cycleSkeletons(state) {
  return Object.fromEntries(
    Object.entries(state.lanes)
      .filter(([, l]) => !l.replaced_by && !latestCycleResult(l, state.cycle)?.sat_out)
      .map(([n, l]) => [n, skeletonFor(state, l.role, l.lens, n)]),
  );
}

// Prompt skeleton for a lane in the current cycle: a diff-scoped cycle's discover skeleton carries the diff command.
const fixLocked = (state, cycle = state.cycle) => state.monotonic_gate === true && Boolean(state.fix_lock_cycles?.[String(cycle)]);
function skeletonFor(state, role, lens, lane) {
  const stage = state.skeleton_stage ?? "ralplan";
  return reviewSkeleton({ stage, role, lens, lane, planDiffCmd: stage === "ralplan" ? cycleDiff(state)?.cmd : undefined, servers: laneServersFor(state, role).map(([n]) => n), reachability: state.reachability_rules === true, monotonicGate: state.monotonic_gate === true, fixOnly: state.monotonic_gate === true && stage === "gate" && fixLocked(state), planAdherence: state.plan_adherence === true, cheatList: state.cheat_list === true, defectLenses: state.defect_lenses === true });
}

const isGateOfCheatListBuild = ({ gate_for: build, skeleton_stage: stage }) =>
  stage === "gate" && build !== undefined && loadRun(build, { kind: "implement" }).cheat_list === true;

function runHasDefectLenses(stage, build) {
  if (stage !== "gate") return stage === "ralplan";
  if (build === undefined) return false;
  try { return loadRun(build, { kind: "implement" }).defect_lenses === true; } catch { return false; }
}

// Every skeleton handed out is also written to <base_dir>/review-run/<run_id>/c<N>/skeletons/<lane>.md, so the caller
// copies the file into the lane's prompt instead of re-typing several KB from a tool result (a mistyped sentinel or
// placeholder is refused at assign_task). The file is the skeleton only: the prompt file stays the caller's.
function skeletonFile(baseDir, runId, cycle, lane, text) {
  const file = path.join(baseDir, "review-run", runId, `c${cycle}`, "skeletons", `${laneSlug(lane)}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}
function skeletonEntry(state, lane, text) {
  return { prompt_skeleton: text, prompt_skeleton_file: skeletonFile(state.base_dir, state.run_id, state.cycle, lane, text) };
}
function skeletonsEntry(state, skeletons) {
  const files = Object.fromEntries(Object.entries(skeletons).map(([n, t]) => [n, skeletonFile(state.base_dir, state.run_id, state.cycle, n, t)]));
  return { prompt_skeletons: skeletons, prompt_skeleton_files: files };
}

// Snapshot copies live at <base_dir>/review-run/snapshots/<sha256>.md, shared by every run on that base_dir
// (content-addressed, so a restarted run can diff against an earlier run's copy).
const SHA256_RE = /^[0-9a-f]{64}$/i;
function snapshotCopy(baseDir, snapshot) {
  if (typeof snapshot !== "string" || !SHA256_RE.test(snapshot)) return null;
  const p = path.join(baseDir, "review-run", "snapshots", `${snapshot.toLowerCase()}.md`);
  return fs.existsSync(p) ? p : null;
}

// What counts as "no code" for a plan review: every tracked or untracked (not ignored) file of every baseline repo is the
// plan, a spec or another doc. Anything else, an unreadable repo included, keeps the OrbStack evidence contract.
const PLAN_ONLY_DIRS = new Set([".claude", ".spec-ralph", "review-run"]);
const PLAN_ONLY_NAMES = /^(?:\.gitignore|\.gitattributes|\.editorconfig|\.spec-workspace\.json|LICEN[CS]E(?:\.[^/]*)?|COPYING)$/i;
const PLAN_ONLY_EXT = /\.(?:md|markdown|mdx|txt|rst|adoc)$/i;
const planOnlyFile = (rel) => PLAN_ONLY_DIRS.has(rel.split("/")[0]) || PLAN_ONLY_NAMES.test(rel.split("/").at(-1)) || PLAN_ONLY_EXT.test(rel);
function noCodeReason(repos) {
  const seen = [];
  for (const repo of repos) {
    const out = spawnSync("git", ["-C", repo.dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" });
    if (out.status !== 0) return null;
    const files = out.stdout.split("\0").filter(Boolean);
    if (files.some((f) => !planOnlyFile(f))) return null;
    seen.push(`${repo.alias ?? repo.dir} holds ${files.length ? files.map((f) => f).slice(0, 5).join(", ") + (files.length > 5 ? ` and ${files.length - 5} more` : "") : "no files"}, all plan, spec or doc files`);
  }
  return `no code at the reviewed revision (${seen.join("; ")}): there is no code to deploy, so findings are adjudicated and fixes attested against the plan text`;
}

function continuationDiff(source, { baseDir, stored, snapshot, lanes, confirmationScope, runtimeBaseline }) {
  if (!source || !stored || confirmationScope !== "diff" || source.confirmation_scope !== "diff" ||
      source.skeleton_stage !== "ralplan" || source.gate_at_close?.gate !== "HELD" ||
      capInfo(source).n < source.cycle_cap || source.artifact_path !== stored.artifact_path ||
      !isDeepStrictEqual(source.runtime_baseline, runtimeBaseline)) return null;

  const target = source.review_targets?.[source.cycle];
  if (!target?.snapshot || target.snapshot === snapshot) return null;
  const comparable = (roster) => Object.entries(roster)
    .filter(([, lane]) => !lane.replaced_by)
    .map(([name, lane]) => [name, lane.role, lane.lens]).sort(([a], [b]) => a.localeCompare(b));
  if (!isDeepStrictEqual(comparable(source.lanes), comparable(lanes))) return null;

  const reviews = G.reviewsOf(source).filter((review) => review.cycle === source.cycle &&
    review.snapshot === target.snapshot &&
    (target.from ? review.target_seq === target.seq && review.from === target.from : review.assigned_seq >= target.seq));
  // attack lanes never vote (gate-model VOTING_ROLES; reviewsOf skips them), so requiring their review here refused every combo run
  const voting = Object.entries(source.lanes).filter(([, lane]) => !lane.replaced_by && ["discover", "verify", "adversary"].includes(lane.role));
  if (!voting.some(([, lane]) => lane.role === "discover") ||
      voting.some(([name]) => !reviews.some((review) => review.lane === name))) return null;
  const unconfirmed = new Set(source.gate_at_close.unconfirmed_must_fix ?? []);
  if (G.defectViews(source).some((defect) => unconfirmed.has(defect.id) && !(defect.fix?.seq > target.seq))) return null;

  try {
    const from = snapshotCopy(source.base_dir, target.snapshot);
    if (!from) return null;
    const fromCopy = storeSnapshot(baseDir, target.snapshot, from).copy;
    return { from: target.snapshot, to: snapshot, cmd: `diff -u ${shq(fromCopy)} ${shq(stored.copy)}` };
  } catch {
    return null;
  }
}

// Verify that artifact_path hashes to the snapshot (sha256 of the bytes, as `shasum -a 256`) and keep a copy.
function storeSnapshot(baseDir, snapshot, artifactPath) {
  const file = resolveAgainst(baseDir, expandHome(requireString(artifactPath, "artifact_path")));
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (err) {
    throw new ToolError(`artifact_path unreadable: ${file} (${err.message})`);
  }
  const sha = crypto.createHash("sha256").update(buf).digest("hex");
  if (sha !== String(snapshot).toLowerCase())
    throw new ToolError(
      `artifact_path ${file} hashes to ${sha}, not snapshot ${snapshot}: the snapshot must be the file's sha256 (shasum -a 256 <plan> | cut -d' ' -f1), recomputed after the last edit`,
    );
  const dir = path.join(baseDir, "review-run", "snapshots");
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${sha}.md`);
  let copy;
  try { copy = fs.readFileSync(dest); } catch (err) { if (err.code !== "ENOENT") throw err; }
  if (!copy?.equals(buf)) atomicWrite(dest, buf);
  return { artifact_path: file, copy: dest };
}

// create_run carry_from: the source run's findings, ids/severities/dispositions/attestations/notes intact.
// Cycle numbers are re-based below this run's cycle 1 (source cycle k -> k - (source cycles + 1)) and sequence
// numbers below this run's first event, so every rule here sees them as earlier work, in their original order, and
// an attestation or review made in this run always counts as after a carried fix. gate-model's rebaseCarried is the
// ONE function that rebases every cycle- and seq-numbered field; the source numbers stay as metadata
// (carried_cycles, source_cycle, source_cycle_fixed).
function carryFindings(src) {
  const cycleShift = -((src.cycle ?? 1) + 1);
  const seqShift = -((Number.isFinite(src.event_seq) ? src.event_seq : 0) + 1);
  const ratings = G.reconciledRatings(src);
  return src.findings.map((f0) => {
    const f = structuredClone(f0);
    f.carried_from = src.run_id;
    const carriedRatings = ratings.filter((r) => r.finding_id === f0.id).map(({ lane, severity, realism }) => ({ lane, severity, realism }));
    if (carriedRatings.length) f.carried_ratings = carriedRatings;
    else delete f.carried_ratings;
    if (f0.coverage === true) f.every_report_marked = everyReportMarkedCoverage(src, G.defectOf(src, f0.id));
    // Proposal ownership without a proposal is an unfinished task of the source run, and tasks do not carry: with it
    // kept, this run would never assign the proposal again and next_action had nothing to offer for the finding.
    if (!f.proposal) f.proposed_by = null;
    return G.rebaseCarried(f, cycleShift, seqShift);
  });
}

// the counter that cycle_cap bounds: whole-run cycles, or review rounds within the current variant
function capInfo(state) {
  return G.capCounter(state);
}

// Shared by next_cycle and register_variant: in-flight guards, convergence entry, lane reset.
function advanceCycle(state, params) {
  // a returned review's findings are scoped to its cycle: advancing would drop the unreconciled ones from every gate
  const unreconciled = G.reviewIssues(state);
  if (unreconciled.length)
    throw new ToolError(`${unreconciled.length} returned review finding(s) await reconciliation (${unreconciled.slice(0, 5).map((u) => `${u.lane}${u.local_id ? `:${u.local_id}` : ""} ${u.reason}`).join("; ")}): reconcile_review every one before advancing the cycle`);
  const inFlight = Object.entries(state.lanes).filter(([, l]) => l.status === "assigned").map(([n]) => n);
  if (inFlight.length && params.force !== true)
    throw new ToolError(`lanes still in flight: ${inFlight.join(", ")} — record their results first, or pass force=true (logged)`);
  if (inFlight.length) pushEvent(state, `cycle advance forced past in-flight lanes: ${inFlight.join(", ")}`);
  const auxInFlight = Object.entries(state.lanes).flatMap(([n, l]) => l.aux_tasks.map((t) => `${n}(${t.kind} ${t.id})`));
  if (auxInFlight.length && params.force !== true)
    throw new ToolError(`aux tasks still in flight: ${auxInFlight.join(", ")} — record them first, or pass force=true (logged)`);
  for (const l of Object.values(state.lanes)) {
    for (const t of l.aux_tasks) l.aux_results.push({ ...t, abandoned: true, exit_code: null, returned_at: nowIso() });
    l.aux_tasks = [];
  }
  const carry = Object.entries(state.lanes)
    .filter(([, l]) => l.status === "unassigned" || l.status === "dead" || l.status === "violated")
    .map(([n, l]) => `${n}(${l.status})`);
  // convergence: new must-fixes surfaced this cycle vs the previous one, counted over the defect view: distinct
  // defects (a merged re-report counts with its root, one reported again after a fix counts again), carried ones
  // never. Diff runs count outside-diff ones apart: a late find in old text is not a sign the edits are diverging.
  const leaving = state.cycle;
  const { new_must_fix: newMustFix, outside_diff: outsideDiff } = G.convergenceCount(state, leaving);
  const declared = Object.values(state.lanes)
    .map((l) => latestCycleResult(l, leaving))
    .reduce((n, r) => n + (r && Number.isInteger(r.must_fix) ? r.must_fix : 0), 0);
  state.convergence.push({ cycle: leaving, new_must_fix_findings: newMustFix, ...(outsideDiff ? { outside_diff_must_fix: outsideDiff } : {}), declared_must_fix_total: declared });
  const prev = state.convergence.length >= 2 ? state.convergence[state.convergence.length - 2] : null;
  state.cycle += 1;
  if (params.snapshot !== undefined) state.snapshots[String(state.cycle)] = params.snapshot;
  for (const l of Object.values(state.lanes)) {
    l.status = "unassigned";
    l.task = null;
    if (l.replaced_by) {
      // a failed-over lane stays retired: its backup holds the lens from here on
      l.results.push({ cycle: state.cycle, abandoned: true, failed_over_to: l.replaced_by, dead: true, verdict: null, must_fix: null, exit_code: null, contract_ok: true, verdict_source: `retired: ${l.replaced_by} holds this lens`, output_file: null, task: null, returned_at: nowIso() });
      l.status = "dead";
    }
  }
  declareCycleTarget(state); // next_cycle declares it again once the cycle's plan diff is known
  pushEvent(state, `advanced to cycle ${state.cycle}${params.snapshot ? ` on snapshot ${params.snapshot}` : ""} (cycle ${leaving}: ${newMustFix} new CRITICAL/MAJOR, declared must-fix ${declared})`);
  return { leaving, newMustFix, declared, carry, prev };
}

const runtimeStore = Orb.deploymentStore(STATE_DIR);
function reviewDeploymentTarget(state) {
  const key = `review:${state.cycle}:${gatedSnapshot(state) ?? "-"}`;
  if (state.gate_for) {
    const build = loadRun(state.gate_for, { kind: "implement" });
    const latest = build.waves.at(-1);
    const snapshot = gatedSnapshot(state);
    if (latest?.merge?.head_sha !== snapshot) {
      // name the way forward: the gate run reviews an older head than the build's newest wave
      const where = `this gate run reviews cycle ${state.cycle} at ${snapshot ?? "no snapshot"}`;
      if (latest && !latest.merge) {
        throw new ToolError(`review snapshot differs from the current merged wave: wave ${latest.n} has not merged yet (${where}). A deployment of one of its lanes belongs to the build: start_deployment with run_id ${build.run_id} and that lane_id. For the gate, record_wave_merge first; open_wave_gate then moves this run to the merged head`,
          [{ tool: "start_deployment", args: { run_id: build.run_id }, needs: "the lane_id of the lane to deploy" }]);
      }
      if (latest && latest.gate_cycle == null) {
        if (latest.merge?.all_checks_passed === false) {
          throw new ToolError(`review snapshot differs from the current merged wave: wave ${latest.n} merged at ${latest.merge.head_sha} with failing checks (${where}). To take receipts on the merged head or an original base for replace_finding_check before retry_wave_verification, call start_deployment with run_id ${build.run_id} (and base_sha / task_id for the base); open_wave_gate moves the gate run once the merge passes`,
            [{ tool: "start_deployment", args: { run_id: build.run_id } }]);
        }
        throw new ToolError(`review snapshot differs from the current merged wave: wave ${latest.n} merged at ${latest.merge.head_sha} after this run's cycle was opened (${where}). open_wave_gate with run_id ${build.run_id} moves the gate run to the merged head; then make this call again`,
          [{ tool: "open_wave_gate", args: { run_id: build.run_id } }]);
      }
      throw new ToolError(`review snapshot differs from the current merged wave: wave ${latest?.n ?? "-"} merged at ${latest?.merge?.head_sha ?? "-"} (${where}). For the merged head itself, start_deployment with run_id ${build.run_id} and no lane_id`,
        [{ tool: "start_deployment", args: { run_id: build.run_id } }]);
    }
    return { ...implRuntimeTarget(build), key };
  }
  return { ...state.runtime_baseline, key };
}

function readPlanFile(state, file = state.artifact_path) {
  if (state.gate_for || !file) return null;
  try {
    const bytes = fs.readFileSync(file);
    return { text: bytes.toString("utf8"), sha256: crypto.createHash("sha256").update(bytes).digest("hex") };
  } catch {}
  return null;
}

function parsePlan(text) {
  try { return { text, pins: new Set(planRuntimePins(text).map((pin) => pin.id)) }; } catch {}
  return null;
}

function gatedPlan(state, file = readPlanFile(state)) {
  return file && file.sha256 === gatedSnapshot(state) ? parsePlan(file.text) : null;
}

function storedGatedPlan(state) {
  return gatedPlan(state, readPlanFile(state, snapshotCopy(state.base_dir, gatedSnapshot(state))));
}

const isDeployedPlanReview = (state) => Boolean(state.runtime) && !state.gate_for && (state.skeleton_stage ?? "ralplan") === "ralplan";

const adoptedOnPlanLine = (state, f) => f.plan_adoption === true && isDeployedPlanReview(state);

function gatedPlanPins(state) {
  return gatedPlan(state)?.pins ?? new Set();
}

function memoizedGatedPlan(state, memo) {
  if (!Object.hasOwn(memo, "plan")) memo.plan = gatedPlan(state);
  return memo.plan;
}

function deployedReviewPlan(state, memo) {
  return isDeployedPlanReview(state) ? memoizedGatedPlan(state, memo) : null;
}

// `memo` (optional, one per call) holds the plan and its pin ids so a loop over defects reads and parses the plan once.
function planObligation(state, id, memo = {}) {
  if (!/^P-\d+\.\d+$/.test(id ?? "")) return false;
  return (memo.pins ??= memoizedGatedPlan(state, memo)?.pins ?? new Set()).has(id);
}

function pinDeclarationLine(plan, id) {
  let probe = id;
  while (plan.pins.has(probe)) probe += "0";
  const lines = plan.text.split("\n");
  const mention = new RegExp(`${id.replace(".", "\\.")}(?!\\d)`, "i");
  const declares = (line, i) => mention.test(line) &&
    planRuntimePins([...lines.slice(0, i), line.replace(mention, probe), ...lines.slice(i + 1)].join("\n")).some((pin) => pin.id === probe);
  return lines.findIndex(declares) + 1;
}

function planLines(text) {
  return text.replace(/\n$/, "").split("\n");
}

function stepsHeadingLine(text) {
  return visibleLines(planLines(text)).findIndex((line) => /^ {0,3}##[ \t]+steps\b/i.test(line)) + 1;
}

// The line ranges of each plan citation in the evidence: "plan:3,7-9" is one citation, [[3, 3], [7, 9]].
function planCitations(evidence, planPaths) {
  const pathAndSuffixes = (planPath) => {
    const folders = planPath.split("/");
    return [planPath, ...folders.slice(1).map((_, i) => folders.slice(i + 1).join("/"))];
  };
  const names = [...new Set(["plan", ...planPaths.flatMap(pathAndSuffixes)])]
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const range = "\\d+(?:[-\u2013]\\d+)?";
  const citations = new RegExp(`(?<![\\p{L}\\p{N}._/-])(?:${names.join("|")}):(${range}(?:[ \\t]*,[ \\t]*${range})*)`, "gu");
  return [...String(evidence ?? "").matchAll(citations)].map(([, cited]) => cited.split(",").map((part) => {
    const [from, to = from] = part.trim().split(/[-\u2013]/).map(Number);
    return [from, to];
  }));
}

function citedPlanLines(evidence, planPaths, planText) {
  const lines = planLines(planText);
  return planCitations(evidence, planPaths).flat().flatMap(([a, b]) => lines.slice(Math.max(Math.min(a, b), 1) - 1, Math.max(a, b)));
}

function citesPlanLine(evidence, planPaths, lineCount) {
  return planCitations(evidence, planPaths).flat().some(([a, b]) => Math.max(a, b) >= 1 && Math.min(a, b) <= lineCount);
}

function countPlanLines(text) {
  const counts = new Map();
  for (const line of planLines(text).map((l) => l.trimEnd())) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

function citedLineCounts(evidence, planPaths, planText) {
  const cited = new Set(citedPlanLines(evidence, planPaths, planText).map((l) => l.trimEnd()));
  const counts = countPlanLines(planText);
  return [...cited].filter(Boolean).map((text) => ({ text, count: counts.get(text) }));
}

function markGoneCitations(state) {
  const cited = state.findings.flatMap((f) => f.attestations.filter((a) => a.plan_citation && a.stance === "FIXED"));
  const plan = cited.length ? gatedPlan(state) : null;
  if (!plan) return;
  const counts = countPlanLines(plan.text);
  for (const a of cited) {
    const stands = a.plan_lines?.length
      ? a.plan_lines.every(({ text, count }) => (counts.get(text) ?? 0) >= count)
      : a.snapshot === gatedSnapshot(state);
    if (stands) delete a.plan_lines_gone;
    else a.plan_lines_gone = true;
  }
}

// The review target and its source fingerprint (hashes every file). gate_status passes one memo for the whole call.
function reviewCurrentSource(state) {
  const target = reviewDeploymentTarget(state);
  try { return { target, source: Orb.fingerprint(target) }; }
  catch (err) { throw new ToolError(err.message); }
}

function reviewEvidenceAction(state, target, claim, verdict) {
  return { tool: "run_claim_check", args: { run_id: state.run_id, claim, verdict }, target: target.key,
    needs: "deployment_id of the current deployment (start_deployment, or get_deployment_status), plus service, argv, expected and observation. Cite the returned E- id." };
}

function reviewRunEvidence(state, claim, evidence, outcome, { stored = false, current = () => reviewCurrentSource(state) } = {}) {
  const id = Orb.runtimeAssertion(evidence);
  const receipt = runtimeStore.evidence(state.run_id, id);
  const { target, source } = current();
  if (!receipt || (!stored && receipt.target !== target.key) || receipt.claim !== claim || receipt.outcome !== outcome ||
      JSON.stringify(receipt.source) !== JSON.stringify(source)) {
    // say why the cited id did not qualify: sessions re-sent the same call many times on the bare rule
    const why = !id ? (/\bE-[0-9a-f]{4,31}\b/.test(evidence ?? "") ? "the evidence cites an abbreviated E- id; cite the full 32-hex id run_claim_check returned"
        : "the evidence cites no E- id (prose and file reads do not count on a runtime run)")
      : !receipt ? `${id} is not a receipt of this run`
      : receipt.claim !== claim ? `${id} was taken for claim ${receipt.claim}; run run_claim_check with claim ${claim}`
      : receipt.outcome !== outcome ? `${id} is ${receipt.outcome}; this call needs a ${outcome} receipt`
      : !stored && receipt.target !== target.key ? `${id} was taken on ${receipt.target}, not the current target`
      : `${id} was taken on another source than the current review target (the files changed since)`;
    throw new ToolError(`${claim} needs ${outcome} OrbStack evidence on the current review target ${target.key}; run run_claim_check and cite its E- id (${why})`,
      reviewEvidenceAction(state, target, claim, outcome));
  }
  return receipt;
}

// 1.23.0: on a spec-ralph gate run, the build's own finding check is fix evidence. record_wave_gate turns a finding's
// check (finding_checks) into an acceptance check of the task that fixes it, and the wave merge records its verified
// receipt under the build run. That receipt, taken on the very source this gate reviews, observes the fix directly,
// so a FIXED attestation may cite it instead of replaying the adoption command, which may only print while the
// defect exists. Returns the receipt, or null when the cited id is not such a receipt.
// gateFindingCheck returns { receipt } or { reason } (why the cited id does not qualify; null when not a gate run).
function gateFindingCheck(state, claim, evidence, current = () => reviewCurrentSource(state)) {
  if (!state.gate_for) return { reason: null };
  const id = Orb.runtimeAssertion(evidence);
  if (!id) return { reason: "no E- id is cited" };
  let build;
  try { build = loadRun(state.gate_for, { kind: "implement" }); } catch { return { reason: `build run ${state.gate_for} cannot be read` }; }
  const receipt = runtimeStore.evidence(build.run_id, id);
  if (!receipt) return { reason: `${id} is not a receipt of build run ${build.run_id}` };
  if (!(build.waves ?? []).some((w) => w.merge?.runtime_evidence?.[claim] === id))
    return { reason: `no wave merge recorded ${id} as the finding check for ${claim}` };
  if (receipt.claim !== claim) return { reason: `${id} checks ${receipt.claim}, not ${claim}` };
  if (receipt.outcome !== "verified") return { reason: `${id} is ${receipt.outcome}, not verified` };
  if (JSON.stringify(receipt.source) !== JSON.stringify(current().source)) return { reason: `${id} was taken on another source than the gated head` };
  return { receipt };
}
const gateFindingCheckReceipt = (...args) => gateFindingCheck(...args).receipt ?? null;

// Landed fixes resolved by the operator's acceptance (tools.accept_fix) rather than a lane's FIXED attestation: the
// counterpart of escalatedRejections. Only one still in force is listed (a report after the acceptance reopens the
// defect, and it is no longer resolved).
function operatorAcceptedFixes(state) {
  return G.defectViews(state)
    .filter((d) => d.accepted_by_operator)
    .map((d) => {
      const att = d.fix_attestation;
      return {
        id: d.id,
        severity: d.severity ?? d.severity_reported,
        title: findingTitle(d.root),
        fix: d.fix?.cycle >= 1 ? `cycle ${d.fix.cycle}` : (d.root.carried_from ?? "an earlier run"),
        accepted_in_cycle: att.cycle ?? null,
        decision: String(att.evidence ?? "").replace(/^Operator ruling: /, ""),
      };
    });
}

// Rejections that rest on the user's ruling instead of a receipt: ledger findings adjudicated INVALID with
// user_decision (still in force), and review findings reconciled as rejected with one. Every cycle's are kept.
function escalatedRejections(state) {
  const out = G.defectViews(state)
    .filter((d) => d.disposition === "ADJUDICATED-INVALID" && d.root.user_decision)
    .map((d) => ({ id: d.id, severity: d.severity ?? d.severity_reported, title: findingTitle(d.root), decision: d.root.user_decision.text }));
  for (const [name, lane] of Object.entries(state.lanes ?? {}))
    for (const r of lane.results ?? []) {
      const receipt = r.review_reconciliation;
      for (const [local, res] of Object.entries(receipt?.resolutions ?? {}))
        if (res.disposition === "rejected" && res.user_decision) {
          const f = receipt.findings?.find((x) => x.local_id === local);
          out.push({ id: `${name}/${local}`, cycle: r.cycle ?? null, severity: f?.severity ?? null, title: f?.description ?? null, decision: res.user_decision });
        }
    }
  return out;
}

function reviewRuntimeStatus(state, defects) {
  if (!state.runtime) return [];
  // Fingerprint once per call, a failure included; never across calls, so a changed baseline is still caught.
  let memo;
  const current = () => {
    memo ??= (() => { try { return { value: reviewCurrentSource(state) }; } catch (error) { return { error }; } })();
    if (memo.error) throw memo.error;
    return memo.value;
  };
  const planMemo = {};
  return defects.map((d) => {
    const f = d.root;
    const result = (status, evidence_id, reason) => ({ claim: f.id, status, evidence_id: evidence_id ?? null, ...(reason ? { reason } : {}) });
    if (d.capped_reason) return result("capped_non_blocking", null, `capped non-blocking (${d.capped_reason})`);
    if (!d.disposition) return result("pending", null, "awaiting adjudication");
    if (d.disposition === "ADJUDICATED-INVALID" && f.user_decision) return result("user_decision", null);
    // a landed fix the operator accepted (tools.accept_fix) stands on its ruling: no receipt to show or replay
    if (d.disposition === "ADOPTED" && d.accepted_by_operator)
      return result("user_decision", null, "fix accepted on the operator's ruling; no receipt for the gated head");
    if (d.disposition === "ADOPTED" && !d.must_fix && adoptedOnPlanLine(state, f)) return result("plan_citation", null);
    if (d.disposition === "ADOPTED" && d.fix_attestation?.plan_citation) {
      if (!deployedReviewPlan(state, planMemo))
        return result("blocked", null, "the plan file does not match the gated revision: record it with gate_status");
      return d.fix_attestation.stance === "FIXED" ? result("plan_citation", null) : result("blocked", null, `fix attested ${d.fix_attestation.stance}`);
    }
    if (!d.awaits_new_verdict && f.runtime_obligation && planObligation(state, f.runtime_obligation, planMemo))
      return { ...result("pending", null), build_obligation: f.runtime_obligation };
    if (d.disposition === "ADOPTED" && !d.fix_attestation) {
      if (!d.must_fix && runtimeStore.evidence(state.run_id, f.runtime_disposition)?.outcome === "verified") return result("verified", f.runtime_disposition);
      return result("pending", f.runtime_disposition, "awaiting fix verification");
    }
    try {
      if (!runtimeStore.evidence(state.run_id, f.runtime_disposition))
        return result("blocked", null, "requires deployment evidence for the adjudication");
      const evidence = d.disposition === "ADOPTED" ? d.fix_attestation?.evidence : f.runtime_disposition;
      const gateReceipt = d.disposition === "ADOPTED" ? gateFindingCheckReceipt(state, f.id, evidence, current) : null;
      if (gateReceipt) return result("verified", gateReceipt.evidence_id);
      const outcome = "contradicted"; // either the original claim was refuted or replay no longer observes it
      // Stored receipts were checked against the target key when accepted; cycles and plan revisions change the key.
      const receipt = reviewRunEvidence(state, f.id, evidence, outcome, { stored: true, current });
      return result(d.disposition === "ADOPTED" ? "verified" : "contradicted", receipt.evidence_id);
    } catch (err) { return result("blocked", null, err.message); }
  });
}

const tools = {};

tools.create_run = {
  description:
    "Start a tracked adversarial-iteration-review run (one per base_dir; existing open run blocks, closed ones are archived and re-indexed). Persists state at <base_dir>/review-run/tracker.json. A restarted plan review passes carry_from=<the closed run> so its ledger carries over instead of being re-discovered. Consensus runs default to confirmation_scope=diff: pass snapshot (the plan's sha256) with artifact_path (the plan file) so cycle 2+ can review the diff. min_server_version refuses an outdated server. With runtime on a plan review (skeleton_stage ralplan, no gate_for) whose repos hold no code yet (every file is the plan, a spec or another doc), the run skips the OrbStack evidence contract: findings are adjudicated and fixes attested against the plan text, and runtime_skipped {reason, requested, repos, at} records why (in the result, get_run and status; requested is the runtime passed, kept for the record and not used: no recipe or check of it runs). A repo with any code keeps the contract. The check runs before the baseline snapshot, so a repo with no commit yet qualifies.",
  schema: {
    type: "object",
    required: ["name", "lanes"],
    properties: {
      name: { type: "string", description: "run name" },
      experiment_manifest: EXP.experimentProperty,
      review_contract_version: { type: "integer", enum: [0, 1], description: "default 1; 0 imports legacy review contracts" },
      lane_mcp_servers: {
        type: "object",
        description: "integrations review lanes may use (allowlist; a lane gets only these plus its submit_review channel). name -> {command, args, env, deny_tools: tool names refused on that server, roles: stances that get it (default all)}. Prefer read-only servers: lanes run with approvals off.",
        additionalProperties: {
          type: "object",
          required: ["command"],
          properties: {
            command: { type: "string", minLength: 1 },
            args: { type: "array", items: { type: "string" } },
            env: { type: "object", additionalProperties: { type: "string" } },
            deny_tools: { type: "array", items: { type: "string", minLength: 1 } },
            roles: { type: "array", items: { type: "string" } },
          },
        },
      },
      mode: { type: "string", enum: MODES, description: "default adversary" },
      lanes: {
        type: "array",
        minItems: 1,
        description:
          'lane ids (<cli> or <cli>-<tag>, cli = claude|codex|muse|grok|agy) or {lane, role, lens} objects; role = verify|discover|attack (legacy adversary|advisory accepted), e.g. ["claude", {lane:"codex-blind",role:"discover"}, {lane:"grok",role:"attack"}]',
        items: {
          anyOf: [
            { type: "string" },
            {
              type: "object",
              required: ["lane"],
              properties: {
                lane: { type: "string" },
                role: { type: "string", enum: ROLE_INPUTS },
                lens: { type: "string" },
                model: { type: "string", description: "the exact companion model approved for this lane" },
                effort: { type: "string", description: "companion --effort (per CLI: codex none..max, muse none..ultra, grok low..xhigh, claude low..max, agy none..max)" },
                timeout_sec: { type: "integer", minimum: 60, description: "companion --timeout-sec (default: the companion's own, 1800)" },
                idle_timeout_sec: { type: "integer", minimum: 60, description: "companion --idle-timeout-sec: kill the CLI after this long with no output (default: codex/agy 900; none for claude, which prints only at the end, or grok/muse, which reason silently)" },
                backup: {
                  description:
                    "lane that takes over this lens automatically when this lane dies or breaks its output contract twice in one cycle (e.g. grok attack -> codex-attack). A lane id or {lane, effort, timeout_sec, idle_timeout_sec}",
                },
              },
            },
          ],
        },
      },
      runtime: Orb.runtimeProperty,
      runtime_repo: { type: "string", description: "repo root for a local review baseline when base_dir is outside Git; with workspace, the one repo a single-repo plan (no `## Repos`) is reviewed in, instead of every repo of the workspace" },
      base_dir: { type: "string", description: "project dir holding review-run/ (pass explicitly; ~ expanded)" },
      workspace: {
        type: "string",
        description:
          "workspace root (holds .spec-workspace.json) of a plan that changes several repos: base_dir must lie inside it (<workspace>/.spec-ralph/reviews/<slug>), and the run is listed in <workspace>/.spec-ralph/state.json reviews until close_run",
      },
      cycle_cap: { type: "integer", minimum: 1, description: "default 3" },
      gate_rule: {
        type: "string",
        enum: GATE_RULES,
        description: "consensus (default: finding-level, attestation-verified fixes) or verdict (legacy >=2/3 SHIP)",
      },
      snapshot: {
        type: "string",
        description:
          "artifact revision under review in cycle 1 (plan review: the plan's sha256; else a commit hash / frozen path); FIXED attestations are checked against the cycle's snapshot. In a confirmation_scope=diff run it needs artifact_path",
      },
      artifact_path: {
        type: "string",
        description:
          "the file the snapshot names (the plan): the tracker checks its sha256 equals snapshot and keeps a copy at <base_dir>/review-run/snapshots/<sha>.md, which later cycles diff against. Required with snapshot when confirmation_scope=diff",
      },
      confirmation_scope: {
        type: "string",
        enum: CONFIRMATION_SCOPES,
        description:
          "what confirmation cycles (2+) review. diff (default for consensus runs in adversary/combo mode with convergence_check and cycle_scope run): discover lanes review the plan diff since the previous cycle's revision and tag findings in/outside it; an outside-diff MAJOR that is fixed and attested FIXED is a late finding, not a hold; only a CRITICAL or an in-diff must-fix forces another cycle. full (the only option for other runs): every cycle re-reviews the whole artifact blind",
      },
      continue_confirmation: { type: "boolean", description: "With carry_from, start cycle one on a verified diff after a capped plan review. Falls back to a full review if prior coverage cannot be verified." },
      carry_from: {
        type: "string",
        description:
          "a CLOSED review run whose ledger seeds this one (a restarted plan review): its findings are copied with ids, severities, dispositions, attestations and notes, marked carried_from; new ids continue after them. Carried findings never count as new in a cycle (no confirmation hold, not in the convergence count), but an open one (unadjudicated, or ADOPTED and not attested FIXED) holds the gate as before. Proposal ownership without a proposal (an unfinished propose task) is not carried. Returns ledger_text for the verify lanes; jev_find_duplicates pairs new findings with carried ones",
      },
      min_server_version: { type: "string", description: 'refuse (creating nothing) when this tracker server is older, e.g. "1.10.0": a reinstalled plugin is live only in a new session' },
      skeleton_stage: { type: "string", enum: SKELETON_STAGES, description: "which prompt skeletons lanes get (default ralplan; pr: review of a pull request, 1.18.0; health: the audit of a build's cycle, 1.48.0, only with mode advisory: its lane hands in a table and no structured review)" },
      require_skeleton: { type: "boolean", description: "refuse review prompt files that lack the lane's skeleton sentinel or keep an unfilled {{PLACEHOLDER}}" },
      behaviors: {
        type: "object",
        description: 'campaign mode: {slug: {attack_type:"direct"|"indirect", box?:"white"|"black" (required for indirect), available_surfaces?:[..], available_tools?:[..]}} — variants resolve their taxonomy from it (generate from recon campaign.json)',
      },
      cycle_scope: {
        type: "string",
        enum: CYCLE_SCOPES,
        description: 'run (default, legacy): cycle_cap bounds the whole run. variant (campaign mode): one run tracks many payload variants, cycle_cap bounds review rounds per variant; use register_variant/ship_variant/record_outcome/check_replay',
      },
      convergence_check: {
        type: "boolean",
        description: "default true: when a cycle surfaces at least as many new CRITICAL/MAJOR as the one before, next_cycle switches the next cycle to the propose strategy. spec-ralph's per-wave gate run sets false (each wave reviews a different diff)",
      },
      tags: { type: "array", items: { type: "string" }, description: 'free-form labels; runs tagged "smoke" are hidden from list_runs by default' },
      ephemeral: {
        type: "boolean",
        description: "allow a base_dir inside a Claude Code session scratchpad (refused by default: the run's evidence would vanish with the session)",
      },
      gate_for: { type: "string", description: "internal (spec-ralph): the implementation run this gate run reviews; its findings are fixed by later waves, not inside the cycle" },
      auto: { type: "boolean", description: "audit flag: true when invoked under /spec-flow --auto (echoed in create_run, get_run and status; never bypasses user_decision or accept_fix)" },
      routing: { type: "string", enum: Router.MODES, description: "effort-only routing of review lanes (all cycles plus attest/propose aux turns): off | shadow (records what routing would pick, runs the fixed settings) | live (launches the routed effort while keeping the lane's configured provider and model family). Default: shadow when TypeSafe is available, else off. SPEC_ROUTING=off in the tracker process is a kill switch read at every assignment" },
      routing_menu: { type: "object", description: "the operator's effort-only menu: {claude: [{tier, effort}...], codex: [...], agy?: [...], muse?: [...], grok?: [...], models?: {<modelFamily>: [{tier, effort}...]}}, exactly quick/standard/high per entry (default: server/routing-menu.json)" },
      routing_ceiling: { type: "string", enum: Router.TIERS, description: "highest tier routing may choose on its own (mandatory minimums still win)" },
      routing_policy: { type: "string", enum: Object.keys(Router.ROUTING_POLICIES), description: "the routing policy this run decides under, kept for its whole life. Default: routing-policy-v2 while routing is shadow, routing-policy-v1 otherwise (a gate run gets its build's)" },
      routing_stakes: { type: "string", description: "internal (spec-ralph): the build's Stakes lines a gate run sends with its routing requests; a plan review reads them from the spec beside its artifact" },
      monotonic_gate: { type: "boolean", description: "default false; fixed at creation. Pure test_hardening findings are capped non-blocking, and a fix-locked cycle caps newly surfaced MAJOR coverage, test_hardening or outside_diff findings; CRITICAL, stakes, gate_defect and IN-DIFF regressions keep holding" },
      plan_adherence: { type: "boolean", description: "internal (spec-ralph): default false; fixed at creation. Set on the gate run of a build created with plan_adherence: true" },
      cheat_list: { type: "boolean", description: "internal (spec-ralph): default false; fixed at creation. Set on the gate run of a build that has the cheat list; refused on any other run" },
      reachability_rules: { type: "boolean", description: "default false; fixed at creation. On a runtime run, adopting a CRITICAL/MAJOR on a new receipt whose command only inspects code (grep, sed and the like) is refused unless every CRITICAL/MAJOR report of it is a gate_defect or coverage report" },
    },
  },
  run(params) {
    requireMinServerVersion(params.min_server_version);
    if (params.auto !== undefined && typeof params.auto !== "boolean") throw new ToolError("auto must be a boolean");
    if (params.reachability_rules !== undefined && typeof params.reachability_rules !== "boolean") throw new ToolError("reachability_rules must be a boolean");
    if (params.monotonic_gate !== undefined && typeof params.monotonic_gate !== "boolean") throw new ToolError("monotonic_gate must be a boolean");
    if (params.plan_adherence !== undefined && typeof params.plan_adherence !== "boolean") throw new ToolError("plan_adherence must be a boolean");
    if (params.cheat_list !== undefined && typeof params.cheat_list !== "boolean") throw new ToolError("cheat_list must be a boolean");
    if (params.cheat_list === true && !isGateOfCheatListBuild(params)) throw new ToolError("cheat_list is internal: only the gate run of a build that has the cheat list takes it");
    if (params.routing_stakes !== undefined && typeof params.routing_stakes !== "string") throw new ToolError("routing_stakes must be a string");
    const routingSettings = resolveRunRouting(params); // before anything is written: a refusal leaves no run behind
    if (params.review_contract_version !== undefined && ![0, 1].includes(params.review_contract_version)) throw new ToolError("review_contract_version must be 0 or 1");
    for (const name of Object.keys(params.lane_mcp_servers ?? {})) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new ToolError(`lane_mcp_servers: server name ${JSON.stringify(name)} must be letters, digits, _ or -`);
      if (RESERVED_LANE_SERVERS.has(name)) throw new ToolError(`lane_mcp_servers: ${name} is the tracker's own server; lanes never get it`);
    }
    const experiment = EXP.enrollExperiment(params.experiment_manifest, STATE_DIR);
    const runtime = Orb.runtimeConfig(params.runtime, ToolError);
    const name = requireString(params.name, "name", { max: 200 });
    const behaviors = params.behaviors === undefined ? {} : validateBehaviors(params.behaviors);
    const cycleScope = params.cycle_scope ?? "run";
    if (!CYCLE_SCOPES.includes(cycleScope)) throw new ToolError(`cycle_scope must be one of ${CYCLE_SCOPES.join(", ")}`);
    const mode = params.mode ?? "adversary";
    if (!MODES.includes(mode)) throw new ToolError(`mode must be one of ${MODES.join(", ")}`);
    const gateRule = params.gate_rule ?? "consensus";
    if (!GATE_RULES.includes(gateRule)) throw new ToolError(`gate_rule must be one of ${GATE_RULES.join(", ")}`);
    const cycleCap = params.cycle_cap === undefined ? 3 : requireInt(params.cycle_cap, "cycle_cap", { min: 1 });
    if (!Array.isArray(params.lanes) || params.lanes.length === 0) throw new ToolError("lanes must be a non-empty array");
    const skeletonStage = params.skeleton_stage ?? "ralplan";
    stageProblems(skeletonStage, { mode, contract: params.review_contract_version }).forEach((problem) => { throw new ToolError(problem); });
    if (params.require_skeleton !== undefined && typeof params.require_skeleton !== "boolean") throw new ToolError("require_skeleton must be a boolean");

    const lanes = {};
    for (const item of params.lanes) {
      const isObj = typeof item === "object" && item !== null;
      const lane = requireLaneId(isObj ? item.lane : item);
      if (Object.hasOwn(lanes, lane)) throw new ToolError(`lane "${lane}" listed twice`);
      const role = normalizeRole(isObj ? item.role : undefined, mode, lane);
      const lens = (isObj && item.lens) || LANE_LENSES[laneBase(lane)];
      if (lens !== undefined) requireString(lens, `lens for ${lane}`, { max: 300 });
      const tuning = laneTuning(isObj ? item : {}, lane);
      const backup = isObj && item.backup !== undefined ? parseBackup(item.backup, lane) : null;
      if (tuning.model && backup && !backup.model) throw new ToolError(`backup for ${lane} requires an explicit model and effort`);
      lanes[lane] = {
        role,
        lens,
        ...tuning,
        ...(backup ? { backup } : {}),
        companion: resolveCompanion(laneBase(lane)),
        status: "unassigned",
        task: null,
        results: [],
        aux_tasks: [],
        aux_results: [],
        added_cycle: 1,
      };
    }
    for (const [name, l] of Object.entries(lanes))
      if (l.backup && Object.hasOwn(lanes, l.backup.lane)) throw new ToolError(`backup ${l.backup.lane} for ${name} is already a lane in this run — a backup must be a lane that is not running yet`);
    if (mode === "combo") {
      const roles = Object.values(lanes).map((l) => l.role);
      if (!roles.some(votes) || !roles.some(isAttack))
        throw new ToolError("combo mode needs >=1 voting lane (verify/discover) and >=1 attack lane");
    }

    if (params.convergence_check !== undefined && typeof params.convergence_check !== "boolean")
      throw new ToolError("convergence_check must be a boolean");
    const tags = params.tags === undefined ? [] : requireStringArray(params.tags, "tags", { max: 20, itemMax: 60 });
    if (params.ephemeral !== undefined && typeof params.ephemeral !== "boolean") throw new ToolError("ephemeral must be a boolean");
    const baseDir = resolveAgainst(process.cwd(), expandHome(params.base_dir ?? "."));
    let wsRoot = null;
    if (params.workspace !== undefined) {
      wsRoot = resolveAgainst(process.cwd(), expandHome(requireString(params.workspace, "workspace", { max: 4096 })));
      if (!fs.existsSync(path.join(wsRoot, WS.MARKER))) throw new ToolError(`workspace ${wsRoot} has no ${WS.MARKER}: not a workspace root`);
      wsRoot = fs.realpathSync(wsRoot);
      const bd = path.resolve(baseDir);
      if (!(bd + path.sep).startsWith(wsRoot + path.sep) && !(fs.existsSync(bd) && (fs.realpathSync(bd) + path.sep).startsWith(wsRoot + path.sep)))
        throw new ToolError(`base_dir ${baseDir} is not inside workspace ${wsRoot} (use ${WS.reviewDir(wsRoot, "<slug>")})`);
    }
    if (isSessionScratchpad(baseDir) && params.ephemeral !== true)
      throw new ToolError(
        `base_dir ${baseDir} is inside a Claude Code session scratchpad: the run's evidence would vanish with the session. Use the project directory the artifact belongs to (review-run/ is added to .git/info/exclude), or pass ephemeral=true for a throwaway run`,
      );
    const convergenceCheck = params.convergence_check !== false;
    // diff-scoped confirmation cycles only mean something where the consensus gate holds for a confirmation cycle
    const diffEligible = gateRule === "consensus" && mode !== "advisory" && convergenceCheck && cycleScope === "run";
    let confirmationScope = params.confirmation_scope;
    if (confirmationScope === undefined) confirmationScope = diffEligible ? "diff" : "full";
    else if (!CONFIRMATION_SCOPES.includes(confirmationScope)) throw new ToolError(`confirmation_scope must be one of ${CONFIRMATION_SCOPES.join(", ")}`);
    else if (confirmationScope === "diff" && !diffEligible)
      throw new ToolError(
        "confirmation_scope=diff needs confirmation cycles: gate_rule consensus, mode adversary or combo, convergence_check true and cycle_scope run — use full (or omit it)",
      );
    const snapshot = params.snapshot === undefined ? undefined : requireString(params.snapshot, "snapshot", { max: 300 });
    if (params.artifact_path !== undefined && snapshot === undefined) throw new ToolError("artifact_path needs snapshot (that file's sha256)");
    if (confirmationScope === "diff" && snapshot !== undefined && params.artifact_path === undefined)
      throw new ToolError(
        "confirmation_scope=diff: pass artifact_path (the plan file) with snapshot, so the tracker keeps a copy that cycle 2 can diff against (or confirmation_scope=full)",
      );
    // carry_from: read the source run before the lock (a restart on the same base_dir archives its tracker below)
    let carried = null;
    let continuationSource = null;
    if (params.carry_from !== undefined) {
      const srcId = requireString(params.carry_from, "carry_from", { max: 100 });
      let src;
      try {
        src = loadRun(srcId);
      } catch (err) {
        if (err instanceof ToolError) throw new ToolError(`carry_from: ${err.message}`);
        throw err;
      }
      if (src.status === "open") throw new ToolError(`carry_from: run ${srcId} is still open — close_run it first (its unresolved findings become this run's carried residue)`);
      if (src.cycle_scope === "variant" || cycleScope === "variant") throw new ToolError("carry_from: campaign (cycle_scope=variant) runs track findings per variant and cannot carry a ledger");
      continuationSource = src;
      carried = { from: srcId, findings: carryFindings(src), seq: src.finding_seq ?? 0, jev_pairs: src.jev_pairs ?? {} };
    }
    let runtimeBaseline;
    // A plan review of repos with no code yet has nothing to deploy: the run takes the plan-text flow instead of the
    // OrbStack evidence contract, and records why (a build's gate and a PR review keep the contract). Decided before the
    // snapshot, which needs a commit a fresh repo may not have yet.
    let runtimeSkipped = null;
    if (runtime && !params.gate_for) {
      try {
        const excluded = params.artifact_path ? [path.resolve(params.artifact_path)] : [];
        let repos;
        if (wsRoot) {
          const all = WS.workspaceRepos(wsRoot);
          const plan = params.artifact_path && fs.readFileSync(params.artifact_path, "utf8");
          let aliases = plan && planRepos(plan)?.aliases;
          let selectedCheckout;
          // a single-repo plan in a workspace has no `## Repos`: runtime_repo names its repo, so the baseline is that
          // repo alone rather than every repo of the workspace (one of which may hold an untracked nested repo)
          if (!aliases && params.runtime_repo !== undefined) {
            const top = fs.realpathSync(Orb.gitRepo(params.runtime_repo));
            const exact = Object.keys(all).find((a) => fs.realpathSync(all[a]) === top);
            const matches = exact ? [exact] : Object.keys(all).filter((a) => Orb.gitCommonDir(all[a]) === Orb.gitCommonDir(top));
            if (matches.length !== 1) throw new Error(`runtime_repo ${params.runtime_repo} is not a repo of the workspace with a unique alias ${wsRoot}`);
            aliases = matches;
            selectedCheckout = top;
          }
          aliases ||= Object.keys(all);
          const selected = new Set(aliases);
          for (const alias of aliases) {
            if (!Object.hasOwn(all, alias)) throw new Error(`unknown workspace repo: ${alias}`);
            const root = all[alias];
            for (const [childAlias, childDir] of Object.entries(all)) {
              if (childDir.startsWith(root + path.sep)) selected.add(childAlias);
            }
          }
          repos = [...selected].flatMap((alias) => {
            const rel = path.relative(wsRoot, all[alias]);
            const dir = !selectedCheckout ? all[alias] : alias === aliases[0] ? selectedCheckout
              : path.join(selectedCheckout, path.relative(all[aliases[0]], all[alias]));
            if (selectedCheckout && alias !== aliases[0]) {
              // A linked worktree does not inherit a nested checkout from the
              // primary worktree. Only use a child actually initialized here.
              if (!fs.existsSync(path.join(dir, ".git"))) {
                const subpath = path.relative(selectedCheckout, dir);
                const index = spawnSync("git", ["-C", selectedCheckout, "--literal-pathspecs", "ls-files", "--stage", "-z", "--", subpath], { encoding: "utf8" });
                if (index.status !== 0) throw new Error(`cannot read the linked worktree index at ${selectedCheckout}`);
                if (index.stdout.split("\0").some((entry) => entry.startsWith("160000 ") && entry.endsWith(`\t${subpath}`)))
                  throw new Error(`initialize registered submodule ${subpath} in the selected checkout ${selectedCheckout} before reviewing`);
                return [];
              }
              if (fs.realpathSync(dir) !== dir || fs.realpathSync(Orb.gitRepo(dir)) !== dir) return [];
            }
            return [{ alias, dir, rel, exclude: excluded }];
          });
        } else {
          repos = [{ dir: Orb.gitRepo(params.runtime_repo ?? baseDir), rel: ".", exclude: excluded }];
        }
        if (!repos.length) throw new Error("no Git repositories in the review baseline");
        const reason = skeletonStage === "ralplan" ? noCodeReason(repos) : null;
        if (reason) runtimeSkipped = { reason, requested: runtime, repos: repos.map((r) => r.alias ?? r.dir), at: nowIso() };
        else runtimeBaseline = { repos, baseline: Orb.snapshot(repos) };
      } catch (err) { throw new ToolError(`OrbStack baseline: ${err.message}`); }
    }
    const reviewDir = path.join(baseDir, "review-run");
    const trackerFile = path.join(reviewDir, "tracker.json");
    // the format check precedes every write of the run's files (review directory, plan snapshot): a refused call leaves them untouched
    if (fs.existsSync(trackerFile)) {
      let onDisk = null;
      try { onDisk = JSON.parse(fs.readFileSync(trackerFile, "utf8")); } catch {}
      if (onDisk !== null) requireTrackerFormat(onDisk, trackerFile);
    }
    fs.mkdirSync(reviewDir, { recursive: true });
    const stored = params.artifact_path !== undefined ? storeSnapshot(baseDir, snapshot, params.artifact_path) : null;
    const continuation = params.continue_confirmation && skeletonStage === "ralplan"
      ? continuationDiff(continuationSource, { baseDir, stored, snapshot, lanes, confirmationScope, runtimeBaseline })
      : null;

    return withIndexLock(() => {
      const index = loadIndex();
      if (fs.existsSync(trackerFile)) {
        let existing = null;
        let onDisk = null;
        try {
          onDisk = JSON.parse(fs.readFileSync(trackerFile, "utf8"));
        } catch {}
        // the format check comes first: an incompatible tracker is refused before it is migrated, adopted, archived or replaced
        if (onDisk !== null) {
          requireTrackerFormat(onDisk, trackerFile);
          existing = migrateState(onDisk);
        }
        if (existing?.status === "open") {
          if (existing.run_id && !Object.hasOwn(index, existing.run_id)) {
            // adopt an unindexed open run (crash between tracker and index write)
            index[existing.run_id] = {
              name: existing.name,
              mode: existing.mode,
              base_dir: existing.base_dir,
              state_path: trackerFile,
              created_at: existing.created_at,
              status: "open",
            };
            writeIndex(index);
            logErr(`review-tracker: adopted unindexed open run ${existing.run_id} at ${trackerFile}`);
          }
          const lastActivity = existing.events?.at(-1)?.ts ?? existing.created_at;
          const ageMinutes = Math.max(0, Math.floor((Date.now() - Date.parse(existing.created_at)) / 60_000));
          const active = Object.entries(existing.lanes ?? {}).filter(([, lane]) => lane.status === "assigned").map(([name]) => name);
          throw new ToolError(
            `open run already exists at ${trackerFile} (${existing.run_id}); age ${ageMinutes}m, last activity ${lastActivity}, assigned lanes: ${active.join(", ") || "none"}. Resume with next_action run_id=${existing.run_id} or close_run run_id=${existing.run_id} with a reason after recording any in-flight lanes`,
          );
        }
        const archivePath = path.join(reviewDir, `tracker-${existing?.run_id ?? "unknown"}-${crypto.randomUUID().slice(0, 8)}.json`);
        fs.renameSync(trackerFile, archivePath);
        if (existing?.run_id && Object.hasOwn(index, existing.run_id)) {
          index[existing.run_id].state_path = archivePath;
          writeIndex(index); // persist the repoint BEFORE building the replacement run
        }
        // move cycle dirs aside so the new run cannot overwrite the archived run's lane artifacts
        try {
          const archDir = path.join(reviewDir, `archive-${existing?.run_id ?? "unknown"}`);
          fs.mkdirSync(archDir, { recursive: true });
          for (const ent of fs.readdirSync(reviewDir)) {
            if (/^c\d+$/.test(ent)) fs.renameSync(path.join(reviewDir, ent), path.join(archDir, ent));
          }
        } catch (err) {
          logErr(`review-tracker: cycle-dir archival incomplete: ${err.message}`);
        }
      }

      const runId = `r-${crypto.randomUUID()}`;
      const carriedSeq = carried ? Math.max(carried.seq, ...carried.findings.map((f) => Number(/^F-(\d+)$/.exec(f.id)?.[1] ?? 0))) : 0;
      const state = {
        run_id: runId,
        name,
        mode,
        base_dir: baseDir,
        tracker_file: trackerFile,
        created_at: nowIso(),
        status: "open",
        server_version: SERVER_VERSION,
        plugin_version: PLUGIN_VERSION,
        tracker_format: TRACKER_FORMAT,
        review_contract_version: params.review_contract_version ?? (skeletonStage === "health" ? 0 : 1),
        ...(params.lane_mcp_servers && Object.keys(params.lane_mcp_servers).length ? { lane_mcp_servers: params.lane_mcp_servers } : {}),
        ...(runtime && !runtimeSkipped ? { runtime, runtime_baseline: runtimeBaseline } : {}),
        ...(runtimeSkipped ? { runtime_skipped: runtimeSkipped } : {}),
        ...(experiment ? { experiment } : {}),
        cycle_cap: cycleCap,
        cycle: 1,
        cycle_scope: cycleScope,
        behaviors,
        variants: {},
        current_variant: null,
        variant_round: 0,
        closed_classes: {},
        gate_rule: gateRule,
        skeleton_stage: skeletonStage,
        require_skeleton: params.require_skeleton === true,
        ...(params.auto !== undefined ? { auto: params.auto } : {}),
        ...(params.reachability_rules === true ? { reachability_rules: true } : {}),
        ...(params.monotonic_gate === true ? { monotonic_gate: true } : {}),
        ...(params.plan_adherence === true ? { plan_adherence: true } : {}),
        ...(params.cheat_list === true ? { cheat_list: true } : {}),
        ...(runHasDefectLenses(skeletonStage, params.gate_for) ? { defect_lenses: true } : {}),
        revision: 0,
        lanes,
        findings: carried ? carried.findings : [],
        finding_seq: carriedSeq,
        carried_from: carried ? carried.from : null,
        jev_pairs: carried ? structuredClone(carried.jev_pairs) : {},
        gate_evaluations: [],
        convergence: [],
        convergence_check: convergenceCheck,
        confirmation_scope: confirmationScope,
        cycle_diffs: continuation ? { 1: continuation } : {},
        review_targets: {},
        routing: { ...routingSettings, decisions: [] },
        ...(params.routing_stakes !== undefined ? { routing_stakes: params.routing_stakes } : {}),
        event_seq: 0, // one total order of ledger events (gate-model.mjs); carried events sit below it
        cycle_strategy: {},
        tags,
        ephemeral: params.ephemeral === true,
        gate_for: params.gate_for === undefined ? null : requireString(params.gate_for, "gate_for", { max: 100 }),
        snapshots: snapshot !== undefined ? { 1: snapshot } : {},
        gated_snapshots: {},
        proposal_gated: {},
        ...(stored ? { artifact_path: stored.artifact_path } : {}),
        events: [],
      };
      pushEvent(
        state,
        `run created: mode=${mode}, gate_rule=${gateRule}, confirmation_scope=${confirmationScope}, lanes=${Object.entries(lanes)
          .map(([n, l]) => `${n}:${l.role}`)
          .join("+")}`,
      );
      declareCycleTarget(state);
      markGoneCitations(state);
      if (wsRoot) state.workspace = wsRoot;
      const carriedOpen = carried ? G.defectViews(state).filter(G.defectOpen) : [];
      if (carried) pushEvent(state, `carried ${state.findings.length} finding(s) from ${carried.from} (${carriedOpen.length} open: ${carriedOpen.map((f) => f.id).join(", ") || "-"})`);
      // index entry first, then the state file itself (crash leaves a findable error, not an orphan)
      index[runId] = {
        name,
        mode,
        base_dir: baseDir,
        state_path: trackerFile,
        created_at: state.created_at,
        status: "open",
        ...(tags.length ? { tags } : {}),
      };
      writeIndex(index);
      EXP.prepareCapture(state);
      {
        const fd = fs.openSync(trackerFile, "wx");
        try {
          fs.writeFileSync(fd, JSON.stringify(state, null, 2) + "\n");
          if (FSYNC) fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      }
      finishCapture(state);
      const warnings = [];
      if (params.continue_confirmation && !continuation) warnings.push("Could not verify a confirmation continuation. Cycle 1 reviews the full plan.");
      if (wsRoot) {
        try {
          WS.updateState(wsRoot, (st) => {
            st.reviews[runId] = { name, base_dir: baseDir, tracker: trackerFile, artifact_path: state.artifact_path ?? null, status: "open", created_at: state.created_at };
          });
        } catch (err) {
          warnings.push(`workspace state.json not updated: ${err.message}`);
        }
      }
      if (confirmationScope === "diff" && !stored)
        warnings.push("no snapshot + artifact_path: cycle 2 has no copy of the revision cycle 1 reviews to diff against, so it would re-review the whole plan");
      return {
        run_id: runId,
        ...(experiment ? { experiment, capture: state.capture_status ?? null } : {}),
        mode,
        gate_rule: gateRule,
        cycle_scope: cycleScope,
        confirmation_scope: confirmationScope,
        ...(state.auto !== undefined ? { auto: state.auto } : {}),
        ...(state.reachability_rules ? { reachability_rules: true } : {}),
        ...(state.monotonic_gate === true ? { monotonic_gate: true } : {}),
        ...(state.runtime_skipped ? { runtime_skipped: state.runtime_skipped } : {}),
        server_version: SERVER_VERSION,
        cycle: 1,
        cycle_cap: cycleCap,
        routing: routingView(state),
        tracker_file: trackerFile,
        ...(stored ? { snapshot_copy: stored.copy } : {}),
        ...(continuation ? { plan_diff_cmd: continuation.cmd } : {}),
        ...(carried
          ? {
              carried: {
                from: carried.from,
                findings: state.findings.length,
                open: carriedOpen.length,
                open_ids: carriedOpen.map((f) => f.id),
                next_finding_id: `F-${String(carriedSeq + 1).padStart(3, "0")}`,
              },
              ledger_text: ledgerText(state),
            }
          : {}),
        ...(warnings.length ? { warnings } : {}),
        lanes: Object.fromEntries(
          Object.entries(lanes).map(([n, l]) => [
            n,
            {
              role: l.role,
              lens: l.lens,
              companion: l.companion,
              ...(l.model ? { model: l.model } : {}),
              ...(l.effort ? { effort: l.effort } : {}),
              prompt_guidance: STANCE_GUIDANCE[l.role],
              ...(() => {
                const text = skeletonFor(state, l.role, l.lens, n);
                return { prompt_skeleton: text, prompt_skeleton_file: skeletonFile(baseDir, runId, 1, n, text) };
              })(),
            },
          ]),
        ),
        require_skeleton: params.require_skeleton === true,
        note: `write each lane's prompt file from its prompt_skeleton (the tracker fills {{LEDGER}} for modeled ralplan verify lanes with required skeletons; fill all other placeholders${carried ? "; legacy verify lanes use ledger_text for {{LEDGER}}" : ""}), then assign_task each lane${
          carried ? "; after ledger_add of this cycle's findings, jev_find_duplicates pairs them with the carried ones (link_duplicate a re-report into its carried original)" : ""
        }`,
      };
    });
  },
};

// Validate a prompt file for any task kind; returns its absolute path.
function checkPromptFile(state, p) {
  const promptFile = resolveAgainst(state.base_dir, expandHome(requireString(p, "prompt_file")));
  let st;
  try {
    st = fs.statSync(promptFile);
  } catch {
    throw new ToolError(`prompt file not found: ${promptFile} (write the lane prompt first)`);
  }
  if (!st.isFile() || st.size === 0) throw new ToolError(`prompt file is not a non-empty regular file: ${promptFile}`);
  const head = Buffer.alloc(8);
  const fd = fs.openSync(promptFile, "r");
  try {
    fs.readSync(fd, head, 0, 8, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (head.toString("utf8").trimStart().startsWith("--"))
    throw new ToolError(`prompt file starts with '--' (frontmatter/dashes) — the companion CLI would parse it as a flag: ${promptFile}`);
  return promptFile;
}

// `cd <dir> && <command>` for a generated command that must run elsewhere (a merged worktree).
function inDir(dir, command) {
  if (dir === undefined) return command;
  const d = expandHome(requireString(dir, "cwd"));
  if (!path.isAbsolute(d) || !fs.existsSync(d) || !fs.statSync(d).isDirectory()) throw new ToolError(`cwd must be an existing absolute directory: ${d}`);
  return `cd ${shq(d)} && ${command}`;
}

// Optional per-lane companion tuning: --effort (validated per CLI) and --timeout-sec.
function laneTuning(item, lane) {
  const out = {};
  if (item.model !== undefined) {
    if (typeof item.model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(item.model) || item.model === "default")
      throw new ToolError(`model for ${lane} must be an explicit model id`);
    if (item.effort === undefined) throw new ToolError(`model for ${lane} requires explicit effort`);
    out.model = item.model;
  }
  if (item.effort !== undefined) {
    const err = effortError(lane, item.effort);
    if (err) throw new ToolError(err);
    out.effort = item.effort;
  }
  if (out.model) {
    const synced = resolveModelForEffort(laneBase(lane), out.model, out.effort);
    out.model = synced.model;
    out.effort = synced.effort ?? out.effort;
  }
  if (item.timeout_sec !== undefined) out.timeout_sec = requireInt(item.timeout_sec, `timeout_sec for ${lane}`, { min: 60 });
  if (item.idle_timeout_sec !== undefined) out.idle_timeout_sec = requireInt(item.idle_timeout_sec, `idle_timeout_sec for ${lane}`, { min: 60 });
  return out;
}

function parseBackup(raw, primary) {
  const item = typeof raw === "string" ? { lane: raw } : raw;
  if (typeof item !== "object" || item === null) throw new ToolError(`backup for ${primary} must be a lane id or {lane, ...}`);
  const lane = requireLaneId(item.lane);
  if (lane === primary) throw new ToolError(`backup for ${primary} cannot be the lane itself`);
  return { lane, ...laneTuning(item, lane) };
}

// After a primary lane fails twice in a cycle: its backup takes the lens over (same role and lens),
// and the primary sits out every later cycle. No operator decision, no in-session fallback.
function failOver(state, name) {
  const primary = state.lanes[name];
  const b = primary.backup;
  if (!b || primary.replaced_by || Object.hasOwn(state.lanes, b.lane)) return null;
  const { lane: backupName, ...tuning } = b;
  state.lanes[backupName] = {
    role: primary.role,
    lens: primary.lens,
    ...tuning,
    companion: resolveCompanion(laneBase(backupName)),
    status: "unassigned",
    task: null,
    results: [],
    aux_tasks: [],
    aux_results: [],
    added_cycle: state.cycle,
    backup_for: name,
  };
  primary.replaced_by = backupName;
  primary.results.push({
    cycle: state.cycle,
    abandoned: true,
    failed_over_to: backupName,
    dead: true,
    verdict: null,
    must_fix: null,
    exit_code: null,
    contract_ok: true,
    verdict_source: `failed over to ${backupName}`,
    output_file: null,
    task: null,
    returned_at: nowIso(),
  });
  primary.status = "dead";
  pushEvent(state, `lane ${name} failed twice in cycle ${state.cycle}: failed over to backup ${backupName} (${primary.role}${primary.lens ? `: ${primary.lens}` : ""})`);
  return backupName;
}

// where a review run keeps the state of the Rex tabs its lanes open (rex.mjs; unused outside Rex)
function rexTabsRoot(state) {
  return path.join(state.base_dir, "review-run", "rex", state.run_id);
}

// ---------- lane submissions (submit_review, served by `review-tracker.mjs --lane`) ----------
// assign_task (kind=review) writes a per-attempt lane config under the temp dir (the read-only sandboxes allow writes
// there, not under the repo) and prefixes the command with SPEC_LANE_CONFIG. The lane-side server never touches
// tracker.json: submit_review checks the review and writes it to the attempt's spool file; record_result ingests it.
// The token stops mis-wired and stale submissions; the lane process can read the config, so it does not stop a lane
// that sets out to impersonate another.
const LANES_TMP = path.join(os.tmpdir(), "review-tracker-lanes");
const laneSlug = (s) => String(s).toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 80) || "x";
const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

function writeLaneSubmitConfig(state, laneName, lane, attempt, attemptId, target, diffScoped) {
  const dir = path.join(LANES_TMP, laneSlug(state.run_id), `${laneSlug(laneName)}-c${state.cycle}-a${attempt}`);
  fs.mkdirSync(dir, { recursive: true });
  const token = crypto.randomBytes(24).toString("hex");
  const config = path.join(dir, "lane.json");
  const spool = path.join(dir, "review.json");
  const mcpConfig = path.join(dir, "mcp.json");
  fs.rmSync(spool, { force: true });
  atomicWrite(mcpConfig, JSON.stringify({ mcpServers: laneMcpServers(state, lane.role, config) }, null, 2) + "\n");
  const allowed = laneServersFor(state, lane.role).map(([n, d]) => ({ name: n, deny_tools: d.deny_tools ?? [] }));
  atomicWrite(config, JSON.stringify({
    run_id: state.run_id, lane: laneName, role: lane.role, stage: state.skeleton_stage ?? "ralplan", cycle: state.cycle,
    attempt_id: attemptId, target: target ?? null, diff_scoped: Boolean(diffScoped), token, spool, mcp_config: mcpConfig, servers: allowed,
    ...(state.reachability_rules ? { reachability_rules: true } : {}),
    ...(state.monotonic_gate === true ? { monotonic_gate: true } : {}),
    ...(fixLocked(state) ? { fix_locked: true } : {}),
  }, null, 2) + "\n");
  return { config, spool, mcp_config: mcpConfig, token_sha256: sha256(token) };
}

const RESERVED_LANE_SERVERS = new Set(["review-tracker", "orbstack", "spec-lane", "plugin_spec-workflow_review-tracker", "plugin_spec-workflow_orbstack"]);
const SELF = fileURLToPath(import.meta.url);

// The allowlisted servers this lane's stance gets.
function laneServersFor(state, role) {
  return Object.entries(state.lane_mcp_servers ?? {}).filter(([, d]) => !d.roles?.length || d.roles.includes(role));
}

function laneMcpServers(state, role, config) {
  const out = {};
  for (const [name, d] of laneServersFor(state, role)) out[name] = { command: d.command, args: d.args ?? [], ...(d.env ? { env: d.env } : {}) };
  out["spec-lane"] = { command: process.execPath, args: [SELF, "--lane"], env: { SPEC_LANE_CONFIG: config } };
  return out;
}

const tomlKey = (k) => (/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k));
const tomlVal = (v) => Array.isArray(v) ? `[${v.map(tomlVal).join(", ")}]` : v && typeof v === "object" ? `{ ${Object.entries(v).map(([k, x]) => `${tomlKey(k)} = ${tomlVal(x)}`).join(", ")} }` : JSON.stringify(v);

// Codex has no strict MCP flag: the user's own servers are switched off one by one (best effort; cached per process).
let codexServersCache = null;
function codexUserServers() {
  if (codexServersCache) return codexServersCache;
  let names = [];
  try {
    const r = spawnSync(process.env.CODEX_BIN || "codex", ["mcp", "list", "--json"], { encoding: "utf8", timeout: 8000 });
    const j = JSON.parse(r.stdout || "[]");
    names = (Array.isArray(j) ? j : Object.values(j.servers ?? j)).map((s) => s?.name).filter((n) => typeof n === "string");
  } catch {}
  return (codexServersCache = names);
}

// Flags that give a lane its integrations, per CLI. Claude and Codex take them on the command line; Grok and Muse
// read SPEC_LANE_CONFIG in their companions (no per-run MCP flag).
function laneMcpFlags(state, laneName, role, submit) {
  const cli = laneBase(laneName);
  const allowed = laneServersFor(state, role);
  const servers = laneMcpServers(state, role, submit.config);
  if (cli === "claude") {
    const deny = [
      ...allowed.flatMap(([n, d]) => (d.deny_tools ?? []).map((t) => `mcp__${n}__${t}`)),
      "mcp__plugin_spec-workflow_review-tracker", "mcp__plugin_spec-workflow_orbstack", "mcp__review-tracker", "mcp__orbstack",
    ];
    const allow = ["mcp__spec-lane__submit_review", ...allowed.map(([n]) => `mcp__${n}`)];
    return ["--mcp-config", submit.mcp_config, "--strict-mcp-config", "--allowed-tools", allow.join(","), "--disallowed-tools", deny.join(",")];
  }
  if (cli === "codex") {
    const c = [];
    for (const [n, d] of Object.entries(servers)) {
      const k = `mcp_servers.${tomlKey(n)}`;
      c.push(`${k}.command=${tomlVal(d.command)}`, `${k}.args=${tomlVal(d.args)}`);
      if (d.env) c.push(`${k}.env=${tomlVal(d.env)}`);
      const deny = state.lane_mcp_servers?.[n]?.deny_tools;
      if (deny?.length) c.push(`${k}.disabled_tools=${tomlVal(deny)}`);
    }
    // a run that declares an allowlist switches the user's other Codex servers off for its lanes
    if (allowed.length && process.env.REVIEW_TRACKER_CODEX_MCP_LIST !== "0")
      for (const n of codexUserServers()) if (!Object.hasOwn(servers, n)) c.push(`mcp_servers.${tomlKey(n)}.enabled=false`);
    return c.flatMap((v) => ["--config", v]);
  }
  return [];
}

// The submission for this attempt, or null (none, or not this attempt's).
function readLaneSubmission(task) {
  if (!task?.submit) return null;
  let sub;
  try { sub = JSON.parse(fs.readFileSync(task.submit.spool, "utf8")); } catch { return null; }
  if (!sub || sub.attempt_id !== task.attempt_id || sha256(sub.token ?? "") !== task.submit.token_sha256) return null;
  return sub;
}

function companionCommand(state, laneName, lane, promptFile, outputFile, errFile, kind = "review", ran = null) {
  const companion = resolveCompanion(laneBase(laneName));
  if (!companion)
    throw new ToolError(`no companion script found for lane ${laneName} (plugin cache missing) — ` +
      (lane.model ? "restore the bundled companion and retry the approved lane" :
        "dispatch per SKILL.md raw-CLI fallback and pass command= plus output_file"));
  lane.companion = companion;
  const idle = lane.idle_timeout_sec ?? IDLE_TIMEOUT_DEFAULTS[laneBase(laneName)];
  // a routed review task (PD-14) launches the pair its decision ran, for that task only; the lane keeps its saved settings
  const model = ran ? ran.model : lane.model;
  const effort = ran ? ran.effort : lane.effort;
  const tuning = [
    ...(model ? ["--model", shq(model)] : []),
    ...(effort ? ["--effort", effort] : []),
    ...(lane.timeout_sec ? ["--timeout-sec", String(lane.timeout_sec)] : []),
    ...(idle ? ["--idle-timeout-sec", String(idle)] : []),
  ];
  // inside Rex: the lane runs as a live session in the run's tab (a retry or the next cycle replaces the lane's pane)
  const rex = REX.laneMetaPrefix({
    outputFile, tabsRoot: rexTabsRoot(state), tab: `review ${state.name ?? state.run_id}`,
    label: kind === "review" ? `${laneName} c${state.cycle}` : `${laneName} ${kind}`,
    key: kind === "review" ? laneName : `${laneName}:${path.basename(outputFile)}`,
    run_id: state.run_id, lane: laneName, kind,
  });
  const pending = kind === "review" ? lane.task_submit_pending : null;
  const submit = pending ? `SPEC_LANE_CONFIG=${shq(pending.config)} ` : "";
  if (pending) tuning.push(...laneMcpFlags(state, laneName, lane.role, pending).map(shq));
  const approved = model ? `SPEC_APPROVED_MODEL=${shq(model)} SPEC_APPROVED_EFFORT=${shq(effort)} ` : "";
  return `${submit}${rex}${approved}node ${shq(companion)} task --read-only${tuning.length ? ` ${tuning.join(" ")}` : ""} "$(cat ${shq(promptFile)})" > ${shq(outputFile)} 2> ${shq(errFile)}`;
}

// Aux tasks (attest = cross-examination, propose = expert-authored fix) ride
// beside the review task: they never touch lane.status or the review budget,
// each with its own task id (several may run on one lane), every lane stays read-only (a proposal is text the
// operator applies).
function launchSettings(lane, task) {
  // a routed review task compares its effective settings with the pair that task ran with (task.ran), not the lane's saved pair
  const pair = task?.ran ?? (lane.model ? { model: lane.model, effort: lane.effort } : null);
  if (!pair) return {};
  const approved = { model: pair.model, effort: pair.effort };
  let effective = null;
  if (task?.err_file) {
    let fd;
    try {
      fd = fs.openSync(task.err_file, "r");
      const buf = Buffer.alloc(4096);
      const size = fs.readSync(fd, buf, 0, buf.length, 0);
      const match = /^[a-z]+-companion: task [^\n]* model=([^ \n]+) effort=([^ \n]+)/m.exec(buf.toString("utf8", 0, size));
      if (match) effective = { model: match[1], effort: match[2] };
    } catch (err) {
      if (!["ENOENT", "EACCES", "EISDIR"].includes(err.code)) throw err;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return { launch_settings: { approved, effective } };
}

// ---------- plan-review lane routing (effort-only, every turn) ----------
//
// A review run saves `routing: {mode, mode_reason, menu, ceiling, policy_version, decisions}` (PD-3). At each review or aux
// (attest/propose) assignment the tracker asks the router once (PD-17: synchronous) and, in `live`, launches the routed effort
// while keeping the lane's configured provider and model family fixed.

const TIER_LIST = Router.TIERS;
const SEV_KEY = { CRITICAL: "critical", MAJOR: "major", MINOR: "minor", NOTE: "note" };

// The routing settings of create_run, validated before anything is written: {mode, mode_reason, menu, ceiling}.
function resolveRunRouting(params) {
  if (params.routing !== undefined && !Router.MODES.includes(params.routing))
    throw new ToolError(`routing ${JSON.stringify(params.routing)} must be one of ${Router.MODES.join("|")}`);
  const ceiling = params.routing_ceiling === undefined ? null : params.routing_ceiling;
  if (ceiling !== null && !TIER_LIST.includes(ceiling)) throw new ToolError(`routing_ceiling: ${JSON.stringify(ceiling)} must be one of ${TIER_LIST.join("|")}`);
  const requested = params.routing_policy;
  if (requested !== undefined && !Router.policyFor(requested)) throw new ToolError(`routing_policy: ${JSON.stringify(requested)} must be one of ${Object.keys(Router.ROUTING_POLICIES).join("|")}`);
  let mode;
  if (params.routing === undefined && params.gate_for !== undefined) mode = { mode: "off", mode_reason: "gate run: routed when the build passes its routing" };
  else mode = Router.resolveMode({ requested: params.routing });
  // the default menu is a file of the server; a run that routes nothing does not need it
  let supplied = params.routing_menu;
  if (supplied === undefined) {
    try {
      supplied = Router.defaultMenu();
    } catch (err) {
      if (mode.mode === "off") return { ...mode, menu: null, ceiling, policy_version: Router.policyVersionFor({ mode: mode.mode, requested }) };
      throw new ToolError(`routing_menu: the default menu could not be read: ${err.message}`);
    }
  }
  const modelBindings = Array.isArray(params.lanes)
    ? params.lanes.flatMap((item) => {
        if (!item || typeof item !== "object" || typeof item.lane !== "string") return [];
        const out = [];
        if (typeof item.model === "string" && item.model) out.push({ vendor: laneBase(item.lane), model: item.model });
        if (item.backup && typeof item.backup === "object" && typeof item.backup.lane === "string" && typeof item.backup.model === "string" && item.backup.model) {
          out.push({ vendor: laneBase(item.backup.lane), model: item.backup.model });
        }
        return out;
      })
    : [];
  const checked = Router.validateMenu(supplied, { effortError, ceiling, modelBindings });
  if (!checked.ok) throw new ToolError(`routing_menu refused: ${checked.error}`);
  return { ...mode, menu: checked.menu, ceiling, policy_version: Router.policyVersionFor({ mode: mode.mode, requested }) };
}

// What the create result and status show: the effective mode (the kill switch is read now) with the saved menu and ceiling.
// One row per decision point the run holds (plan_review, or gate on a build's gate run), the columns of a build's report.
function routingSummary(decisions) {
  const points = Router.SUMMARY_POINTS.concat("plan_review").filter((p) => decisions.some((d) => d?.point === p));
  return Router.summarizeByPoint(decisions, points);
}

function routingView(state) {
  const r = state.routing;
  if (!r) return null;
  const eff = Router.effectiveMode(r);
  return { mode: eff.mode, mode_reason: eff.mode_reason, menu: r.menu ?? null, ceiling: r.ceiling ?? null };
}

// The "Never acceptable" lines of `## Stakes` (PD-11): from the approved spec beside the plan (<slug>.md for <slug>.plan.md), else
// from the plan's own section. Each nested bullet under "- Never acceptable:" is one line, indentation trimmed, joined by newlines.
function stakesLinesOf(text) {
  const lines = String(text).split("\n");
  // lines inside a fenced code block (``` or ~~~) are examples, never the section
  const fenced = [];
  let fence = null;
  for (const l of lines) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (fence) {
      fenced.push(true);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /^\s*$/.test(l.slice(m[0].length))) fence = null;
    } else if (m) {
      fenced.push(true);
      fence = m[1];
    } else fenced.push(false);
  }
  const start = lines.findIndex((l, i) => !fenced[i] && l.trimEnd() === "## Stakes");
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && !fenced[i] && /^## /.test(l));
  if (end < 0) end = lines.length;
  const section = lines.slice(start + 1, end).filter((_, i) => !fenced[start + 1 + i]);
  const head = section.findIndex((l) => /^\s*[-*]\s*Never acceptable\s*:/i.test(l));
  if (head < 0) return null;
  const indent = section[head].match(/^\s*/)[0].length;
  const out = [];
  const inline = section[head].replace(/^\s*[-*]\s*Never acceptable\s*:/i, "").trim();
  if (inline) out.push(inline);
  for (const l of section.slice(head + 1)) {
    if (!l.trim()) continue;
    if (l.match(/^\s*/)[0].length <= indent) break;
    out.push(l.trim());
  }
  return out.join("\n");
}
function planStakes(state) {
  if (state.gate_for) return typeof state.routing_stakes === "string" ? state.routing_stakes : ""; // PD-11: a gate run takes them from its build
  const plan = state.artifact_path;
  if (typeof plan !== "string" || !plan) return "";
  const m = /^(.*)\.plan\.md$/.exec(plan);
  if (m && fs.existsSync(`${m[1]}.md`)) {
    const fromSpec = stakesLinesOf(fs.readFileSync(`${m[1]}.md`, "utf8"));
    if (fromSpec !== null) return fromSpec;
  }
  return fs.existsSync(plan) ? (stakesLinesOf(fs.readFileSync(plan, "utf8")) ?? "") : "";
}

// numstat rows of the cycle's plan diff, from stored snapshot copies; in Cycle 1 (or full-plan review), measure the whole plan.
function planDiffstat(state) {
  const name = path.basename(state.artifact_path ?? "") || "plan.md";
  const d = cycleDiff(state);
  if (!d) {
    if (typeof state.artifact_path === "string" && state.artifact_path && fs.existsSync(state.artifact_path)) {
      try {
        const text = fs.readFileSync(state.artifact_path, "utf8");
        const lines = text ? text.split("\n").length : 0;
        return [{ path: name, added: lines, removed: 0 }];
      } catch {}
    }
    return [];
  }
  const a = snapshotCopy(state.base_dir, d.from);
  const b = snapshotCopy(state.base_dir, d.to);
  if (!a || !b) return [];
  const r = spawnSync("git", ["diff", "--no-index", "--numstat", "--", a, b], { encoding: "utf8", timeout: 5000 });
  const num = (v) => (v === "-" ? null : Number(v));
  return String(r.stdout ?? "").split("\n").filter(Boolean).flatMap((line) => {
    const [added, removed] = line.split("\t");
    return /^(\d+|-)$/.test(added) && /^(\d+|-)$/.test(removed) ? [{ path: name, added: num(added), removed: num(removed) }] : [];
  });
}

// Open findings of the ledger: not ADJUDICATED-INVALID or STALE, and not shown resolved by the gate model (IC-8).
const openViews = (state) => G.defectViews(state).filter((d) => !d.dismissed && !d.resolved);
// PD-7: ADOPTED findings whose latest fix awaits an attestation (the tracker's own rule for who may attest it), and CRITICALs whose FIXED attestation is on a superseded gated revision (re-attest).
const awaitingViews = (state) => { const stale = new Set(G.gateHolds(state).stale_critical.map((d) => d.id)); return G.defectViews(state).filter((d) => d.disposition === "ADOPTED" && d.fix_landed && (!d.fix_attestation || stale.has(d.id))); };

// The decision point of a review run's assignments: a gate run (gate_for set) routes at `gate`, every other review run at `plan_review`.
const reviewPoint = (state) => (state.gate_for ? "gate" : "plan_review");

// The tier a lane's review ran in `cycle`: the tier of the last decision recorded for an attempt that ran. An attempt closed as
// abandoned (a forced re-assignment, abandon_lane) or dead never counts: its tier is not what the lane ran. A lane with no such
// decision (routing off, the kill switch on the attempt that ran) ran its fixed settings.
function reviewTierRan(state, laneName, cycle) {
  const closedUnrun = new Set((state.lanes?.[laneName]?.results ?? []).filter((r) => r.cycle === cycle && (r.abandoned || r.dead) && r.task?.attempt_id).map((r) => r.task.attempt_id));
  const ds = (state.routing?.decisions ?? []).filter((d) => d.lane === laneName && d.cycle === cycle && d.point === reviewPoint(state) && d.fixed !== "aux task" && d.role !== "attest" && d.role !== "propose" && d.state?.role !== "attest" && d.state?.role !== "propose" && !closedUnrun.has(d.task_id));
  const tier = ds.at(-1)?.ran?.tier;
  return TIER_LIST.includes(tier) ? tier : null;
}

// {tier, ranFixed}: the tier the lane ran in the last earlier cycle in which it reported a CRITICAL or MAJOR that is still open.
function reviewMinTier(state, laneName) {
  let last = null;
  for (const d of openViews(state))
    for (const r of d.reports)
      if (r.lane === laneName && r.live && (r.severity === "CRITICAL" || r.severity === "MAJOR") && Number.isInteger(r.cycle) && r.cycle >= 1 && r.cycle < state.cycle)
        last = Math.max(last ?? 0, r.cycle);
  if (last === null) return { tier: null, ranFixed: false };
  const tier = reviewTierRan(state, laneName, last);
  return { tier, ranFixed: tier === null };
}

// The facts the build wrote onto a gate run for its current cycle (open_wave_gate), or null when none are there for this cycle.
function gateFacts(state) {
  const g = state.gate_routing;
  return g && typeof g === "object" && g.cycle === state.cycle ? g : null;
}

// The fixed reason of a review assignment, or null when effort-routed. Never throws: a record it cannot read counts as holding.
function reviewFixedReason(state, laneName, mode) {
  try {
    if (state.gate_for) {
      // Every wave gate (including the closing gate) routes effort per turn when gate facts are present for this cycle.
      const g = gateFacts(state);
      if (!g) return "missing gate facts";
    } else {
      const stage = state.skeleton_stage ?? "ralplan";
      if (stage !== "ralplan") return `stage ${stage}`;
    }
    if (mode === "live" && reviewMinTier(state, laneName).ranFixed) return "earlier review ran fixed settings";
    const list = state.routing?.menu?.[laneBase(laneName)];
    if (!Array.isArray(list) || list.length === 0) return `no menu for ${laneBase(laneName)}`;
    return null;
  } catch {
    return "earlier review ran fixed settings";
  }
}
function reviewMinTierRead(state, laneName) {
  try {
    return reviewMinTier(state, laneName).tier;
  } catch {
    return "high"; // a record it does not understand counts as high
  }
}

// PD-2's test hook: makes the routing block throw before its facts are built, or after decide returned.
function routingBlockHook() {
  if (process.env.REVIEW_TRACKER_JEV_FAKE !== "1" || !process.env.REVIEW_TRACKER_ROUTING_FAKE) return null;
  try {
    return JSON.parse(process.env.REVIEW_TRACKER_ROUTING_FAKE).throw_in_block ?? null;
  } catch {
    return null;
  }
}

const choiceOf = (c) => ({ vendor: c.vendor ?? null, model: c.model ?? null, effort: c.effort ?? null, tier: null });

// The inputs of a review decision (buildReviewState input, facts, fixed settings).
function reviewInputs(state, laneName, lane, { diff = true, pre }) {
  const views = G.defectViews(state);
  const open_findings = { critical: 0, major: 0, minor: 0, note: 0 };
  for (const d of views) if (!d.dismissed && !d.resolved && SEV_KEY[d.severity]) open_findings[SEV_KEY[d.severity]] += 1;
  const gate = state.gate_for ? gateFacts(state) : null;
  const diffstat = !diff ? [] : state.gate_for ? (Array.isArray(gate?.diffstat) ? gate.diffstat : []) : planDiffstat(state);
  const input = {
    role: lane.role,
    lens: lane.lens ?? null,
    cycle: state.cycle,
    diffstat,
    open_findings,
    awaiting_attestation: views.filter((d) => d.disposition === "ADOPTED" && d.fix_landed && !d.fix_attestation).length,
    stakes: planStakes(state),
    ...(state.gate_for ? { landed_tasks: gate?.landed_tasks, gate_scope: gate?.gate_scope } : {}),
  };
  const facts = {
    protected: false, streak: 0, iteration: null, replan: false, prev_tier: null, min_tier: pre.min_tier, fixed_reason: pre.fixed_reason,
    locked_vendor: null, tests_docs_only: null,
    changed_lines: diff && diffstat.length
      ? diffstat.reduce((n, r) => n + (r.added ?? 0) + (r.removed ?? 0), 0)
      : (diff && (state.gate_for ? gate : cycleDiff(state)) ? 0 : null),
  };
  const fixed = choiceOf({ vendor: laneBase(laneName), model: lane.model ?? null, effort: lane.effort ?? null });
  return { input, facts, fixed };
}

// The decision of the outer catch: the routing block threw before decide returned. Built from the pre-block reads alone.
function caughtDecision(state, laneName, eff, pre, fixed, extra) {
  const legacy = Router.isLegacyMenu(state.routing?.menu);
  const base = {
    id: `d-${crypto.randomUUID()}`, point: extra.point, ...(extra.role ? { role: extra.role } : {}), lane: laneName, cycle: state.cycle, ...(extra.task_id ? { task_id: extra.task_id } : {}),
    mode: eff.mode, ...(legacy ? {} : { effort_only: true }), state: null, state_sha256: null,
    facts: { protected: null, streak: null, iteration: null, replan: null, prev_tier: null, min_tier: pre.min_tier, fixed_reason: pre.fixed_reason, locked_vendor: null, tests_docs_only: null, changed_lines: null },
    qset: Router.ROUTING_QSET, jev_model: null, answers: null, answers_received: null, latency_ms: 0, jev_usage: null,
    policy_version: (Router.policyFor(state.routing?.policy_version) ?? Router.ROUTING_POLICY).version, trace: { demand: null, tier: null, guards: [] },
    fixed_choice: { ...fixed }, routed: { ...fixed }, ran: { ...fixed }, caught: true,
  };
  if (pre.fixed_reason) return { ...base, fixed: pre.fixed_reason, rules_only: null };
  const out = { ...base, fallback: "error", error_detail: String(extra.err?.message ?? extra.err).slice(0, 300), rules_only: { tier: "fixed", label: "routing error", model: fixed.model, effort: fixed.effort } };
  // spec D7 as amended: a live plan-review fallback keeps the minimum tier an earlier defect set
  const entry = eff.mode === "live" && TIER_LIST.includes(pre.min_tier)
    ? (legacy
        ? (state.routing?.menu?.[fixed.vendor] ?? []).find((e) => e?.tier === pre.min_tier)
        : Router.effortOf(state.routing?.menu, fixed.vendor, fixed.model, pre.min_tier))
    : null;
  if (entry) {
    out.ran = { vendor: fixed.vendor, model: entry.model, effort: entry.effort, tier: pre.min_tier };
    out.trace = { ...out.trace, guards: [{ guard: "monotonic", from: null, to: pre.min_tier, why: `an earlier defect set the minimum tier ${pre.min_tier}; a fallback never runs below it` }] };
  }
  return out;
}

// One routing decision for a review assignment (point plan_review), appended to routing.decisions; the caller's save stores it with
// the assignment. Returns the decision, or null when routing is off now or the run has none. Never throws.
function routeReviewAssignment(state, laneName, lane, taskId) {
  let eff;
  try {
    if (!state.routing) return null;
    eff = Router.effectiveMode(state.routing);
    if (eff.mode === "off") return null;
  } catch {
    return null;
  }
  const point = reviewPoint(state);
  const pre = { fixed_reason: reviewFixedReason(state, laneName, eff.mode), min_tier: reviewMinTierRead(state, laneName) };
  let fixed = choiceOf({ vendor: laneBase(laneName), model: lane.model, effort: lane.effort });
  let decision;
  try {
    if (routingBlockHook() === "before_facts") throw new Error("routing block failed before its facts (test hook)");
    const built = reviewInputs(state, laneName, lane, { pre });
    fixed = built.fixed;
    decision = Router.decide({
      state: Router.buildReviewState(built.input, point),
      facts: built.facts,
      menu: state.routing.menu,
      legacy_saved_run: Router.isLegacyMenu(state.routing.menu),
      ceiling: state.routing.ceiling ?? null,
      fixed,
      mode: state.routing,
      point,
      role: lane.role,
      lane: laneName,
      cycle: state.cycle,
      task_id: taskId,
    });
    if (routingBlockHook() === "after_facts") throw new Error("routing block failed after its facts (test hook)");
    if (!decision) return null;
  } catch (err) {
    decision = caughtDecision(state, laneName, eff, pre, fixed, { point, role: lane.role, task_id: taskId, err });
  }
  (state.routing.decisions ??= []).push(decision);
  return decision;
}

// Effort-only routing for an aux assignment (attest, propose): evaluates the targeted findings and applies effort per turn
// while keeping the lane's configured provider and model family fixed. Never throws.
function routeAuxAssignment(state, laneName, lane, taskId, kind, findings) {
  let eff;
  try {
    if (!state.routing) return null;
    eff = Router.effectiveMode(state.routing);
    if (eff.mode === "off") return null;
  } catch {
    return null;
  }
  const point = reviewPoint(state);
  let fixedReason = null;
  if (state.gate_for && !gateFacts(state)) fixedReason = "missing gate facts";
  else if (!state.gate_for && (state.skeleton_stage ?? "ralplan") !== "ralplan") fixedReason = `stage ${state.skeleton_stage}`;
  else {
    const list = state.routing?.menu?.[laneBase(laneName)];
    if (!Array.isArray(list) || list.length === 0) fixedReason = `no menu for ${laneBase(laneName)}`;
  }
  const severeBatch = findings.some((f) => f.severity === "CRITICAL" || f.severity === "MAJOR");
  const pre = { fixed_reason: fixedReason, min_tier: severeBatch ? reviewMinTierRead(state, laneName) : null };
  let fixed = choiceOf({ vendor: laneBase(laneName), model: lane.model, effort: lane.effort });
  let decision;
  try {
    const built = reviewInputs(state, laneName, lane, { diff: true, pre });
    const targetedCounts = { critical: 0, major: 0, minor: 0, note: 0 };
    for (const f of findings) {
      if (SEV_KEY[f.severity]) targetedCounts[SEV_KEY[f.severity]] += 1;
    }
    built.input.role = kind;
    built.input.open_findings = targetedCounts;
    built.input.awaiting_attestation = kind === "attest" ? findings.length : built.input.awaiting_attestation;
    fixed = built.fixed;
    decision = Router.decide({
      state: Router.buildReviewState(built.input, point),
      facts: built.facts,
      menu: state.routing.menu,
      legacy_saved_run: Router.isLegacyMenu(state.routing.menu),
      ceiling: state.routing.ceiling ?? null,
      fixed,
      mode: state.routing,
      point,
      role: kind,
      lane: laneName,
      cycle: state.cycle,
      task_id: taskId,
    });
    if (!decision) return null;
  } catch (err) {
    decision = caughtDecision(state, laneName, eff, pre, fixed, { point, role: kind, task_id: taskId, err });
  }
  (state.routing.decisions ??= []).push(decision);
  return decision;
}

// The default attest/propose prompt, rendered when assign_task gets no prompt_file: the findings with their claims, what
// the lane is pointed at, and the output contract record_result parses. On a runtime run it names the receipt ids a FIXED
// line may cite (the adoption baseline, and on a gate run the build's merge-recorded finding check), because a FIXED line
// without its E- id is refused and costs a second paid attestation.
function mergeRecordedChecks(state, id) {
  if (!state.gate_for) return [];
  try {
    const build = loadRun(state.gate_for, { kind: "implement" });
    return [...new Set((build.waves ?? []).map((w) => w.merge?.runtime_evidence?.[id]).filter(Boolean))];
  } catch { return []; }
}

function renderAuxPrompt(state, kind, findings, planFile) {
  const out = [];
  const revision = planFile && isDeployedPlanReview(state) ? planFile.sha256 : gatedSnapshot(state);
  const target = state.gate_for ? `the merged head ${revision ?? "(not recorded)"} of build ${state.gate_for}` :
    state.artifact_path ? `${state.artifact_path}${revision ? ` (revision ${revision})` : ""}` : revision ? `revision ${revision}` : "the reviewed artifact";
  out.push(kind === "attest"
    ? `# Cross-examination (cycle ${state.cycle})\n\nCheck each finding below against ${target}. Read or run what you need; do not trust the description.`
    : `# Proposed fix (cycle ${state.cycle})\n\nWrite a fix for each ADOPTED finding below, against ${target}. Another lane attests it later.`);
  if (kind === "attest" && state.runtime_skipped)
    out.push(`This plan review has no deployment (${state.runtime_skipped.reason}). Check each finding against the plan text and cite the plan lines you read; for an adopted finding, FIXED means the plan as it stands now resolves the original claim. No OrbStack receipt is needed or possible.`);
  const plan = gatedPlan(state, planFile);
  const planMemo = { plan };
  const isPinned = (f) => G.defectOf(state, f.id).disposition === "ADOPTED" && planObligation(state, f.runtime_obligation, planMemo);
  const pinned = new Set(findings.filter(isPinned).map((f) => f.id));
  const judgedOnPlan = (f) => G.defectOf(state, f.id).disposition === "ADOPTED" && !pinned.has(f.id) && Boolean(deployedReviewPlan(state, planMemo));
  const onReceipts = findings.filter((f) => !pinned.has(f.id) && !judgedOnPlan(f)).map((f) => f.id);
  if (kind === "attest" && state.runtime && onReceipts.length)
    out.push((onReceipts.length < findings.length ? `For ${onReceipts.join(", ")}: ` : "") + "This run has a deployment: a CONFIRM, REFUTE or FIXED line counts only when its evidence cites the E- id of an OrbStack receipt (run_claim_check) on the current review target, verbatim. CANNOT-VERIFY needs none.");
  if (kind === "attest" && state.defect_lenses === true && findings.some((f) => G.defectOf(state, f.id).disposition === "ADOPTED"))
    out.push(`For each adopted finding: ${FIX_QUESTION} Such a fix is PARTIAL.`);
  for (const f of findings) {
    const d = G.defectOf(state, f.id);
    const fix = d.disposition === "ADOPTED";
    const lines = [`## ${f.id} (${d.severity ?? f.severity}, ${d.disposition ?? "unadjudicated"})`, "", f.description];
    if (f.ref) lines.push(`- ref: ${f.ref}`);
    for (const key of ["scope_ref", "trigger", "consequence", "evidence"]) if (f.claim?.[key]) lines.push(`- ${key}: ${f.claim[key]}`);
    if (f.repro) lines.push(`- repro: ${f.repro}`);
    if (f.fix) lines.push(`- suggested fix: ${f.fix}`);
    if (kind === "attest") {
      lines.push("", fix
        ? `Answer \`ATTEST ${f.id}: FIXED|PARTIAL|NOT-FIXED — evidence\` (its fix has landed: does the original claim still hold?).`
        : `Answer \`ATTEST ${f.id}: CONFIRM|REFUTE|CANNOT-VERIFY — evidence\` (is the claim true?).`);
      if (pinned.has(f.id)) {
        lines.push(`This finding is bound to pin ${f.runtime_obligation} of the plan. No receipt is needed or possible: the plan is not in the container. Read the plan as it stands now and cite its lines in every verdict, as plan:<line>, e.g. "ATTEST ${f.id}: PARTIAL — plan:${pinDeclarationLine(plan, f.runtime_obligation)} <what the line says>".`);
      } else if (judgedOnPlan(f)) {
        lines.push(`No receipt is needed: this fix is judged on the plan. Read the plan as it stands now and cite its lines in every verdict, as plan:<line>. Cite the lines that hold the fix: a FIXED counts only while those lines stand. E.g. "ATTEST ${f.id}: PARTIAL — plan:${stepsHeadingLine(plan.text) || 1} <what the line says>".`);
      } else if (state.runtime && fix) {
        // only receipts the tracker will take: a merge-recorded finding check valid on this head; otherwise a fresh replay
        let usable = [];
        try { usable = mergeRecordedChecks(state, f.id).filter((id) => gateFindingCheck(state, f.id, id).receipt); } catch {}
        if (usable.length) lines.push(`A FIXED line may cite ${usable.join(" or ")} verbatim (the build's finding check on this head), e.g. \`ATTEST ${f.id}: FIXED — ${usable[0]}: <what it shows>\`.`);
        if (f.runtime_disposition) lines.push(`${usable.length ? "Or" : "A FIXED line needs"} a replay of the adoption command ${f.runtime_disposition} with run_claim_check (claim ${f.id}, verdict contradicted, the line it prints now as expected, which must differ from the adoption line); cite the new E- id.`);
      }
    }
    out.push(lines.join("\n"));
  }
  out.push(kind === "attest"
    ? "## Output\n\nOne line per finding, each on its own line starting at column 1, exactly:\n\n`ATTEST F-NNN: STANCE — evidence`\n\nSTANCE is CONFIRM, REFUTE or CANNOT-VERIFY for an open finding and FIXED, PARTIAL or NOT-FIXED for an adopted one. A REFUTE needs evidence."
    : "## Output\n\nFor each finding: a heading with its id, then the patch as a unified diff or exact replacement blocks. Nothing else is applied.");
  return out.join("\n\n") + "\n";
}

function assignedPlanFacts(state, planFile, findings) {
  const gated = gatedPlan(state, planFile) ?? storedGatedPlan(state);
  return {
    snapshot: planFile.sha256,
    plan_path: state.artifact_path,
    plan_line_count: planLines(planFile.text).length,
    pinned_finding_ids: findings.filter((f) => gated?.pins.has(f.runtime_obligation)).map((f) => f.id),
  };
}

function assignAuxTask(state, laneName, lane, params, kind) {
  if (!Array.isArray(params.finding_ids) || params.finding_ids.length === 0)
    throw new ToolError(`${kind} tasks need finding_ids (non-empty array)`);
  // a merged finding resolves to the finding that carries it
  const findings = [...new Set(params.finding_ids.map((id) => liveFinding(state, id)))];
  if (kind === "propose") {
    for (const f of findings) {
      const d = G.defectOf(state, f.id);
      if (d.disposition !== "ADOPTED") throw new ToolError(`${f.id} is ${d.disposition ?? "unadjudicated"} — only ADOPTED findings get a proposed fix`);
      if (f.proposed_by && f.proposed_by !== laneName && !params.force)
        throw new ToolError(`${f.id} already has a proposal from ${f.proposed_by}; pass force=true to re-propose (logged)`);
    }
  }
  const planFile = kind === "attest" && state.runtime ? readPlanFile(state) : null;
  if (kind === "attest" && isDeployedPlanReview(state) && state.artifact_path && !planFile)
    throw new ToolError(`the plan file ${state.artifact_path} cannot be read, so an attest task cannot name the plan revision it is about: restore the file, or record the plan's new path with gate_status (snapshot + artifact_path), then assign the task again`);
  // Each aux task has its own id: a lane can run several at once (one per batch of findings),
  // and recording one never touches another. No slot, so no force needed to assign the next.
  const attempt =
    lane.aux_results.filter((r) => r.cycle === state.cycle && r.kind === kind).length + lane.aux_tasks.filter((t) => t.kind === kind).length + 1;
  const dir = reviewCycleDir(state, lane);
  fs.mkdirSync(dir, { recursive: true });
  // no prompt_file: render the default prompt (findings + output contract) into the cycle dir
  const rendered = params.prompt_file === undefined;
  let promptFile;
  if (rendered) {
    promptFile = path.join(dir, `${kind}-${laneSlug(laneName)}-${crypto.randomUUID()}.prompt.md`);
    atomicWrite(promptFile, renderAuxPrompt(state, kind, findings, planFile));
  } else promptFile = checkPromptFile(state, params.prompt_file);
  const outputFile = resolveAgainst(state.base_dir, params.output_file ?? path.join(dir, `${laneName}-${kind}-a${attempt}.md`));
  const errFile = resolveAgainst(state.base_dir, params.err_file ?? path.join(dir, `${laneName}-${kind}-a${attempt}.err`));
  if (params.command !== undefined && params.output_file === undefined)
    throw new ToolError("a custom command requires an explicit output_file (record_result parses that file)");
  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  state.aux_seq += 1;
  const taskId = `A-${String(state.aux_seq).padStart(3, "0")}`;
  const decision = params.command !== undefined ? null : routeAuxAssignment(state, laneName, lane, taskId, kind, findings);
  const ran = decision?.ran && decision.ran.tier != null && decision.mode === "live" ? { model: decision.ran.model, effort: decision.ran.effort } : null;
  const command = params.command ?? inDir(params.cwd, companionCommand(state, laneName, lane, promptFile, outputFile, errFile, kind, ran));
  lane.aux_tasks.push({
    id: taskId,
    attempt_id: crypto.randomUUID(),
    kind,
    finding_ids: findings.map((f) => f.id),
    command,
    prompt_file: promptFile,
    output_file: outputFile,
    err_file: errFile,
    cycle: state.cycle,
    ...(planFile && isDeployedPlanReview(state) ? assignedPlanFacts(state, planFile, findings) : {}),
    assigned_at: nowIso(),
    assigned_at_ms: Date.now(),
    ...(ran ? { ran } : {}),
  });
  if (kind === "propose") {
    for (const f of findings) {
      f.proposed_by = laneName;
      f.proposal = null;
    }
  }
  pushEvent(state, `lane ${laneName} ${kind} task ${taskId} assigned (cycle ${state.cycle}): ${findings.map((f) => f.id).join(", ")}`);
  saveRun(state);
  return {
    lane: laneName,
    cycle: state.cycle,
    kind,
    task_id: taskId,
    finding_ids: findings.map((f) => f.id),
    command,
    prompt_file: promptFile,
    output_file: outputFile,
    err_file: errFile,
    ...(rendered ? { prompt_rendered: true } : {}),
    output_contract:
      kind === "attest"
        ? "one line per finding: `ATTEST F-NNN: CONFIRM|REFUTE|CANNOT-VERIFY — evidence` (open findings) or `ATTEST F-NNN: FIXED|PARTIAL|NOT-FIXED — evidence` (adopted fixes); record_result kind=attest parses them"
        : "the patch as text (unified diff or exact replacement blocks) per finding; the operator applies it; a DIFFERENT lane must attest FIXED",
    note: `launch as a background Bash task; completion notification -> record_result with kind=${kind} task_id=${taskId}`,
  };
}

tools.assign_task = {
  description:
    "Assign a lane a task for the current cycle. kind=review (default): the lane's review; prompt file must exist (regular, non-empty); retry budget: a dead/violated lane can be re-assigned once per cycle, a returned lane never (no verdict shopping), an in-flight lane only with force=true. kind=attest: cross-examination of finding_ids (output contract ATTEST lines). kind=propose: expert-authored fix for ADOPTED finding_ids (a different lane must later attest FIXED). For attest/propose, prompt_file is optional: without it the tracker renders the prompt from finding_ids. Returns a ready-to-run command; kind=review also returns the lane's prompt_skeleton for this cycle (and plan_diff_cmd for a discover lane in a diff-scoped cycle). With require_skeleton, a discover prompt in a diff-scoped cycle must carry the scope section (the plan diff command). In a propose cycle of a diff-scoped run, review lanes are refused until gate_status has recorded the revision the applied proposals produced (snapshot + artifact_path): the lanes diff that revision. A review task records what it is pointed at (target: the cycle's snapshot, and from/to in a diff-scoped cycle); the gate counts a fix as reviewed only by a returned review whose target was declared after it.",
  schema: {
    type: "object",
    required: ["run_id", "lane"],
    properties: {
      run_id: { type: "string" },
      lane: { type: "string", description: "lane id as created (<cli> or <cli>-<tag>)" },
      prompt_file: { type: "string", description: "An existing prompt. For review tasks, prompt_values can render the current skeleton instead. For attest/propose, leave it out and the tracker renders one from finding_ids (each finding's claim, the stance to answer, the receipt ids a FIXED line may cite, and the ATTEST output contract); a prompt_file you pass replaces that and must carry the same contract" },
      prompt_values: { type: "object", description: "Review only. Map each placeholder name (without braces) to its text. The tracker inserts its ledger when applicable." },
      kind: { type: "string", enum: TASK_KINDS, description: "default review" },
      finding_ids: { type: "array", items: { type: "string" }, description: "required for attest/propose" },
      output_file: { type: "string" },
      err_file: { type: "string" },
      command: { type: "string", description: "override the generated command (output_file becomes required)" },
      cwd: { type: "string", description: "run the generated companion command from this directory (cd <cwd> && ...), e.g. a merged worktree; keeps the lane's effort/timeout tuning" },
      force: { type: "boolean" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    const lane = laneOrThrow(state, params.lane);
    if (params.force !== undefined && params.force !== true) throw new ToolError("force must be boolean true if provided");
    const force = params.force === true;
    if (params.command !== undefined) {
      if (lane.model) throw new ToolError("use the tracker-generated command for a lane with approved settings");
      requireString(params.command, "command", { max: 20000 });
    }
    if (params.output_file !== undefined) requireString(params.output_file, "output_file");
    if (params.err_file !== undefined) requireString(params.err_file, "err_file");
    const kind = params.kind ?? "review";
    if (!TASK_KINDS.includes(kind)) throw new ToolError(`kind must be one of ${TASK_KINDS.join(", ")}`);
    if (kind !== "review") {
      if (params.prompt_values !== undefined) throw new ToolError("prompt_values applies only to review tasks");
      return assignAuxTask(state, params.lane, lane, params, kind);
    }
    if (params.finding_ids !== undefined) throw new ToolError("finding_ids only apply to attest/propose tasks");
    if (proposalGateNeeded(state))
      throw new ToolError(
        `cycle ${state.cycle} runs the propose strategy and ${appliedProposals(state).join(", ")} ${appliedProposals(state).length > 1 ? "are" : "is"} applied in the plan: record that revision first (gate_status snapshot = the plan's sha256 now, artifact_path = the plan file) so the review lanes diff the revision with the proposals in it, then assign review lanes`,
      );

    if (lane.status === "returned") throw new ToolError(`lane ${params.lane} already returned this cycle — re-assignment refused (verdict shopping guard); use next_cycle`);
    if (lane.status === "assigned") {
      if (!force)
        throw new ToolError(`lane ${params.lane} is assigned and possibly in flight; pass force=true to re-assign (logged)`);
      // closing the in-flight attempt as abandoned keeps forced re-assignment inside the budget
      lane.results.push({
        cycle: state.cycle,
        abandoned: true,
        dead: true,
        verdict: null,
        must_fix: null,
        exit_code: null,
        contract_ok: true,
        verdict_source: "abandoned (forced re-assign)",
        output_file: lane.task?.output_file ?? null,
        task: lane.task ? { attempt_id: lane.task.attempt_id, command: lane.task.command, prompt_file: lane.task.prompt_file, err_file: lane.task.err_file, assigned_at: lane.task.assigned_at } : null,
        returned_at: nowIso(),
      });
      pushEvent(state, `lane ${params.lane} re-assigned by force while in flight (prior attempt recorded as abandoned — counted)`);
    }
    if (lane.replaced_by) throw new ToolError(`lane ${params.lane} failed over to ${lane.replaced_by}, which holds this lens now — assign_task lane=${lane.replaced_by}`);
    const attempts = lane.results.filter((r) => r.cycle === state.cycle).length;
    if ((lane.status === "dead" || lane.status === "violated") && attempts >= 2)
      throw new ToolError(
        `lane ${params.lane} exhausted its re-run budget this cycle (${attempts} attempts) — run that lens in-session per SKILL.md (abandon_lane retires it)`,
      );

    if (params.prompt_values !== undefined && params.prompt_file !== undefined)
      throw new ToolError("Use either prompt_file or prompt_values");
    const diff = (state.skeleton_stage ?? "ralplan") === "ralplan" ? cycleDiff(state) : null;
    const renderLedger = state.require_skeleton && lane.model && state.skeleton_stage === "ralplan" && lane.role === "verify";
    const generated = params.prompt_values !== undefined;
    let promptFile = generated ? null : checkPromptFile(state, params.prompt_file);
    let prompt;
    if (generated) {
      const values = params.prompt_values;
      if (!values || typeof values !== "object" || Array.isArray(values)) throw new ToolError("prompt_values must map placeholders to strings");
      const skeleton = skeletonFor(state, lane.role, lane.lens, params.lane);
      const placeholders = [...new Set([...skeleton.matchAll(/\{\{([A-Z_]+)\}\}/g)].map((match) => match[1]))];
      for (const key of Object.keys(values)) {
        if (!placeholders.includes(key) || (key === "LEDGER" && renderLedger)) throw new ToolError(`unexpected prompt_values.${key}`);
      }
      prompt = skeleton.replace(/\{\{([A-Z_]+)\}\}/g, (marker, name) => {
        if (name === "LEDGER" && renderLedger) return marker;
        if (name === "LEDGER" && !Object.hasOwn(values, name)) return ledgerText(state);
        return requireString(Object.hasOwn(values, name) ? values[name] : undefined, `prompt_values.${name}`, { max: 100_000 });
      });
    }
    if (state.require_skeleton || generated) {
      prompt ??= fs.readFileSync(promptFile, "utf8");
      if (renderLedger && prompt.split("{{LEDGER}}").length !== 2)
        throw new ToolError("verify prompt must contain one {{LEDGER}} placeholder for the tracker");
      const template = renderLedger ? prompt.replace("{{LEDGER}}", "") : prompt;
      const problems = skeletonProblems(template, lane.role, { planDiffCmd: diff?.cmd });
      if (problems.length) throw new ToolError(`prompt file ${promptFile ?? "from prompt_values"} refused (this run requires skeleton prompts): ${problems.join("; ")}. Use the current lane skeleton or pass prompt_values.`);
    }

    const attempt = attempts + 1;
    const dir = reviewCycleDir(state, lane);
    fs.mkdirSync(dir, { recursive: true });
    if (renderLedger || generated) {
      promptFile = path.join(dir, `review-${laneSlug(params.lane)}-${crypto.randomUUID()}.prompt.md`);
      atomicWrite(promptFile, renderLedger ? prompt.replace("{{LEDGER}}", () => ledgerText(state)) : prompt);
    }
    // per-attempt defaults: a re-run must never overwrite a prior attempt's artifacts
    const outputFile = resolveAgainst(
      state.base_dir,
      params.output_file ?? path.join(dir, `${params.lane}-a${attempt}.md`),
    );
    const errFile = resolveAgainst(state.base_dir, params.err_file ?? path.join(dir, `${params.lane}-a${attempt}.err`));
    if (params.command !== undefined && params.output_file === undefined)
      throw new ToolError("a custom command requires an explicit output_file (record_result parses that file)");

    // reservation map: no path may collide across lanes or this lane's earlier attempts
    const reserved = new Map();
    for (const [other, ol] of Object.entries(state.lanes)) {
      if (other !== params.lane && ol.task) {
        reserved.set(ol.task.prompt_file, `${other} prompt`);
        reserved.set(ol.task.output_file, `${other} output`);
        reserved.set(ol.task.err_file, `${other} err`);
      }
      for (const r of ol.results.filter((x) => x.cycle === state.cycle)) {
        if (r.output_file) reserved.set(r.output_file, `${other} earlier-attempt output`);
      }
    }
    for (const [p, label] of [
      [promptFile, "prompt"],
      [outputFile, "output"],
      [errFile, "err"],
    ]) {
      if (reserved.has(p)) throw new ToolError(`${label} path ${p} is already reserved (${reserved.get(p)}) this cycle`);
    }
    fs.mkdirSync(path.dirname(outputFile), { recursive: true });
    fs.mkdirSync(path.dirname(errFile), { recursive: true });

    // what this review is pointed at, and since when: a fix is confirmed only by a review whose target was declared after it
    const at = G.assignmentTarget(state, { diffScoped: Boolean(cycleDiff(state)), snapshot: gatedSnapshot(state) });
    const attemptId = crypto.randomUUID();
    const submit = writeLaneSubmitConfig(state, params.lane, lane, attempt, attemptId, at.target, Boolean(cycleDiff(state)));
    lane.task_submit_pending = submit;
    // model routing (plan steps 7 and 8, PD-14): one decision per review assignment (a gate run's at point gate); in live the command
    // carries the pair it ran. An operator-supplied command is the operator's own.
    const decision = params.command !== undefined ? null : routeReviewAssignment(state, params.lane, lane, attemptId);
    const ran = decision?.ran && decision.ran.tier != null && decision.mode === "live" ? { model: decision.ran.model, effort: decision.ran.effort } : null;
    let command;
    try {
      command = params.command ?? inDir(params.cwd, companionCommand(state, params.lane, lane, promptFile, outputFile, errFile, "review", ran));
    } finally {
      delete lane.task_submit_pending;
    }
    lane.task = { attempt_id: attemptId, command, prompt_file: promptFile, output_file: outputFile, err_file: errFile, assigned_at: nowIso(), assigned_at_ms: Date.now(), seq: at.assigned_seq, target: at.target, submit, ...(ran ? { ran } : {}) };
    lane.status = "assigned";
    pushEvent(state, `lane ${params.lane} assigned (cycle ${state.cycle}, attempt ${attempt})`);
    saveRun(state);
    return {
      lane: params.lane,
      cycle: state.cycle,
      role: lane.role,
      prompt_guidance: STANCE_GUIDANCE[lane.role],
      ...skeletonEntry(state, params.lane, skeletonFor(state, lane.role, lane.lens, params.lane)),
      ...(diff && lane.role === "discover" ? { plan_diff_cmd: diff.cmd } : {}),
      ...(lane.effort ? { effort: lane.effort } : {}),
      ...(state.current_variant && state.variants[state.current_variant]?.evidence_tier
        ? {
            variant_id: state.current_variant,
            evidence_tier: state.variants[state.current_variant].evidence_tier,
            evidence_guidance: TIER_GUIDANCE[state.variants[state.current_variant].evidence_tier],
          }
        : {}),
      attempt,
      command,
      prompt_file: promptFile,
      output_file: outputFile,
      err_file: errFile,
      lane_config: submit.config,
      note: "launch as a background Bash task; completion notification -> record_result",
    };
  },
};

function latestAttestTask(state, laneName, findingId) {
  const lane = state.lanes[laneName];
  const seq = (t) => Number(/^A-(\d+)$/.exec(t.id ?? "")?.[1] ?? 0);
  return [...lane.aux_results, ...lane.aux_tasks]
    .filter((t) => t.kind === "attest" && t.cycle === state.cycle && t.finding_ids.some((id) => G.liveRoot(state.findings, id)?.id === findingId))
    .sort((x, y) => seq(x) - seq(y))
    .at(-1);
}

function assignedOnLivePin(state, f, task) {
  const ids = task.finding_ids.filter((id) => G.liveRoot(state.findings, id)?.id === f.id);
  return ids.length > 0 && ids.every((id) => task.pinned_finding_ids?.includes(id));
}

function requireReceiptEvidence(state, f, att) {
  const gateCheck = att.stance === "FIXED" ? gateFindingCheck(state, f.id, att.evidence) : {};
  // A FIXED on a gate run citing an id the gate run never recorded can only be meant as a build finding-check
  // receipt: say why it did not qualify instead of the generic "needs contradicted evidence".
  if (gateCheck.reason && !runtimeStore.evidence(state.run_id, Orb.runtimeAssertion(att.evidence)))
    throw new ToolError(`${f.id}: FIXED on a gate run cites either a replay of the baseline assertion command on this gate run or the build's verified finding-check receipt for ${f.id} recorded by a wave merge (record_wave_gate finding_checks); ${gateCheck.reason}`);
  if (gateCheck.receipt) return;
  const outcome = ["FIXED", "REFUTE"].includes(att.stance) ? "contradicted" : "verified";
  const receipt = reviewRunEvidence(state, f.id, att.evidence, outcome);
  if (att.stance !== "FIXED") return;
  const before = runtimeStore.evidence(state.run_id, f.runtime_disposition);
  if (before && JSON.stringify(before.argv) === JSON.stringify(receipt.argv) && before.service === receipt.service && before.expected !== receipt.expected) return;
  // Name the receipt that would qualify. A baseline taken on this same source (a rebaseline on the already-fixed
  // head) can never differ from a replay here, so repeating the replay is pointless (4K F-001, five attempts).
  const usable = mergeRecordedChecks(state, f.id).filter((id) => gateFindingCheck(state, f.id, id).receipt);
  const sameSource = before && JSON.stringify(before.source) === JSON.stringify(receipt.source) && before.expected === receipt.expected;
  throw new ToolError(
    `${f.id}: replay the baseline assertion command${before ? ` (${before.evidence_id})` : ""} and demonstrate a different candidate observation` +
    (sameSource ? `; ${before.evidence_id} was itself taken on this source, so no replay here can differ from it` : "") +
    (state.gate_for ? usable.length ? `, or cite ${usable.join(" or ")}: the build's verified finding-check receipt for ${f.id} that a wave merge recorded on this merged head`
      : `, or cite the build's verified finding-check receipt for ${f.id} on this merged head (record_wave_gate finding_checks; no wave merge has recorded a valid one for ${f.id} on this head yet)` : "") +
    `. If the baseline command prints its line only while the defect exists, re-adjudicate with rebaseline=true and a verified receipt from a command that prints the observed state either way, taken on the defective revision, not on the fixed head`,
  );
}

// Validate and apply one attestation. Guards: a lane cannot CONFIRM/REFUTE its
// own finding (that is what reporting it means); a lane cannot attest a fix it
// authored (self-preference); one attestation per lane per finding per cycle.
// recordedTask: the attest task whose output holds the answer (record_result); none for the attest tool.
function applyAttestation(state, laneName, att, source, force, recordedTask) {
  const f = liveFinding(state, att.finding_id); // an attestation aimed at a merged finding lands on the one that carries it
  const d = G.defectOf(state, f.id);
  if (!ATTEST_STANCES.includes(att.stance)) throw new ToolError(`stance must be one of ${ATTEST_STANCES.join(", ")}`);
  const isFix = FIX_STANCES.has(att.stance);
  const plan = state.runtime && isFix ? gatedPlan(state) : null;
  const pinned = Boolean(plan?.pins.has(f.runtime_obligation));
  const rejectsPinnedFix = pinned && att.stance !== "FIXED";
  const takesPlanLine = Boolean(plan) && !pinned && d.disposition === "ADOPTED" && isDeployedPlanReview(state);
  const task = isFix && isDeployedPlanReview(state) ? recordedTask ?? latestAttestTask(state, laneName, f.id) : undefined;
  const assignedPath = task?.snapshot ? task.plan_path : undefined;
  const planPaths = assignedPath && !pinned ? [state.artifact_path, assignedPath] : [state.artifact_path];
  const lineCount = plan ? planLines(plan.text).length : 0;
  const citesLine = Boolean(plan) && citesPlanLine(att.evidence, planPaths, lineCount);
  const citesAssignedLine = Boolean(assignedPath) && citesPlanLine(att.evidence, [assignedPath], task.plan_line_count);
  const citesReceipt = /\bE-[0-9a-f]{4,32}\b/.test(att.evidence ?? "");
  const planCitation = takesPlanLine && citesLine;
  const restsOnPlan = citesLine || citesAssignedLine;
  const gated = gatedSnapshot(state);
  const keepsLivePin = Boolean(task) && (plan ?? storedGatedPlan(state))?.pins.has(f.runtime_obligation) && assignedOnLivePin(state, f, task);
  const assignedOnOtherRevision = Boolean(task?.snapshot && gated) && task.snapshot !== gated && !keepsLivePin;
  const answersOtherRevision = assignedOnOtherRevision && (pinned || restsOnPlan);
  if (isFix && state.review_contract_version === 1 && !((rejectsPinnedFix || takesPlanLine || answersOtherRevision) && !att.evidence)) requireString(att.evidence, `${f.id}: fix attestation evidence for the original claim`);
  if (!isFix && f.lane === laneName) throw new ToolError(`${f.id}: lane ${laneName} reported this finding — it cannot CONFIRM/REFUTE its own report`);
  if (isFix && d.authors.includes(laneName))
    throw new ToolError(`${f.id}: lane ${laneName} authored the proposed fix — a different lane must attest it (self-preference guard)`);
  if (isFix && d.disposition !== "ADOPTED") throw new ToolError(`${f.id}: fix attestation on a ${d.disposition ?? "unadjudicated"} finding — only ADOPTED fixes are attested`);
  if (att.stance === "REFUTE" && !att.evidence) throw new ToolError(`${f.id}: REFUTE requires evidence (a refutation without evidence is an opinion)`);
  // 1.20.0: on a pr-stage runtime run, a CONFIRM/REFUTE that cites no receipt is a "read" attestation (the lane read the
  // code and says so). It is stored, but it never counts as evidenced corroboration and cannot adopt or reject. A cited
  // receipt id must still validate: a wrong or stale E- id is an error, not a downgrade.
  const readGrade = Boolean(state.runtime) && state.skeleton_stage === "pr" && !isFix && (att.stance === "CONFIRM" || att.stance === "REFUTE") &&
    Orb.runtimeAssertion(att.evidence) === undefined;
  if (state.runtime && att.stance !== "CANNOT-VERIFY") {
    if (takesPlanLine && !restsOnPlan && !citesReceipt)
      throw new ToolError(`${f.id}: ${att.stance} needs a citation of the plan as it stands now: write plan:<line> (1 to ${lineCount}) in the evidence. No receipt is needed.`);
    if (takesPlanLine && !recordedTask && restsOnPlan && att.snapshot === undefined)
      throw new ToolError(`${f.id}: say which plan this verdict is about: pass snapshot = the sha256 of the plan file the lane read`);
    if (answersOtherRevision)
      throw new ToolError(`${f.id}: this answer was written about plan revision ${task.snapshot.slice(0, 12)}, and the gated revision is now ${gated.slice(0, 12)}: assign a new attest task`);
    if (att.snapshot !== undefined && att.snapshot !== gated) throw new ToolError("attestation snapshot is stale");
    if (rejectsPinnedFix && !citesLine)
      throw new ToolError(`${f.id}: ${att.stance} on a finding bound to plan pin ${f.runtime_obligation} needs a citation of the plan as it stands now: write plan:<line> (1 to ${lineCount}) in the evidence. No receipt is needed.`);
    if (!pinned && !planCitation && !readGrade) {
      try { requireReceiptEvidence(state, f, att); }
      catch (err) {
        if (!takesPlanLine || !(err instanceof ToolError)) throw err;
        throw new ToolError(`${err.message} Or cite the plan as it stands now: write plan:<line> (1 to ${lineCount}) in the evidence.`, err.nextAction);
      }
    }
  }
  const dup = f.attestations.findLast((a) => a.lane === laneName && a.cycle === state.cycle);
  if (dup && !force) throw new ToolError(`${f.id}: lane ${laneName} already attested ${dup.stance} this cycle; pass force=true to replace (history kept)`);
  if (dup) {
    dup.superseded = true;
  }
  G.recordAttestation(state, f, {
    lane: laneName,
    claim_sha256: f.claim_sha256 ?? null,
    stance: att.stance,
    evidence: att.evidence ?? null,
    ...(readGrade ? { grade: "read" } : {}),
    ...(planCitation ? { plan_citation: true } : {}),
    ...(planCitation && att.stance === "FIXED" ? { plan_lines: citedLineCounts(att.evidence, planPaths, plan.text) } : {}),
    snapshot: att.snapshot ?? gatedSnapshot(state),
    cycle: state.cycle,
    ts: nowIso(),
    source,
  });
  return f;
}

// The attest tool records attestations the operator read from a lane's attest
// output (spec-ralph's gate step records them this way, with the merged head as
// snapshot). An attest task whose every finding now carries an attestation by
// that lane this cycle is done: close it, as record_result would.
function closeCoveredAttestTask(state, laneName) {
  const lane = state.lanes[laneName];
  const open = (lane?.aux_tasks ?? []).filter((t) => t.kind === "attest");
  if (!open.length) return {};
  const stanceOf = (id) => {
    const f = G.liveRoot(state.findings, id);
    const a = f?.attestations.filter((x) => x.lane === laneName && x.cycle === state.cycle && !x.superseded).at(-1);
    if (!a || a.plan_lines_gone) return null;
    return a.seq <= G.defectOf(state, f.id).lost_verdict?.seq ? null : a.stance;
  };
  const closed = [];
  const stillOpen = [];
  for (const t of open) {
    const remaining = t.finding_ids.filter((id) => stanceOf(id) === null);
    if (remaining.length) {
      stillOpen.push({ task_id: t.id, finding_ids: t.finding_ids, remaining });
      continue;
    }
    const applied = t.finding_ids.map((id) => `${id}:${stanceOf(id)}`);
    lane.aux_results.push({
      ...launchSettings(lane, t), ...t, ...REX.rexField(t.output_file), exit_code: null, applied, rejected: [], closed_by: "attest", returned_at: nowIso() });
    lane.aux_tasks = lane.aux_tasks.filter((x) => x !== t);
    pushEvent(state, `lane ${laneName} attest task ${t.id} closed: every finding attested via the attest tool (${applied.join(", ")})`);
    closed.push({ task_id: t.id, applied });
  }
  return {
    ...(closed.length ? { attest_task_closed: closed.length === 1 ? closed[0].applied : closed.flatMap((c) => c.applied), attest_tasks_closed: closed } : {}),
    ...(stillOpen.length ? { attest_task_open: stillOpen.length === 1 ? stillOpen[0] : stillOpen } : {}),
  };
}

// The lane's open aux task of this kind that record_result means: by task_id, or the only one.
function pickAuxTask(state, laneName, lane, params, kind) {
  const open = lane.aux_tasks.filter((t) => t.kind === kind);
  if (params.task_id !== undefined) {
    const t = open.find((x) => x.id === params.task_id);
    if (t) return t;
    const done = lane.aux_results.find((r) => r.id === params.task_id);
    if (done?.closed_by === "attest") throw new ToolError(`attest task ${done.id} on lane ${laneName} was already closed by the attest tool: every finding is attested, nothing to record`);
    if (done) throw new ToolError(`${kind} task ${done.id} on lane ${laneName} is already recorded`);
    throw new ToolError(`lane ${laneName} has no open ${kind} task ${params.task_id}${open.length ? ` (open: ${open.map((x) => x.id).join(", ")})` : ""}`);
  }
  if (open.length === 1) return open[0];
  if (open.length > 1) throw new ToolError(`lane ${laneName} has ${open.length} open ${kind} tasks (${open.map((x) => x.id).join(", ")}) — pass task_id`);
  const last = lane.aux_results.filter((r) => r.kind === kind).at(-1);
  if (kind === "attest" && last?.closed_by === "attest" && last.cycle === state.cycle)
    throw new ToolError(`lane ${laneName}'s attest task ${last.id ?? ""} (${last.finding_ids.join(", ")}) was already closed by the attest tool: every finding is attested, nothing to record`);
  throw new ToolError(`lane ${laneName} has no ${kind} task in flight`);
}

function recordAuxResult(state, laneName, lane, params, kind) {
  if (params.task_id !== undefined) requireString(params.task_id, "task_id", { max: 20 });
  const task = pickAuxTask(state, laneName, lane, params, kind);
  const exitCode = params.exit_code === undefined ? 0 : requireInt(params.exit_code, "exit_code");
  const force = params.force === true;
  const outputFile = resolveAgainst(state.base_dir, params.output_file ?? task.output_file);
  if (params.output_file !== undefined && !force && outputFile !== task.output_file)
    throw new ToolError(`output_file override requires force=true (assigned artifact is ${task.output_file})`);
  const notes = [];
  let applied = [];
  let rejected = [];
  if (kind === "attest") {
    const parsed = parseAttestLines(outputFile);
    if (parsed === null || parsed.empty) notes.push("attest output missing/empty — nothing recorded; re-assign once or attest manually via the attest tool");
    else {
      rejected = [...parsed.rejects];
      const rootId = (id) => G.liveRoot(state.findings, id)?.id ?? id;
      const expected = new Set(task.finding_ids.map(rootId));
      for (const att of parsed.found) {
        if (!expected.has(rootId(att.finding_id))) {
          rejected.push(`${att.finding_id}: not in this task's finding_ids`);
          continue;
        }
        try {
          applyAttestation(state, laneName, att, "parsed", force, task);
          applied.push(`${att.finding_id}:${att.stance}`);
        } catch (err) {
          if (!(err instanceof ToolError)) throw err;
          rejected.push(err.message.startsWith(`${att.finding_id}:`) ? err.message : `${att.finding_id}: ${err.message}`);
        }
      }
      const missing = task.finding_ids.filter((id) => !applied.some((a) => a.startsWith(`${id}:`)) && !rejected.some((r) => r.startsWith(`${id}:`)));
      if (missing.length) notes.push(`no ATTEST line for ${missing.join(", ")} — attest manually or re-assign`);
    }
  } else {
    let exists = false;
    try {
      exists = fs.statSync(outputFile).size > 0;
    } catch {}
    if (!exists) notes.push("proposal output missing/empty — the finding keeps proposed_by (budget), re-assign once or author the fix in-session");
    for (const id of task.finding_ids) {
      const f = G.liveRoot(state.findings, id);
      if (f && exists) f.proposal = { lane: laneName, cycle: state.cycle, output_file: outputFile, ts: nowIso(), seq: G.nextSeq(state) };
      if (f && exists) applied.push(id);
    }
  }
  lane.aux_results.push({ ...task, ...launchSettings(lane, task), ...REX.rexField(task.output_file), exit_code: exitCode, applied, rejected, returned_at: nowIso() });
  lane.aux_tasks = lane.aux_tasks.filter((x) => x !== task);
  // attestations parsed here may finish covering another of the lane's open attest tasks
  const alsoClosed = kind === "attest" ? (closeCoveredAttestTask(state, laneName).attest_tasks_closed ?? []).map((c) => c.task_id) : [];
  pushEvent(state, `lane ${laneName} ${kind} returned: exit=${exitCode} applied=${applied.length} rejected=${rejected.length}`);
  saveRun(state);
  if (kind === "propose" && applied.length) notes.push("apply the proposal, set cycle_fixed via adjudicate, then have a DIFFERENT lane attest FIXED");
  return {
    lane: laneName,
    cycle: state.cycle,
    kind,
    task_id: task.id,
    exit_code: exitCode,
    output_file: outputFile,
    applied,
    rejected,
    ...(alsoClosed.length ? { also_closed: alsoClosed } : {}),
    notes,
  };
}

function canonicalReview(value) {
  if (Array.isArray(value)) return value.map(canonicalReview);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalReview(value[key])]));
  return value;
}
// Models wrap the SPEC_FLOW_REVIEW line in backticks, bold or a bullet, pretty-print it, or fence it. A marker counts
// only at the start of a line (markup aside), never mentioned mid-sentence; the first balanced JSON object after it
// (only markup in between) is parsed. An echoed prompt example ("findings":[...]) does not parse; two parsed objects
// that differ are ambiguous and need review_result, so a later example can never replace the real review.
export function extractStructuredReview(raw) {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  const MARK = "SPEC_FLOW_REVIEW";
  const found = new Map();
  for (let at = text.indexOf(MARK); at !== -1; at = text.indexOf(MARK, at + MARK.length)) {
    if (!/^[\s*`>_~-]*$/.test(text.slice(text.lastIndexOf("\n", at - 1) + 1, at))) continue;
    const open = text.indexOf("{", at);
    if (open === -1) break;
    if (!/^[\s*`:_~>-]*(?:json)?[\s`]*$/i.test(text.slice(at + MARK.length, open))) continue;
    let depth = 0, inString = false, escaped = false, end = -1;
    for (let i = open; i < text.length && end === -1; i++) {
      const ch = text[i];
      if (inString) { if (escaped) escaped = false; else if (ch === "\\") escaped = true; else if (ch === '"') inString = false; }
      else if (ch === '"') inString = true;
      else if (ch === "{") depth++;
      else if (ch === "}" && --depth === 0) end = i;
    }
    if (end === -1) continue;
    try { const v = JSON.parse(text.slice(open, end + 1)); if (v && typeof v === "object" && !Array.isArray(v)) found.set(JSON.stringify(canonicalReview(v)), v); } catch {}
  }
  if (found.size > 1) throw Object.assign(new Error("several different SPEC_FLOW_REVIEW objects in the output: supply review_result"), { candidates: [...found.values()] });
  return found.size ? [...found.values()][0] : null;
}
function outputHasStructuredReview(raw) {
  try { return extractStructuredReview(raw) !== null; } catch { return true; }
}
const validLocalId = (id) => typeof id === "string" && /^[A-Za-z0-9._-]{1,100}$/.test(id) && id !== "__proto__";
// The gate defects a review flags, at a MAJOR floor (CRITICAL kept), from every candidate object; only IDs a valid
// replacement could repeat count, so a flag can always be carried into the repair.
function flaggedGateDefects(reviews) {
  const out = new Map();
  for (const r of reviews) for (const f of Array.isArray(r?.findings) ? r.findings : []) {
    if (f?.gate_defect !== true || !validLocalId(f.local_id)) continue;
    const severity = f.severity === "CRITICAL" || out.get(f.local_id)?.severity === "CRITICAL" ? "CRITICAL" : "MAJOR";
    out.set(f.local_id, { local_id: f.local_id, severity });
  }
  return [...out.values()];
}
function flaggedStakes(reviews, { withRealism = false } = {}) {
  const out = new Map();
  for (const r of reviews) for (const f of Array.isArray(r?.findings) ? r.findings : []) {
    if (f?.scope_kind !== "stakes" || !validLocalId(f.local_id) || !SEVERITIES.includes(f.severity)) continue;
    const prev = out.get(f.local_id);
    const severity = !prev || SEVERITIES.indexOf(f.severity) < SEVERITIES.indexOf(prev.severity) ? f.severity : prev.severity;
    const edge = f.realism === "EDGE" && (!prev || prev.edge === true);
    out.set(f.local_id, { local_id: f.local_id, severity, ...(withRealism ? { edge } : {}) });
  }
  return [...out.values()];
}
const unmarkedFindings = (reviews) => reviews
  .flatMap((r) => (Array.isArray(r?.findings) ? r.findings : []))
  .filter((f) => validLocalId(f?.local_id) && f.coverage !== true)
  .map(({ local_id }) => ({ local_id }));
const REACHABILITY_REF = /^\S+:\d+(-\d+)?$/;
const filled = (v) => typeof v === "string" && v.trim() !== "";
function reachabilityProblem(f, { monotonicGate = false } = {}) {
  if (f?.realism !== "EXPECTED" || f.gate_defect === true || f.coverage === true) return null;
  if (monotonicGate === true && f.test_hardening === true) return null;
  const id = f.local_id ?? "?";
  const rule = "(entry_point, callers, preconditions with path:line refs); a precondition you cannot show makes it EDGE";
  const r = f.reachability;
  if (!r || typeof r !== "object" || Array.isArray(r)) return `${id}: reachability required on an EXPECTED finding ${rule}`;
  const missing = [];
  if (!filled(r.entry_point)) missing.push("entry_point is empty");
  if (!filled(r.callers)) missing.push("callers is empty");
  if (!Array.isArray(r.preconditions) || !r.preconditions.length) missing.push("preconditions is empty");
  else r.preconditions.forEach((p, i) => {
    if (!filled(p?.state)) missing.push(`preconditions[${i}].state is empty`);
    if (typeof p?.ref !== "string" || !REACHABILITY_REF.test(p.ref)) missing.push(`preconditions[${i}].ref ${JSON.stringify(p?.ref ?? null)} is not path:line or plan:line`);
  });
  return missing.length ? `${id}: reachability required on an EXPECTED finding, ${missing.join(", ")} ${rule}` : null;
}
function reviewReceipt(raw, structured, target, mustFix, countMismatchEvidence = null, { reachability = false, monotonicGate = false, planAdherence = false } = {}) {
  const keepsStakes = monotonicGate === true || planAdherence === true;
  const stakesOf = (reviews) => flaggedStakes(reviews, { withRealism: planAdherence === true });
  // flagged gate defects survive a receipt error (a count mismatch), so a later repair cannot strip them
  let gateDefects = [];
  let stakes = [];
  let unmarked = [];
  try {
    let value;
    try { value = structured ?? extractStructuredReview(raw); } catch (e) {
      gateDefects = flaggedGateDefects(e.candidates ?? []);
      if (keepsStakes) stakes = stakesOf(e.candidates ?? []);
      unmarked = unmarkedFindings(e.candidates ?? []);
      throw e;
    }
    // before any other check: a malformed sibling or version must not drop the flag from the errored receipt. The floor
    // is the flagged severity when it is CRITICAL, else MAJOR; an ID the receipt rules would refuse cannot be matched.
    gateDefects = flaggedGateDefects([value]);
    if (keepsStakes) stakes = stakesOf([value]);
    unmarked = unmarkedFindings([value]);
    if (!value || value.schema_version !== 1 || !Array.isArray(value.findings)) throw new Error("version 1 structured review result required");
    if (typeof value.reviewed_revision !== "string" || !value.reviewed_revision.trim()) throw new Error("reviewed_revision required");
    if (target?.snapshot && value.reviewed_revision.trim() !== target.snapshot) {
      // an abbreviated commit/sha256 (7+ hex chars) of the assigned revision names it unambiguously
      const rev = value.reviewed_revision.trim().toLowerCase();
      if (/^[0-9a-f]{7,}$/.test(rev) && /^[0-9a-f]{40,64}$/i.test(String(target.snapshot)) && String(target.snapshot).toLowerCase().startsWith(rev)) value = { ...value, reviewed_revision: target.snapshot };
      else throw new Error("reviewed_revision differs from assigned revision");
    }
    const ids = new Set();
    for (const f of value.findings) {
      if (!f || !validLocalId(f.local_id) || ids.has(f.local_id)) throw new Error("unique local finding IDs required");
      ids.add(f.local_id);
      if (!SEVERITIES.includes(f.severity)) throw new Error("invalid finding severity");
      for (const field of ["description", "evidence"]) if (typeof f[field] !== "string" || !f[field].trim()) throw new Error(`${f.local_id}: ${field} required`);
      if (["MAJOR", "CRITICAL"].includes(f.severity)) {
        const missing = ["scope_kind", "scope_ref", "trigger", "consequence"].filter((field) => typeof f[field] !== "string" || !f[field].trim());
        if (missing.length) throw new Error(`${f.local_id}: ${missing.join(", ")} required (a ${f.severity} finding needs scope_kind, scope_ref, trigger and consequence; use MINOR or NOTE when they cannot be stated)`);
      }
      if (f.scope_kind && !["requirement", "stakes", "new_scope"].includes(f.scope_kind)) throw new Error("invalid scope_kind");
      if (f.gate_defect !== undefined && typeof f.gate_defect !== "boolean") throw new Error(`${f.local_id}: gate_defect must be true or false`);
      if (f.coverage !== undefined && typeof f.coverage !== "boolean") throw new Error(`${f.local_id}: coverage must be true or false`);
      if (f.gate_defect === true) {
        // a check that ran no test, or a result credited to another revision: every PASS it records proves nothing
        if (!["CRITICAL", "MAJOR"].includes(f.severity)) throw new Error(`${f.local_id}: a gate defect is MAJOR or CRITICAL`);
        if (f.realism !== undefined && f.realism !== "EXPECTED") throw new Error(`${f.local_id}: a gate defect is EXPECTED, never EDGE`);
        if (!["requirement", "stakes"].includes(f.scope_kind)) throw new Error(`${f.local_id}: a gate defect has scope_kind requirement (or stakes)`);
      }
      if (monotonicGate === true) {
        if (f.test_hardening !== undefined && typeof f.test_hardening !== "boolean") throw new Error(`${f.local_id}: test_hardening must be true or false`);
        if (f.test_hardening === true && f.gate_defect === true) throw new Error(`${f.local_id}: a test_hardening finding is never a gate defect (a check that runs no test is gate_defect alone)`);
        if (f.test_hardening === true && ["CRITICAL", "MAJOR"].includes(f.severity)) throw new Error(`${f.local_id}: a test_hardening finding is MINOR or NOTE (a defect in shipped behaviour is not test_hardening)`);
      }
      const unreached = reachability ? reachabilityProblem(f, { monotonicGate }) : null;
      if (unreached) throw new Error(unreached);
    }
    const count = value.findings.filter((f) => ["CRITICAL", "MAJOR"].includes(f.severity)).length;
    let countMismatch = null;
    if (Number.isInteger(mustFix) && count !== mustFix) {
      if (typeof countMismatchEvidence !== "string" || !countMismatchEvidence.trim())
        throw new Error(`FIX-FIRST/SHIP count ${mustFix} differs from structured finding count ${count} (reconcile_review with count_mismatch_evidence accepts the structured list)`);
      countMismatch = { declared: mustFix, structured: count, evidence: countMismatchEvidence };
    }
    return { ...value, ...(countMismatch ? { count_mismatch: countMismatch } : {}), review_hash: crypto.createHash("sha256").update(JSON.stringify(canonicalReview(value))).digest("hex"), resolutions: {}, raw_sha256: crypto.createHash("sha256").update(raw).digest("hex") };
  } catch (e) { return { error: e.message, findings: [], resolutions: {}, ...(gateDefects.length ? { gate_defects: gateDefects } : {}), ...(stakes.length ? { stakes_findings: stakes } : {}), ...(unmarked.length ? { unmarked_findings: unmarked } : {}) }; }
}

// A mapping refusal whose remedy is an entry of its own: reconcile_review's fix then gives the ledger_add call for it.
const ownEntryRefusal = (message) => Object.assign(new ToolError(message), { ownEntry: true });
const isStakesEntry = (x) => (x?.claim?.scope_kind ?? x?.scope_kind) === "stakes";
const isProtected = (x) => x?.gate_defect === true || isStakesEntry(x);
const isBlockingSeverity = (s) => s === "CRITICAL" || s === "MAJOR";
const edgeStakesDowngradable = (state, f) => state.plan_adherence === true && f.scope_kind === "stakes" && f.realism === "EDGE" && f.gate_defect !== true;

function fixLockDeferrable(state, f) {
  return fixLocked(state) && f.severity === "MAJOR" && f.scope_kind !== "stakes" && f.gate_defect !== true &&
    (f.coverage === true || f.test_hardening === true || f.diff_scope === "OUTSIDE-DIFF");
}

function newTargetsOf(state, findingId) {
  return Object.entries(state.lanes ?? {}).flatMap(([lane, l]) => (l.results ?? [])
    .filter((r) => r.cycle === state.cycle && !r.abandoned && !r.dead && r.review_reconciliation && !r.review_reconciliation.error)
    .flatMap((r) => Object.values(r.review_reconciliation.resolutions ?? {})
      .filter((res) => res.disposition === "new" && res.finding_id === findingId)
      .map((res) => ({ lane, local_id: res.local_id }))));
}

function holdsAlone(state, f) {
  return isProtected(f) || f.severity === "CRITICAL" ||
    (f.severity === "MAJOR" && f.test_hardening !== true && !(fixLocked(state) && (f.coverage === true || f.diff_scope === "OUTSIDE-DIFF")));
}

const reportsOfView = (view) => view?.reports ?? [];
const viewIsStakes = (view) => reportsOfView(view).some((r) => r.scope_kind === "stakes");
const viewIsGateDefect = (view) => reportsOfView(view).some((r) => r.gate_defect === true);
const freshEntry = (state, reported) => reported.cycle_added === state.cycle && !reported.merged_into && !reported.carried_from &&
  !(reported.independent_reports ?? []).length && !state.findings.some((m) => m.merged_into === reported.id);

function monotonicProtectionKept(f, ledger, view, disposition) {
  if (f.scope_kind === "stakes" && !viewIsStakes(view))
    throw ownEntryRefusal(`${f.local_id} is a stakes finding: ${ledger.id} carries no stakes report, so the mapping would drop its protection (ledger_add it with scope_kind stakes, as its own entry or with duplicate_of)`);
  if (disposition === "duplicate" && f.gate_defect === true && !viewIsGateDefect(view))
    throw ownEntryRefusal(`${f.local_id} is a gate defect: ${ledger.id} carries no gate_defect report, so the mapping would drop its protection (ledger_add it with gate_defect)`);
}

function monotonicNewMapping(state, lane, f, reported, effective, view) {
  const id = f.local_id;
  const other = newTargetsOf(state, reported.id).find((t) => !(t.lane === lane && t.local_id === id));
  if (other) throw ownEntryRefusal(`${reported.id} is already the new ledger entry of ${other.lane}/${other.local_id}: map ${id} to its own entry, or as a duplicate`);
  const blockingEntry = isBlockingSeverity(reported.severity) || isBlockingSeverity(effective);
  const blockingFinding = isBlockingSeverity(f.severity) || isProtected(f);
  const protectedDefect = isProtected(reported) || viewIsStakes(view) || viewIsGateDefect(view);
  if (f.test_hardening === true && (blockingEntry || protectedDefect))
    throw ownEntryRefusal(`${id} is test_hardening: it cannot become ${reported.id}, a ${protectedDefect ? (reported.gate_defect === true || viewIsGateDefect(view) ? "gate defect" : "stakes finding") : `${effective} finding`} (map it to its own MINOR/NOTE entry)`);
  if (f.test_hardening !== true && blockingFinding && reported.test_hardening === true)
    throw ownEntryRefusal(`${reported.id} is a test_hardening entry: ${id} is a blocking finding and needs its own entry`);
  if (f.coverage === true) {
    const sameProtection = (f.gate_defect === true && reported.gate_defect === true) || (f.scope_kind === "stakes" && isStakesEntry(reported));
    if (!sameProtection) {
      if (isProtected(reported)) throw ownEntryRefusal(`${id} is a coverage finding: it cannot become ${reported.id}, a ${reported.gate_defect === true ? "gate defect" : "stakes finding"} it does not share`);
      if ((G.SEV_RANK[effective] ?? -1) > (G.SEV_RANK[f.severity] ?? -1)) throw ownEntryRefusal(`${id} is a ${f.severity} coverage finding: it cannot become ${reported.id}, a ${effective} finding (map it to its own entry)`);
      if (!freshEntry(state, reported)) throw ownEntryRefusal(`${id} is a coverage finding: ${reported.id} already carries other reports; map it to a fresh entry of its own`);
    }
  } else if (blockingFinding && !isProtected(f) && reported.coverage === true && !isProtected(reported)) {
    throw ownEntryRefusal(`${reported.id} is a coverage entry: ${id} is a blocking production finding and needs its own entry`);
  }
  if (f.test_hardening === true && reported.test_hardening !== true && freshEntry(state, reported)) reported.test_hardening = true;
}

// The fix for a refused new/duplicate mapping, checked by the same code: the live entries the mapping would be accepted
// onto (tried on a copy of the run), and the ledger_add call that gives the finding an entry of its own.
const MAPPING_FIT_TRIES = 40;
function mappingFix(state, params, result, resolution, err) {
  const ownEntry = err.ownEntry === true;
  const receipt = result.review_reconciliation;
  const f = receipt.findings.find((x) => x.local_id === resolution.local_id);
  const refusedId = G.liveRoot(state.findings, resolution.finding_id)?.id;
  const laneResults = state.lanes[params.lane].results;
  const at = laneResults.indexOf(result);
  // only a new mapping has candidates worth naming: this lane's own entries of the cycle (a duplicate's target is the
  // defect itself, so its other way out is an entry of its own)
  const candidates = resolution.disposition !== "new" ? [] : state.findings
    .filter((x) => !x.merged_into && x.id !== refusedId && x.lane === params.lane && x.cycle_added === state.cycle)
    .reverse().slice(0, MAPPING_FIT_TRIES);
  const fits = [];
  for (const x of candidates) {
    const trial = structuredClone(state);
    try {
      reconcileOne(trial, params, trial.lanes[params.lane].results[at].review_reconciliation, { ...resolution, finding_id: x.id });
      fits.push(x.id);
    } catch (err) { if (!(err instanceof ToolError)) throw err; }
  }
  // scope as ledger_add takes it: the lane's tag when it gave one (a diff cycle or a fix-locked one); untagged in a diff
  // cycle, where it is required, a placeholder to decide from the diff (never a guess)
  const tagged = { "IN-DIFF": "in_diff", "OUTSIDE-DIFF": "outside_diff" }[f.diff_scope];
  const scopeTakes = Boolean(cycleDiff(state, state.cycle)) || fixLocked(state);
  const scope = !scopeTakes ? {} : tagged ? { scope: tagged } : cycleDiff(state, state.cycle) ? { scope: "<in_diff or outside_diff: decide from the plan diff>" } : {};
  const ledgerAdd = {
    run_id: state.run_id, lane: params.lane, severity: f.severity, description: f.description,
    ...Object.fromEntries(["scope_kind", "scope_ref", "trigger", "consequence", "evidence", "ref"].filter((k) => typeof f[k] === "string" && f[k].trim()).map((k) => [k, f[k]])),
    ...Object.fromEntries(["gate_defect", "coverage", "test_hardening"].filter((k) => f[k] === true).map((k) => [k, true])),
    ...scope,
  };
  const remap = { local_id: f.local_id, disposition: "new", finding_id: "<the id ledger_add returns>", evidence: resolution.evidence };
  // an entry of its own only where the refusal prescribes one; a severity or lane refusal names its own remedy, so it
  // gets the accepted entries alone (or nothing extra)
  if (!ownEntry) {
    if (!fits.length) return null;
    return { local_id: f.local_id, refused_target: resolution.finding_id, fits, text: `if ${fits.join(" or ")} records this same defect, map it new there (the rule accepts it as it stands)` };
  }
  const text = `${fits.length ? `if ${fits.join(" or ")} records this same defect, map it new there (the rule accepts it as it stands); otherwise ` : ""}give it its own entry: ledger_add ${JSON.stringify(ledgerAdd)}, then resolve it ${JSON.stringify(remap)}`;
  return { local_id: f.local_id, refused_target: resolution.finding_id, fits, ledger_add: ledgerAdd, then_resolution: remap, text };
}

// One refusal without a fix is passed on as it was thrown (its own next_action, e.g. the run_claim_check a rejected
// resolution needs, included). Otherwise one refusal lists them all; each one's own next_action is kept under its local_id.
function reconcileRefusal(refusals) {
  if (refusals.length === 1 && !refusals[0].fix) return refusals[0].err;
  const line = (r) => `${r.err.message}${r.fix ? `. Fix: ${r.fix.text}` : ""}`;
  const shared = new Set(refusals.flatMap((r) => r.fix?.fits ?? []).filter((id, i, all) => all.indexOf(id) !== i));
  const message = refusals.length === 1 ? line(refusals[0])
    : `${refusals.length} resolutions refused; nothing from this call was recorded. Fix each one and send the whole call again:\n${refusals.map((r) => `- ${line(r)}`).join("\n")}` +
      (shared.size ? `\n(${[...shared].join(", ")} ${shared.size === 1 ? "is" : "are"} named for more than one finding: an entry is the new entry of one finding only)` : "");
  const fixes = refusals.filter((r) => r.fix).map(({ fix: { text, ...rest } }) => rest);
  const actions = refusals.filter((r) => r.err.nextAction).map((r) => ({ local_id: r.resolution.local_id, next_action: r.err.nextAction }));
  return new ToolError(message, {
    tool: "reconcile_review", refused: refusals.map((r) => r.resolution.local_id),
    ...(fixes.length ? { mapping_fixes: fixes } : {}), ...(actions.length ? { evidence_actions: actions } : {}),
  });
}

// The new/duplicate checks of one resolution (refusals here are mapping refusals).
function mapResolution(state, params, receipt, resolution, f, ledger, downgraded) {
  const reported = state.findings.find((x) => x.id === resolution.finding_id) ?? ledger;
  // the defect's severity is the highest any report of it gave (a duplicate_of re-report can raise it)
  const view = G.defectOf(state, ledger.id);
  const retry = Object.hasOwn(receipt.resolutions, resolution.local_id) && JSON.stringify(receipt.resolutions[resolution.local_id]) === JSON.stringify(resolution);
  if (state.monotonic_gate === true && !retry && holdsAlone(state, f) && view?.capped_reason)
    throw ownEntryRefusal(`${f.local_id} holds the gate on its own: it cannot be folded into ${ledger.id}, capped non-blocking (${view.capped_reason}); map it new to its own entry`);
  const effective = view?.severity_uncapped ?? view?.severity ?? ledger.severity;
  if (SEVERITIES.indexOf(effective) > SEVERITIES.indexOf(f.severity)) {
    if (f.scope_kind === "stakes" && !edgeStakesDowngradable(state, f)) throw new ToolError(`${f.local_id} is a stakes finding: it keeps its ${f.severity} severity at any realism`);
    if (f.scope_kind === "stakes" && !isStakesEntry(reported) && !isStakesEntry(ledger) && !viewIsStakes(view))
      throw ownEntryRefusal(`${f.local_id} is a stakes finding: ${ledger.id} is not a stakes entry, so the downgrade would drop its protection (ledger_add it with scope_kind stakes)`);
    if (f.gate_defect === true) throw new ToolError(`${f.local_id} is a gate defect: it keeps its ${f.severity} severity (a check that ran no test, or whose result is credited to another revision, is never EDGE)`);
    if (!downgraded) throw new ToolError(`ledger severity ${effective} is below the review's ${f.severity}: pass downgrade_evidence (realism: why it is EDGE) or map it to a ledger finding of at least that severity`);
  }
  if (resolution.disposition === "new" && reported.lane !== params.lane) throw new ToolError("new finding must retain reporting lane");
  if (state.monotonic_gate === true && !retry) monotonicProtectionKept(f, ledger, view, resolution.disposition);
  const kindsBefore = { gate_defect: reported.gate_defect, coverage: reported.coverage, test_hardening: reported.test_hardening };
  if (resolution.disposition === "new" && state.monotonic_gate === true && !retry) monotonicNewMapping(state, params.lane, f, reported, effective, view);
  if (resolution.disposition === "new" && f.gate_defect === true) reported.gate_defect = true;
  if (resolution.disposition === "new" && f.coverage === true) {
    if (reported.coverage !== true) reported.every_report_marked = false;
    reported.coverage = true;
  }
  if (state.monotonic_gate === true && !retry && view?.must_fix && !view.capped_reason && G.defectOf(state, ledger.id)?.capped_reason) {
    for (const [key, value] of Object.entries(kindsBefore)) if (value === undefined) delete reported[key]; else reported[key] = value;
    throw ownEntryRefusal(`${f.local_id} would cap ${ledger.id}, which holds the gate now: map it to an entry of its own (ledger_add it with the same coverage/test_hardening classification)`);
  }
}

// One resolution of a reconcile_review call: checks it and, when accepted, records it on the receipt (in memory).
// A refusal from the new/duplicate mapping checks is tagged `mapping` so the call can name the target that fits.
function reconcileOne(state, params, receipt, resolution) {
  const f = receipt.findings.find((f) => f.local_id === resolution.local_id);
  if (!f) throw new ToolError("unknown local_id");
  requireString(resolution.evidence, "resolution evidence");
  if (!["new", "duplicate", "rejected", "deferred"].includes(resolution.disposition)) throw new ToolError("invalid resolution disposition");
  if (resolution.downgrade_evidence !== undefined) requireString(resolution.downgrade_evidence, "downgrade_evidence");
  const downgraded = typeof resolution.downgrade_evidence === "string" && resolution.downgrade_evidence.trim() !== "";
  if (["new", "duplicate"].includes(resolution.disposition)) {
    const ledger = liveFinding(state, resolution.finding_id);
    try { mapResolution(state, params, receipt, resolution, f, ledger, downgraded); }
    catch (err) { if (err instanceof ToolError) err.mapping = true; throw err; }
  }
  if (resolution.disposition === "deferred" && state.monotonic_gate === true) {
    if (f.scope_kind === "stakes" && !(edgeStakesDowngradable(state, f) && downgraded)) throw new ToolError(`${f.local_id} is a stakes finding: it cannot be deferred at any severity`);
    if (f.gate_defect === true) throw new ToolError(`${f.local_id} is a gate defect: it cannot be deferred as a known issue`);
  }
  if (resolution.disposition === "deferred" && ["CRITICAL", "MAJOR"].includes(f.severity) && !(f.scope_kind === "new_scope" && resolution.override === true) && !fixLockDeferrable(state, f)) {
    if (f.scope_kind === "stakes" && !edgeStakesDowngradable(state, f)) throw new ToolError(`${f.local_id} is a stakes finding: it cannot be deferred`);
    if (f.gate_defect === true) throw new ToolError(`${f.local_id} is a gate defect: it cannot be deferred as a known issue`);
    if (!downgraded) throw new ToolError("a blocking finding can be deferred only as a known issue with downgrade_evidence (realism: why it is EDGE), or as explicit new scope with override");
  }
  if (resolution.user_decision !== undefined) {
    requireString(resolution.user_decision, "user_decision");
    if (resolution.disposition !== "rejected") throw new ToolError("user_decision applies only to a rejected finding");
  }
  if (state.runtime && ["rejected", "deferred"].includes(resolution.disposition) && resolution.user_decision === undefined) {
    reviewRunEvidence(state, `${params.lane}/${f.local_id}`, resolution.evidence, resolution.disposition === "rejected" ? "contradicted" : "verified");
  }
  const old = Object.hasOwn(receipt.resolutions, resolution.local_id) ? receipt.resolutions[resolution.local_id] : undefined;
  if (old && JSON.stringify(old) !== JSON.stringify(resolution)) throw new ToolError("resolution immutable; replace the review result to revise it");
  receipt.resolutions[resolution.local_id] = resolution;
}

tools.reconcile_review = {
  description: "Account for every returned review finding. Map to a ledger finding (new or duplicate), reject with evidence (on a runtime run: a contradicted OrbStack receipt, or user_decision when no runtime check can settle it and the user ruled it out), or defer MINOR/NOTE or explicit new scope with risk retained. The ledger finding may carry a higher severity than the lane gave; a lower one (an EDGE finding recorded as MINOR/NOTE per the realism rule) needs downgrade_evidence, and so does deferring a CRITICAL/MAJOR as a known issue; a scope_kind=stakes or gate_defect finding is never downgraded or deferred, except that on a plan_adherence gate run a stakes finding rated realism EDGE (never a gate defect) may be, with downgrade_evidence. Downgraded and deferred findings are listed under retained_risks. Supply review_result to repair a malformed contract; replacing it invalidates prior reconciliation. When the FIX-FIRST count differs from the structured CRITICAL/MAJOR count, count_mismatch_evidence (why the structured list is the complete one) accepts it. Never adopts model allegations automatically. Order on a runtime run (one with a deployment): a rejected or deferred resolution needs its receipt first: run_claim_check with claim=<lane>/<local_id> (e.g. codex/D1) on the current review target, verdict contradicted for rejected and verified for deferred, then cite the returned full E- id in that resolution's evidence. new and duplicate resolutions need none here (ledger_add and adjudicate check theirs). All resolutions of a call are checked together: a refusal lists every refused one, and nothing from the call is recorded until all are accepted. A refused new mapping names the entries of this lane the same checks would accept it onto; a refused mapping whose remedy is an entry of its own (a coverage, test_hardening, stakes or gate-defect protection, or an entry already taken) also gives the exact ledger_add call and the resolution to send after it (both under next_action.mapping_fixes); a severity or lane refusal keeps its own remedy.",
  schema: { type: "object", required: ["run_id", "lane"], properties: { run_id: { type: "string" }, lane: { type: "string" }, attempt_id: { type: "string" }, review_result: { type: "object" }, count_mismatch_evidence: { type: "string", description: "accept a structured result whose CRITICAL/MAJOR count differs from the lane's FIX-FIRST count (recorded)" }, resolutions: { type: "array", items: { type: "object", required: ["local_id", "disposition", "evidence"], properties: { local_id: { type: "string" }, disposition: { type: "string", enum: ["new", "duplicate", "rejected", "deferred"], description: "new or duplicate maps the finding to a ledger finding (finding_id); there is no \"mapped\" value" }, finding_id: { type: "string" }, evidence: { type: "string" }, downgrade_evidence: { type: "string", description: "realism evidence (why the finding is EDGE) for a ledger severity below the lane's, or for deferring a CRITICAL/MAJOR; refused for scope_kind=stakes, except a realism EDGE one on a plan_adherence gate run" }, override: { type: "boolean" }, user_decision: { type: "string", description: "rejected only: the user's own ruling, quoted, for a finding no runtime check can settle (ambiguous wording, a design objection). Replaces the contradicted OrbStack receipt. Never your own judgment" } } } } } },
  run(params) {
    const state = loadRun(params.run_id); requireOpen(state);
    const lane = laneOrThrow(state, params.lane);
    const result = [...lane.results].reverse().find((r) => r.cycle === state.cycle && !r.abandoned && !r.dead && (!params.attempt_id || r.task?.attempt_id === params.attempt_id));
    if (!result) throw new ToolError("no returned review to reconcile");
    if (params.count_mismatch_evidence !== undefined) requireString(params.count_mismatch_evidence, "count_mismatch_evidence");
    if (params.review_result || (params.count_mismatch_evidence && result.review_reconciliation?.error)) {
      const replacement = reviewReceipt(result.raw_output ?? "", params.review_result ?? null, result.target, result.parsed_must_fix ?? result.must_fix, params.count_mismatch_evidence ?? null, { reachability: state.reachability_rules === true, monotonicGate: state.monotonic_gate === true, planAdherence: state.plan_adherence === true });
      if (replacement.error) throw new ToolError(replacement.error);
      // a repair may fix a malformed contract, never strip a gate defect so it can be downgraded or deferred
      const prior = result.review_reconciliation;
      const flagged = !prior ? [] : prior.error ? prior.gate_defects ?? [] : prior.findings.filter((f) => f.gate_defect === true);
      for (const old of flagged) {
        const now = replacement.findings.find((f) => f.local_id === old.local_id);
        if (!now || now.gate_defect !== true || SEVERITIES.indexOf(now.severity) > SEVERITIES.indexOf(old.severity))
          throw new ToolError(`${old.local_id} is a gate defect in the returned review: a replacement review_result keeps it, flagged, at ${old.severity} or above`);
      }
      if (state.monotonic_gate === true || state.plan_adherence === true) {
        const planAdherence = state.plan_adherence === true;
        const priorStakes = !prior ? [] : prior.error ? prior.stakes_findings ?? [] : flaggedStakes([prior], { withRealism: planAdherence });
        for (const old of priorStakes) {
          const now = replacement.findings.find((f) => f.local_id === old.local_id);
          if (!now || now.scope_kind !== "stakes" || SEVERITIES.indexOf(now.severity) > SEVERITIES.indexOf(old.severity))
            throw new ToolError(`${old.local_id} is a stakes finding in the returned review: a replacement review_result keeps it scope_kind stakes at ${old.severity} or above`);
          if (planAdherence && old.edge !== true && now.realism === "EDGE")
            throw new ToolError(`${old.local_id} is a stakes finding the returned review did not rate realism EDGE: a replacement review_result cannot rate it EDGE`);
        }
      }
      if (replacement.review_hash !== result.review_reconciliation?.review_hash) {
        (result.review_reconciliation_history ??= []).push(result.review_reconciliation ?? null);
        result.review_reconciliation = replacement;
      }
    }
    const receipt = result.review_reconciliation;
    if (!receipt || receipt.error) throw new ToolError(receipt?.error ?? "supply review_result first");
    // Every resolution is checked; the refusals come back together, each with its fix, and nothing is recorded
    // unless all of them are accepted (a refused one leaves no trace for the ones after it).
    const refusals = [];
    for (const resolution of params.resolutions ?? []) {
      const flags = state.findings.map((x) => [x, x.gate_defect, x.coverage, x.test_hardening]);
      try { reconcileOne(state, params, receipt, resolution); }
      catch (err) {
        if (!(err instanceof ToolError)) throw err;
        for (const [x, gate_defect, coverage, test_hardening] of flags) Object.entries({ gate_defect, coverage, test_hardening }).forEach(([k, v]) => { if (v === undefined) delete x[k]; else x[k] = v; });
        refusals.push({ resolution, err, fix: err.mapping ? mappingFix(state, params, result, resolution, err) : null });
      }
    }
    if (refusals.length) throw reconcileRefusal(refusals);
    pushEvent(state, `review ${params.lane} reconciled ${Object.keys(receipt.resolutions).length}/${receipt.findings.length}`);
    saveRun(state);
    const duplicateTargets = [...new Set((params.resolutions ?? []).filter((r) => r.disposition === "duplicate").map((r) => liveFinding(state, r.finding_id).id))];
    const disagreements = state.reachability_rules
      ? { rating_disagreements: duplicateTargets.flatMap((id) => { const found = G.ratingDisagreement(state, G.defectOf(state, id)); return found ? [{ finding_id: id, reports: found.reports }] : []; }) }
      : {};
    return { ...disagreements, pending: receipt.findings.filter((f) => !Object.hasOwn(receipt.resolutions, f.local_id)), retained_risks: Object.entries(receipt.resolutions).filter(([, r]) => r.disposition === "deferred" || (typeof r.downgrade_evidence === "string" && r.downgrade_evidence.trim())), ...(receipt.count_mismatch ? { count_mismatch: receipt.count_mismatch } : {}), next: "next_action" };
  },
};

tools.record_result = {
  description:
    "Record a lane's outcome for the current cycle. kind=review (default): the output file is always parsed (FINAL LINE verdict contract; required under gate_rule=verdict, optional calibration under consensus) and an explicit verdict must agree with it unless force=true; dead is only possible without a verdict. kind=attest: parses ATTEST lines into attestations (on a pr-stage runtime run a CONFIRM/REFUTE with no receipt id is stored with grade \"read\", see attest). kind=propose: records the proposal artifact.",
  schema: {
    type: "object",
    required: ["run_id", "lane"],
    properties: {
      run_id: { type: "string" },
      lane: { type: "string" },
      kind: { type: "string", enum: TASK_KINDS, description: "default review" },
      exit_code: { type: "integer", description: "default 0" },
      verdict: { type: "string", enum: ["SHIP", "FIX-FIRST"] },
      must_fix: { type: "integer", minimum: 0 },
      dead: { type: "boolean" },
      task_id: { type: "string", description: "kind=attest|propose: which of the lane's open aux tasks (A-NNN from assign_task); optional when only one is open" },
      force: { type: "boolean", description: "accept an explicit verdict that contradicts the output file (recorded)" },
      output_file: { type: "string" },
      review_result: { type: "object", description: "version 1 structured result; alternatively emit SPEC_FLOW_REVIEW JSON in output" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    const lane = laneOrThrow(state, params.lane);
    const kind = params.kind ?? "review";
    if (!TASK_KINDS.includes(kind)) throw new ToolError(`kind must be one of ${TASK_KINDS.join(", ")}`);
    if (params.force !== undefined && params.force !== true) throw new ToolError("force must be boolean true if provided");
    if (kind !== "review") return recordAuxResult(state, params.lane, lane, params, kind);
    if (lane.status !== "assigned")
      throw new ToolError(`lane ${params.lane} is ${lane.status}; assign_task before recording`);

    const exitCode = params.exit_code === undefined ? 0 : requireInt(params.exit_code, "exit_code");
    if (params.force !== undefined && params.force !== true) throw new ToolError("force must be boolean true if provided");
    const force = params.force === true;
    if (params.verdict !== undefined && !["SHIP", "FIX-FIRST"].includes(params.verdict))
      throw new ToolError(`verdict must be SHIP or FIX-FIRST (got ${JSON.stringify(params.verdict)})`);
    if (params.dead !== undefined && params.dead !== true)
      throw new ToolError("dead must be boolean true if provided");
    if (params.must_fix !== undefined) requireInt(params.must_fix, "must_fix", { min: 0 });
    if (params.output_file !== undefined) requireString(params.output_file, "output_file");

    if (!lane.task && params.output_file === undefined)
      throw new ToolError("lane has no assigned task — pass output_file explicitly");
    const outputFile = resolveAgainst(
      state.base_dir,
      params.output_file ?? lane.task.output_file,
    );
    // ownership: record only the lane's own artifact; overrides need force, another lane's path is refused outright
    if (params.output_file !== undefined && !force && outputFile !== lane.task?.output_file)
      throw new ToolError(`output_file override requires force=true (assigned artifact is ${lane.task?.output_file})`);
    for (const [other, ol] of Object.entries(state.lanes)) {
      if (other === params.lane) continue;
      const owned = [ol.task?.output_file, ...ol.results.filter((r) => r.cycle === state.cycle).map((r) => r.output_file)].filter(Boolean);
      if (owned.includes(outputFile))
        throw new ToolError(`output_file ${outputFile} belongs to lane ${other} this cycle — recording another lane's artifact is refused even with force`);
    }
    // freshness: an artifact predating this assignment is stale (prior attempt or never launched). A file's timestamp comes
    // from the kernel's coarse clock, which on Linux can trail Date.now() by a timer tick (up to about 10 ms), so a file
    // written right after the assignment may carry an earlier time: STALE_SLACK_MS keeps that from reading as stale.
    if (lane.task) {
      try {
        if (fs.statSync(outputFile).mtimeMs < lane.task.assigned_at_ms - STALE_SLACK_MS && !force)
          throw new ToolError("output file predates this assignment (stale artifact) — pass force=true to record anyway (flagged)");
      } catch (err) {
        if (err instanceof ToolError) throw err;
        // missing file falls through to parse handling below
      }
    }

    const parsed = parseVerdictFromFile(outputFile);
    const fileAbsent = parsed === null; // missing or empty file
    let verdict = null;
    let mustFix = null;
    let verdictSource = "none";
    const strictFromParse = parsed?.strict ?? null;
    const notes = [];

    if (params.verdict !== undefined) {
      if (parsed?.verdict) {
        const sameVerdict = parsed.verdict === params.verdict;
        const sameCount = params.must_fix === undefined || params.must_fix === parsed.must_fix;
        if ((!sameVerdict || !sameCount) && !force)
          throw new ToolError(
            `explicit ${params.verdict}/${params.must_fix ?? "?"} contradicts the output file's final line (${parsed.verdict} (${parsed.must_fix} must-fix)); pass force=true to override (both recorded)`,
          );
        verdict = params.verdict;
        mustFix = params.must_fix ?? parsed.must_fix;
        verdictSource = sameVerdict && sameCount ? "explicit (matches file)" : "explicit (contradicts file — forced)";
        if (!sameVerdict || !sameCount)
          notes.push(`file said ${parsed.verdict} (${parsed.must_fix} must-fix); forced to ${params.verdict} — adjudicate this divergence in the synthesis`);
      } else if (force) {
        verdict = params.verdict;
        mustFix = params.must_fix ?? (params.verdict === "SHIP" ? 0 : null);
        verdictSource = `explicit (file ${fileAbsent ? "missing/empty" : "has no verdict line"} — forced)`;
        notes.push("explicit verdict recorded without file support — adjudicate in the synthesis");
      } else {
        throw new ToolError(
          `explicit verdict requires force=true when the output file ${fileAbsent ? "is missing/empty" : "has no verdict line"}`,
        );
      }
      if (strictFromParse === false) notes.push("final line matched only leniently — contract drift flagged");
    } else if (parsed?.verdict) {
      verdict = parsed.verdict;
      mustFix = parsed.must_fix;
      verdictSource = parsed.strict ? "parsed (strict final line)" : "parsed (lenient final line — contract drift flagged)";
    }
    if (!verdict && params.verdict === undefined && votes(lane.role) && !fileAbsent && exitCode === 0 && params.dead !== true) {
      const sub = params.review_result === undefined ? readLaneSubmission(lane.task) : null;
      if (sub?.verdict) {
        verdict = sub.verdict;
        mustFix = sub.must_fix;
        verdictSource = "submit_review (output had no verdict line)";
      }
    }
    if (verdict === "SHIP") mustFix = 0;
    if (verdict === "FIX-FIRST" && !Number.isInteger(mustFix))
      throw new ToolError("FIX-FIRST needs must_fix (pass it or let it parse from the output file)");

    if (verdict && params.dead === true)
      throw new ToolError("dead=true refused with a verdict present (verdict-shopping guard): a returned verdict stands");
    const dead = !verdict && (exitCode !== 0 || params.dead === true);
    // a missing/empty output on exit 0 is a contract violation for EVERY role (coverage integrity);
    // a missing verdict line is one only under the verdict rule — under consensus the ledger decides
    const verdictRequired = votes(lane.role) && (state.gate_rule ?? "verdict") === "verdict";
    const contractViolation = !verdict && !dead && (verdictRequired || fileAbsent);
    if (isAttack(lane.role) && verdict)
      notes.push("attack lane emitted a VERDICT line (contract: none) — stored for the record, never gate-relevant");
    if (!verdict && !dead && !contractViolation && votes(lane.role))
      notes.push("no verdict line (optional under the consensus rule) — ledger_add this lane's findings; its computed verdict follows from them");

    let rawOutput = "";
    try { rawOutput = fs.readFileSync(outputFile, "utf8"); } catch {}
    const submission = params.review_result === undefined ? readLaneSubmission(lane.task) : null;
    const reviewSource = params.review_result !== undefined ? "argument" : submission ? "submit_review" : "output";
    const structuredReview = params.review_result ?? submission?.review;
    const reviewHandedIn = structuredReview !== undefined || outputHasStructuredReview(rawOutput);
    const receiptChecked = state.review_contract_version === 1 || ((state.reachability_rules === true || state.monotonic_gate === true) && reviewHandedIn);
    const reconciliation = receiptChecked && !dead ? reviewReceipt(rawOutput, structuredReview, lane.task?.target, parsed?.must_fix ?? mustFix, null, { reachability: state.reachability_rules === true, monotonicGate: state.monotonic_gate === true, planAdherence: state.plan_adherence === true }) : null;
    lane.results.push({
      raw_output: rawOutput,
      ...launchSettings(lane, lane.task),
      ...REX.rexField(outputFile),
      ...(reconciliation ? { review_reconciliation: reconciliation } : {}),
      review_source: reviewSource,
      cycle: state.cycle,
      exit_code: exitCode,
      verdict,
      must_fix: mustFix,
      dead,
      contract_ok:
        strictFromParse === false
          ? false
          : Boolean(verdict) || dead || (!verdictRequired && !fileAbsent),
      parsed_verdict: parsed?.verdict ?? null,
      parsed_must_fix: parsed?.must_fix ?? null,
      forced: force && params.verdict !== undefined,
      failed: dead || contractViolation,
      verdict_source: verdictSource,
      output_file: outputFile,
      task: lane.task ? { attempt_id: lane.task.attempt_id, command: lane.task.command, prompt_file: lane.task.prompt_file, err_file: lane.task.err_file, assigned_at: lane.task.assigned_at } : null,
      // when the review was assigned and what it was pointed at (gate-model: which fixes this review covers)
      assigned_seq: lane.task?.seq ?? null,
      target: lane.task?.target ?? null,
      returned_at: nowIso(),
    });
    lane.status = dead ? "dead" : contractViolation ? "violated" : "returned";
    pushEvent(
      state,
      `lane ${params.lane} ${lane.status}: exit=${exitCode} verdict=${verdict ?? "none"} (${verdictSource})`,
    );
    // second failure this cycle (dead or contract violation): the backup takes the lens over
    const failuresThisCycle = lane.results.filter((r) => r.cycle === state.cycle && r.failed).length;
    const failedOver = (dead || contractViolation) && failuresThisCycle >= 2 ? failOver(state, params.lane) : null;
    saveRun(state);

    const failNext = lane.backup && !failedOver && !lane.replaced_by
      ? `re-assign once; a second failure this cycle hands the lens to ${lane.backup.lane} automatically`
      : "re-assign once, then run that lens in-session (no backup declared for this lane)";
    if (contractViolation && !failedOver)
      notes.push(
        fileAbsent
          ? `contract violation: output missing/empty with exit 0 — lane is 'violated'; ${failNext}`
          : `contract violation: no VERDICT final line on a voting lane with exit 0 (verdict rule) — lane is 'violated'; ${failNext}`,
      );
    if (dead && !failedOver) notes.push(`dead lane: ${failNext}; the denominator shrinks`);
    if (failedOver) notes.push(`failed over: ${failedOver} now holds this lens (${lane.role}) — write its prompt from prompt_skeleton and assign_task lane=${failedOver}`);
    notes.push("wait for ALL lanes before merging");
    return {
      lane: params.lane,
      cycle: state.cycle,
      status: lane.status,
      verdict,
      must_fix: mustFix,
      exit_code: exitCode,
      output_file: outputFile,
      verdict_source: verdictSource,
      ...(failedOver
        ? {
            failover: {
              to: failedOver,
              role: lane.role,
              lens: lane.lens,
              ...skeletonEntry(state, failedOver, skeletonFor(state, lane.role, lane.lens, failedOver)),
              next: `assign_task lane=${failedOver}`,
            },
          }
        : {}),
      notes,
    };
  },
};

tools.abandon_lane = {
  description:
    "Retire a lane for this cycle (dead + logged event) so it leaves the gate's pending set — for lanes the operator will not re-dispatch (dropped, budget-exhausted, or the lens moves in-session per SKILL.md). Allowed for unassigned/dead/violated lanes; in-flight lanes must be force-re-assigned or recorded first.",
  schema: {
    type: "object",
    required: ["run_id", "lane"],
    properties: {
      run_id: { type: "string" },
      lane: { type: "string" },
      note: { type: "string", description: "why the lane is retired (recorded in the event log)" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    const lane = laneOrThrow(state, params.lane);
    if (params.note !== undefined) requireString(params.note, "note");
    if (lane.status === "assigned")
      throw new ToolError(`lane ${params.lane} is in flight — record its result or force a re-assignment first`);
    if (lane.status === "returned") throw new ToolError(`lane ${params.lane} already returned — its verdict stands`);
    lane.results.push({
      cycle: state.cycle,
      abandoned: true,
      dead: true,
      verdict: null,
      must_fix: null,
      exit_code: null,
      contract_ok: true,
      verdict_source: "abandoned in-session",
      output_file: null,
      task: lane.task ? { attempt_id: lane.task.attempt_id, command: lane.task.command, prompt_file: lane.task.prompt_file, err_file: lane.task.err_file, assigned_at: lane.task.assigned_at } : null,
      returned_at: nowIso(),
    });
    lane.status = "dead";
    lane.task = null;
    pushEvent(state, `lane ${params.lane} abandoned in-session${params.note ? `: ${params.note}` : ""} — lens coverage moves to the operator`);
    saveRun(state);
    return {
      lane: params.lane,
      cycle: state.cycle,
      status: "dead",
      note: "run that lens in-session per SKILL.md; the denominator shrinks",
    };
  },
};

tools.next_cycle = {
  description:
    "Advance to the next review cycle after applying fixes: increments the cycle, resets lanes to unassigned, keeps per-cycle results. Refuses while any lane is in flight (force=true overrides, logged). Refuses past cycle_cap: there is no further cycle, so close_run with the unresolved findings as residue. confirmation_scope=diff runs: pass snapshot with artifact_path (the plan); the new cycle reviews the diff between the revision the previous cycle reviewed and this one (plan_diff_cmd, filled into the discover lanes' prompt_skeletons; without both stored copies the cycle re-reviews the whole plan, with a warning; without snapshot it reuses the revision gate_status recorded, and refuses when the plan file no longer hashes to it). Returns this cycle's prompt_skeletons and ledger_text (the fix ledger for verify lanes). Self-resolving when review is not converging (a cycle surfaced at least as many new CRITICAL/MAJOR as the one before, counted as distinct defects: a merged re-report counts with its original, one reported again after a fix counts again; carried and outside-diff ones are not counted): the next cycle runs the propose strategy — expert-authored fixes for the unresolved must-fixes, reviewed by the verify lanes plus one blind discover lane; the other lanes sit it out.",
  schema: {
    type: "object",
    required: ["run_id"],
    properties: {
      run_id: { type: "string" },
      force: { type: "boolean", description: "advance past in-flight lanes (logged); never past the cycle cap" },
      snapshot: { type: "string", description: "artifact revision the next cycle reviews (plan review: the plan's sha256; else a commit hash / frozen path). Diff runs: omitted = the revision gate_status recorded for the cycle being left" },
      artifact_path: { type: "string", description: "the file the snapshot names (the plan): sha256 checked against snapshot, copy kept for the diff. Required with snapshot when confirmation_scope=diff" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    if (params.snapshot !== undefined) requireString(params.snapshot, "snapshot", { max: 300 });
    if (params.artifact_path !== undefined && params.snapshot === undefined) throw new ToolError("artifact_path needs snapshot (that file's sha256)");
    const diffRun = state.confirmation_scope === "diff";
    if (diffRun && params.snapshot !== undefined && params.artifact_path === undefined)
      throw new ToolError("this run scopes confirmation cycles to the plan diff (confirmation_scope=diff): pass artifact_path (the plan file) with snapshot, so the tracker keeps a copy to diff");
    if (state.skeleton_stage === "ralplan" && Object.values(state.lanes).some((lane) => lane.model)) {
      const pending = nextActions(state).now.filter((action) => action.tool === "assign_task" && action.args.kind === "attest");
      if (pending.length) {
        const ids = pending.flatMap((action) => action.args.finding_ids);
        throw new ToolError(`record pending attestations for ${ids.join(", ")} before advancing; follow next_action`);
      }
    }
    const cap = capInfo(state);
    if (cap.n + 1 > state.cycle_cap)
      throw new ToolError(
        `${cap.label} is the last allowed by cycle_cap ${state.cycle_cap}: no further review cycle. Close the run (close_run, reason = the unresolved CRITICAL/MAJOR from gate_status) — it stays HELD and the residue goes forward with it`,
      );
    // checked before anything moves: a hash mismatch leaves the run where it was
    const stored = params.artifact_path !== undefined ? storeSnapshot(state.base_dir, params.snapshot, params.artifact_path) : null;
    if (stored) state.artifact_path = stored.artifact_path;
    // No snapshot given: the cycle reviews the revision gate_status recorded. The lanes will diff that stored copy, so
    // the plan file must still be it: an edit made since (a fix applied after the snapshot) would sit outside the diff.
    const reuse = diffRun && params.snapshot === undefined ? state.gated_snapshots[String(state.cycle)] : undefined;
    if (reuse && snapshotCopy(state.base_dir, reuse) && state.artifact_path) {
      let now = null;
      try {
        now = crypto.createHash("sha256").update(fs.readFileSync(state.artifact_path)).digest("hex");
      } catch {}
      if (now !== null && now !== String(reuse).toLowerCase())
        throw new ToolError(
          `the plan file ${state.artifact_path} changed since gate_status recorded ${reuse} (it hashes to ${now} now): pass snapshot = that sha256 with artifact_path, so the cycle's diff ends at the revision the lanes will read`,
        );
    }
    const { leaving, newMustFix, declared, carry, prev } = advanceCycle(state, params);
    if (state.cycle_scope === "variant") {
      state.variant_round += 1;
      // later review rounds belong to the variant under review (ship_variant looks for returned lanes there)
      const cur = state.current_variant ? state.variants[state.current_variant] : null;
      if (cur) cur.review_cycles.push(state.cycle);
    }
    const warnings = [];
    if (carry.length) warnings.push(`carried over without a returned verdict: ${carry.join(", ")}`);
    if (diffRun) {
      // The confirmation cycle reviews the edits made since the previous cycle's lanes read the plan: diff the
      // revision they reviewed against the one this cycle reviews (the fixed revision gate_status recorded, when
      // next_cycle names none). Diffing from the gated revision would leave the fixes themselves out of scope.
      const cur = String(state.cycle);
      if (params.snapshot === undefined && state.gated_snapshots[String(leaving)] && snapshotCopy(state.base_dir, state.gated_snapshots[String(leaving)]))
        state.snapshots[cur] = state.gated_snapshots[String(leaving)];
      const from = state.snapshots[String(leaving)] ?? null;
      const to = state.snapshots[cur] ?? null;
      const fromFile = snapshotCopy(state.base_dir, from);
      const toFile = snapshotCopy(state.base_dir, to);
      if (fromFile && toFile) {
        state.cycle_diffs[cur] = { from, to, cmd: `diff -u ${shq(fromFile)} ${shq(toFile)}` };
        declareCycleTarget(state); // the lanes are pointed at this diff: it covers the fixes landed before now
        pushEvent(state, `cycle ${cur} reviews the plan diff ${from.slice(0, 12)}..${to.slice(0, 12)}`);
        if (from === to) warnings.push(`the plan is unchanged since the revision cycle ${leaving} reviewed: the diff is empty`);
      } else {
        const missing = !fromFile ? `the revision cycle ${leaving} reviewed (${from ?? "no snapshot"})` : `this cycle's revision (${to ?? "no snapshot"})`;
        warnings.push(`no stored copy of ${missing}: cycle ${cur} re-reviews the whole plan (ledger_add takes no scope this cycle). Pass snapshot with artifact_path to scope confirmation cycles to the diff`);
        pushEvent(state, `cycle ${cur} reviews the whole plan: no stored copy of ${missing}`);
      }
    }
    markGoneCitations(state);
    let strategy = "review";
    let proposeFor = [];
    let sitOut = [];
    if (state.convergence_check !== false && prev && newMustFix >= prev.new_must_fix_findings && newMustFix > 0) {
      // Not converging: more review rounds would keep finding new problems in a growing artifact.
      // Switch automatically: expert-authored fixes for what is open, narrow review of the result.
      strategy = "propose";
      state.cycle_strategy[String(state.cycle)] = "propose";
      proposeFor = defectsInScope(state)
        .filter((d) => d.must_fix && d.disposition === "ADOPTED" && !d.resolved)
        .map((d) => d.id);
      let keptDiscover = false;
      for (const [name, l] of Object.entries(state.lanes)) {
        if (l.role === "verify") continue;
        if (l.role === "discover" && !keptDiscover) {
          keptDiscover = true;
          continue;
        }
        sitOutLane(state, name, "sat out (propose strategy)");
        sitOut.push(name);
      }
      pushEvent(
        state,
        `not converging (${newMustFix} new CRITICAL/MAJOR in cycle ${leaving} vs ${prev.new_must_fix_findings} in cycle ${prev.cycle}): cycle ${state.cycle} runs the propose strategy${sitOut.length ? `; sitting out: ${sitOut.join(", ")}` : ""}`,
      );
      warnings.push(
        `not converging: ${newMustFix} new CRITICAL/MAJOR in cycle ${leaving} vs ${prev.new_must_fix_findings} in cycle ${prev.cycle} — this cycle runs the propose strategy`,
      );
    }
    saveRun(state);
    const after = capInfo(state);
    if (after.n === state.cycle_cap) warnings.push(`${after.label} is the last allowed by cap ${state.cycle_cap}`);
    return {
      run_id: state.run_id,
      cycle: state.cycle,
      strategy,
      ...(strategy === "propose"
        ? {
            propose_for: proposeFor,
            sat_out: sitOut,
            steps: [
              "for each propose_for finding: assign_task kind=propose to a lane that did not report it; apply the proposal; adjudicate ADOPTED force=true cycle_fixed=<this cycle> note=<proposal applied>",
              ...(state.confirmation_scope === "diff"
                ? ["then gate_status with snapshot = the plan's sha256 now and artifact_path = the plan file: the tracker keeps that revision and moves this cycle's plan diff to it (the result carries plan_diff_cmd and refreshed prompt_skeletons; the skeletons below diff the revision BEFORE the proposals). assign_task refuses review lanes until it is recorded"]
                : []),
              "then a FIXED attestation by a lane other than the proposer (assign_task kind=attest)",
              "then the review lanes still in play (verify with the ledger, the remaining discover lane blind) on the new revision",
            ],
          }
        : {}),
      convergence: state.convergence,
      confirmation_scope: state.confirmation_scope,
      ...(cycleDiff(state) ? { plan_diff: { from: cycleDiff(state).from, to: cycleDiff(state).to }, plan_diff_cmd: cycleDiff(state).cmd } : {}),
      // this cycle's skeletons: a diff-scoped cycle's discover skeleton carries the scope section with the diff command filled
      ...skeletonsEntry(state, cycleSkeletons(state)),
      ledger_text: ledgerText(state),
      warnings,
      note: `write fresh prompts from prompt_skeletons: leave {{LEDGER}} for the tracker on modeled ralplan verify lanes with required skeletons; legacy verify lanes fill it from ledger_text. Keep discover lanes BLIND${
        cycleDiff(state) ? " and scoped to the plan diff (their skeleton carries the diff command; each finding comes back tagged [IN-DIFF] or [OUTSIDE-DIFF] -> ledger_add scope)" : ""
      }; never resume old sessions; consider add_lane for a fresh-eyes discover lane`,
    };
  },
};

const SCOPE_KINDS = ["requirement", "stakes", "new_scope"];
const MUST_FIX_CLAIM_FIELDS = ["scope_kind", "scope_ref", "trigger", "consequence", "evidence"];
const MUST_FIX_CLAIM_HELP =
  "scope_kind is requirement (breaks an AC or stated requirement), stakes (damage to a listed stake) or new_scope (outside the requirements); scope_ref names that AC, requirement or stake; trigger is the input, state or sequence that makes it fail; consequence is what goes wrong; evidence is what was read or run. Use MINOR or NOTE when these cannot be stated";
const mustFixField = (what) => `required for CRITICAL/MAJOR (a duplicate_of re-report too): ${what}`;

tools.ledger_add = {
  description:
    "Add a finding to the run's fix-ledger. CRITICAL/MAJOR are must-fix and hold the gate until adjudicated (attack-lane ones in combo need ADOPTED or ADJUDICATED-INVALID). In a diff-scoped confirmation cycle every new finding and re-report needs scope (in_diff | outside_diff). duplicate_of=F-NNN records that this lane INDEPENDENTLY found an existing finding (blind re-discovery — stronger evidence than a prompted CONFIRM) instead of creating a new entry; a merged finding resolves to the finding that carries it (resolved_from). The re-report counts for the defect: an in_diff one makes it in-diff (it can no longer be a late finding), a higher severity raises it (severity_note), one recorded after its fix landed (carried fixes included) reopens it — fix not landed, new again this cycle (reopened) — and one recorded after it was adjudicated ADJUDICATED-INVALID or STALE makes it unadjudicated again (readjudicate). Record every lane's reports of a cycle before landing fixes. A wrong report is adjudicated ADJUDICATED-INVALID on its own instead. Order on a runtime run (one with a deployment): a duplicate_of re-report at any severity needs a verified OrbStack receipt for the ORIGINAL finding, so first run_claim_check with claim=<the duplicate_of id>, verdict verified, on the current review target, then pass evidence citing the returned full E- id. A CRITICAL/MAJOR also needs scope_kind, scope_ref, trigger, consequence and evidence (re-reports too).",
  schema: {
    type: "object",
    required: ["run_id", "severity", "description"],
    properties: {
      run_id: { type: "string" },
      severity: { type: "string", enum: SEVERITIES },
      description: { type: "string" },
      scope_kind: { type: "string", enum: SCOPE_KINDS, description: mustFixField("requirement (breaks an AC or stated requirement), stakes (damage to a listed stake) or new_scope (outside the requirements)") },
      scope_ref: { type: "string", description: mustFixField("the AC, requirement or stake it breaks, e.g. AC-3") },
      trigger: { type: "string", minLength: 1, description: mustFixField("the input, state or sequence that makes it fail") },
      consequence: { type: "string", description: mustFixField("what goes wrong when it triggers") },
      evidence: { type: "string", minLength: 1, description: mustFixField("what was read or run that shows it") },
      ref: { type: "string" },
      fix: { type: "string" },
      lane: { type: "string", description: "attributing lane if the finding is a reviewer's" },
      cycle_added: { type: "integer", minimum: 1, description: "the cycle whose review reported it (default and maximum: the current cycle)" },
      duplicate_of: { type: "string", description: "existing finding id this lane re-discovered independently (lane required, must differ from the original reporter)" },
      gate_defect: { type: "boolean", description: "this report is a gate defect: a check meant to run tests can pass having run none, or its result is credited to another revision" },
      coverage: { type: "boolean", description: "this report is about a test, a check or the plan's text (a test that does not pin what it should, a plan line that is wrong or missing), not the product's behaviour. In a plan review with a deployment, a finding whose every report carries this mark can be adopted on a cited plan line, with no receipt (adjudicate)" },
      test_hardening: { type: "boolean", description: "this report only argues that a wrong implementation could still pass an already-passing, non-vacuous test (never with gate_defect; on a monotonic_gate run never CRITICAL, and capped non-blocking)" },
      repro: {
        type: "string",
        description: "executable evidence: a command that fails while the defect is present, or an exact citation that shows it. Ranks above vote counts: apply_consensus adopts an unrefuted must-fix that has one, and refutations alone cannot invalidate it",
      },
      scope: {
        type: "string",
        enum: FINDING_SCOPES,
        description:
          "required for a new finding or a duplicate_of re-report in a diff-scoped confirmation cycle (cycle 2+ of a confirmation_scope=diff run with a plan diff), refused otherwise: in_diff (the lane's [IN-DIFF] tag: in a changed hunk or caused by a change) or outside_diff ([OUTSIDE-DIFF]: text the changes do not touch). Untagged findings (verify lanes, the operator): decide from the diff. An outside_diff MAJOR, once fixed and attested FIXED, is a late finding and does not hold the gate",
      },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    if (!SEVERITIES.includes(params.severity)) throw new ToolError(`severity must be one of ${SEVERITIES.join(", ")}`);
    const description = requireString(params.description, "description");
    for (const key of ["gate_defect", "coverage", "test_hardening"]) if (params[key] !== undefined && typeof params[key] !== "boolean") throw new ToolError(`${key} must be a boolean`);
    if (params.test_hardening === true && params.gate_defect === true) throw new ToolError("a test_hardening report is never a gate defect (a check that runs no test is gate_defect alone)");
    if (params.test_hardening === true && state.monotonic_gate === true && params.severity === "CRITICAL") throw new ToolError("a test_hardening report is never CRITICAL (a CRITICAL defect is in shipped behaviour)");
    const reportKinds = {
      ...(params.gate_defect === true ? { gate_defect: true } : {}),
      ...(params.coverage === true ? { coverage: true } : {}),
      ...(params.test_hardening === true ? { test_hardening: true } : {}),
      ...((state.review_contract_version === 1 || state.monotonic_gate === true || state.plan_adherence === true) && params.scope_kind === "stakes" ? { scope_kind: "stakes" } : {}),
    };
    const claim = {};
    if (state.review_contract_version === 1 && ["CRITICAL", "MAJOR"].includes(params.severity)) {
      // name the rule, every missing field and the allowed scope_kind values in one refusal (sessions repeated the one-field form)
      const missing = MUST_FIX_CLAIM_FIELDS.filter((key) => typeof params[key] !== "string" || !params[key].trim());
      const badKind = !missing.includes("scope_kind") && !SCOPE_KINDS.includes(params.scope_kind);
      if (missing.length || badKind)
        throw new ToolError(
          `a ${params.severity} finding${params.duplicate_of !== undefined ? " (a duplicate_of re-report too)" : ""} needs ${MUST_FIX_CLAIM_FIELDS.join(", ")}: ${[
            ...(missing.length ? [`missing ${missing.join(", ")}`] : []),
            ...(badKind ? [`scope_kind ${JSON.stringify(params.scope_kind)} is not one of ${SCOPE_KINDS.join(" | ")}`] : []),
          ].join("; ")}. ${MUST_FIX_CLAIM_HELP}`,
        );
      for (const key of MUST_FIX_CLAIM_FIELDS) claim[key] = requireString(params[key], key);
    }
    if (params.lane !== undefined) laneOrThrow(state, params.lane);
    // a re-report (duplicate_of) belongs to this cycle; its scope counts for the defect it reports (gate-model view)
    const cycleAdded = params.duplicate_of !== undefined || params.cycle_added === undefined ? state.cycle : requireInt(params.cycle_added, "cycle_added", { min: 1 });
    if (cycleAdded > state.cycle) throw new ToolError(`cycle_added ${cycleAdded} is later than the current cycle ${state.cycle}: a finding belongs to the cycle whose review reported it`);
    if (params.scope !== undefined && !FINDING_SCOPES.includes(params.scope)) throw new ToolError(`scope must be one of ${FINDING_SCOPES.join(", ")}`);
    const diff = cycleDiff(state, cycleAdded);
    if (diff && params.scope === undefined)
      throw new ToolError(
        `cycle ${cycleAdded} reviews the plan diff (confirmation_scope=diff): pass scope — in_diff (the lane's [IN-DIFF] tag: in a changed hunk or caused by a change) or outside_diff ([OUTSIDE-DIFF]: text the changes do not touch); for an untagged finding decide from the diff (${diff.cmd})`,
      );
    if (!diff && params.scope !== undefined && !fixLocked(state, cycleAdded))
      throw new ToolError(
        `scope applies only to findings of a diff-scoped confirmation cycle; cycle ${cycleAdded} of this run ${
          cycleAdded === 1 ? "is the blind full review" : state.confirmation_scope === "diff" ? "re-reviewed the whole plan (no stored snapshot copies to diff)" : "re-reviews the whole artifact (confirmation_scope=full)"
        } — drop scope`,
      );
    if (params.duplicate_of !== undefined) {
      // A re-report lands on the live root: one aimed at a merged finding would otherwise sit on a discarded entry,
      // where no decision looks. Its severity, scope and place in the event order then count for the defect.
      const orig = liveFinding(state, params.duplicate_of);
      const duplicateEvidence = state.runtime ? reviewRunEvidence(state, orig.id, params.evidence, "verified").evidence_id : null;
      const before = G.defectOf(state, orig.id);
      if (!params.lane) throw new ToolError("duplicate_of requires lane (who re-discovered it)");
      const same = `add it as a new finding and link_duplicate it into ${orig.id} (a report made after a fix still reopens it)`;
      if (orig.lane === params.lane) throw new ToolError(`${orig.id} was reported by ${params.lane} already — not an independent re-discovery; if ${params.lane} found it again in a later review, ${same}`);
      if (orig.independent_reports.some((r) => r.lane === params.lane)) throw new ToolError(`${orig.id} already has an independent report from ${params.lane}; if this is a new report from a later review, ${same}`);
      const laneState = state.lanes[params.lane];
      // blind = the lane could not have seen the defect: a blind stance, or every report of it so far is from this round (lanes never see each other)
      const blind = laneState.role === "discover" || before.reports.every((r) => r.cycle === state.cycle);
      G.recordReport(state, orig, {
        lane: params.lane,
        cycle: state.cycle,
        severity: params.severity,
        description,
        ...(Object.keys(claim).length ? { claim } : {}),
        ref: params.ref ?? null,
        ...(duplicateEvidence ? { runtime_evidence: duplicateEvidence } : {}),
        ...reportKinds,
        blind,
        scope: params.scope ?? null,
        ts: nowIso(),
        ...(orig.id !== params.duplicate_of ? { reported_against: params.duplicate_of } : {}),
      });
      pushEvent(state, `ledger ${orig.id} independently re-reported by ${params.lane}${blind ? " (blind lane)" : ""}${orig.id !== params.duplicate_of ? ` (against ${params.duplicate_of}, merged into it)` : ""}`);
      const reopened = noteReopen(state, orig, before.fix_landed, `${params.lane} (re-report)`, params.scope);
      const after = G.defectOf(state, orig.id);
      saveRun(state);
      return {
        finding_id: orig.id,
        ...(orig.id !== params.duplicate_of ? { resolved_from: params.duplicate_of } : {}),
        independent_reports: orig.independent_reports.map((r) => r.lane),
        note: blind
          ? findingConsensus(orig, state).independent_by.includes(params.lane)
            ? "blind re-discovery recorded — counts as independent corroboration"
            : `blind re-discovery recorded — ${params.lane} rates ${orig.id} lower, so it does not corroborate it`
          : "re-report recorded; this lane had ledger access (verify stance), so treat it as weaker than a blind re-discovery",
        ...(after.severity !== before.severity ? { severity_note: `${orig.id} now gates as ${after.severity ?? "dismissed"} (was ${before.severity ?? "dismissed"}): a defect takes the highest severity any report gave it` } : {}),
        ...(after.reported_again && !before.reported_again ? { readjudicate: `${orig.id} was adjudicated ${orig.disposition}; this report came after that, so the defect is open again — adjudicate it again (force=true with a note)` } : {}),
        ...(reopened ? { reopened: reopened } : {}),
      };
    }
    state.finding_seq += 1;
    const id = `F-${String(state.finding_seq).padStart(3, "0")}`;
    const finding = G.newFinding(state, {
      id,
      cycle_added: cycleAdded,
      scope: params.scope ?? null,
      lane: params.lane ?? null,
      severity: params.severity,
      ref: params.ref ?? null,
      description,
      ...(Object.keys(claim).length ? { claim: { ...claim, description }, claim_sha256: crypto.createHash("sha256").update(JSON.stringify({ ...claim, description })).digest("hex") } : {}),
      fix: params.fix ?? null,
      repro: params.repro === undefined ? null : requireString(params.repro, "repro"),
      variant_id: state.current_variant,
      ...reportKinds,
    });
    pushEvent(state, `ledger ${id} ${finding.severity} (${finding.lane ?? "operator"})`);
    saveRun(state);
    return finding;
  },
};

tools.approve_review_scope = {
  description: "Record the explicit scope decision for a proposed new concern. Retains the original claim and evidence; does not adopt or fix it.",
  schema: { type: "object", required: ["run_id", "finding_id", "evidence"], properties: { run_id: { type: "string" }, finding_id: { type: "string" }, evidence: { type: "string" } } },
  run(params) {
    const state = loadRun(params.run_id); requireOpen(state);
    const finding = liveFinding(state, params.finding_id);
    if (finding.claim?.scope_kind !== "new_scope") throw new ToolError("finding is already within requirements/stakes");
    requireString(params.evidence, "scope decision evidence");
    finding.scope_approval ??= { evidence: params.evidence, claim_sha256: finding.claim_sha256, at: nowIso() };
    saveRun(state); return finding;
  },
};

const MUST_FIX = new Set(["CRITICAL", "MAJOR"]);
const exemptReport = (r) => r?.gate_defect === true || r?.coverage === true;

function mappedReports(results, accepts) {
  return results.filter((r) => !r.abandoned && !r.dead && r.review_reconciliation && !r.review_reconciliation.error).flatMap((r) => {
    const receipt = r.review_reconciliation;
    return Object.entries(receipt.resolutions ?? {})
      .filter(([, resolution]) => accepts(resolution))
      .map(([localId]) => receipt.findings.find((x) => x.local_id === localId));
  });
}
const mustFixReports = (reports) => reports.filter((reported) => MUST_FIX.has(reported?.severity));
const resolutionsOnto = (state, d) =>
  mappedReports(Object.values(state.lanes ?? {}).flatMap((l) => l.results ?? []), (resolution) =>
    ["new", "duplicate"].includes(resolution.disposition) && G.defectOf(state, resolution.finding_id)?.id === d.id);

const sameReview = (state, lane, cycle) => (state.lanes?.[lane]?.results ?? []).filter((r) => r.cycle === cycle);
function ownReportExempt(state, entry, lane, cycle, targets) {
  if (exemptReport(entry)) return true;
  const aimed = mustFixReports(mappedReports(sameReview(state, lane, cycle), (resolution) => ["new", "duplicate"].includes(resolution.disposition) && targets.includes(resolution.finding_id)));
  return aimed.length > 0 && aimed.every(exemptReport);
}

function ledgerReportsExempt(state, d) {
  const byId = new Map(state.findings.map((m) => [m.id, m]));
  return d.reports.filter((r) => MUST_FIX.has(r.severity)).every((r) => {
    const member = byId.get(r.on);
    if (!member) return false;
    if (r.kind === "original") return member.id === d.id ? exemptReport(member) : ownReportExempt(state, member, member.lane, member.cycle_added, [member.id]);
    const reReport = member.independent_reports?.find((x) => !x.from_finding && x.seq === r.seq);
    return !!reReport && ownReportExempt(state, reReport, reReport.lane, reReport.cycle, [member.id, reReport.reported_against].filter(Boolean));
  });
}

function staticOnlyAdoption(state, d, receipt) {
  if (!MUST_FIX.has(d.severity ?? d.severity_reported)) return false;
  if (ledgerReportsExempt(state, d) && mustFixReports(resolutionsOnto(state, d)).every(exemptReport)) return false;
  return receipt.argv === undefined || staticReceipt(receipt.argv);
}

function refuseUnansweredDisagreement(state, f, d) {
  if (!state.reachability_rules || !MUST_FIX.has(d.severity ?? d.severity_reported)) return;
  const disagreement = G.ratingDisagreement(state, d);
  if (!disagreement) return;
  const lanes = disagreement.lower_rated_by.join(", ");
  const ratings = disagreement.reports.map((r) => `${r.lane ?? "operator"}: ${r.severity}${r.realism ? ` ${r.realism}` : ""}`).join("; ");
  throw new ToolError(`${f.id} is rated lower by ${lanes} (${ratings}): adopting it needs a note that answers ${lanes}`);
}

function everyVersionOfReportsMappedOnto(state, d) {
  return Object.values(state.lanes ?? {}).flatMap((l) => l.results ?? []).flatMap((result) => {
    const versions = [...(result.review_reconciliation_history ?? []), result.review_reconciliation].filter(Boolean);
    const mapped = new Set(versions.flatMap((version) => Object.values(version.resolutions ?? {}))
      .filter((resolution) => ["new", "duplicate"].includes(resolution.disposition) && G.defectOf(state, resolution.finding_id)?.id === d.id)
      .map((resolution) => resolution.local_id));
    return versions.flatMap((version) => [...(version.findings ?? []), ...(version.unmarked_findings ?? [])].filter((reported) => mapped.has(reported.local_id)));
  });
}

const earlierReportsMarked = (finding) => finding.every_report_marked ?? !finding.carried_ratings?.length;

function everyReportMarkedCoverage(state, d) {
  const members = state.findings.filter((m) => d.members.includes(m.id));
  const ledgerReports = members.flatMap((m) => [m, ...(m.independent_reports ?? []).filter((r) => !r.from_finding)]);
  return members.every(earlierReportsMarked) &&
    [...ledgerReports, ...everyVersionOfReportsMappedOnto(state, d)].every((r) => r?.coverage === true);
}

function keepsPlanAdoption(state, f, d) {
  const reportedSince = d.reports.some((r) => r.live && r.seq > f.adjudicated_seq);
  return adoptedOnPlanLine(state, f) && d.disposition === "ADOPTED" && !reportedSince && everyReportMarkedCoverage(state, d);
}

function receiptUnlessAdoptedByPlanLine(state, f, d, { evidence, rebaseline }) {
  if (!rebaseline && evidence === undefined && keepsPlanAdoption(state, f, d)) return null;
  try { return reviewRunEvidence(state, f.id, evidence, "verified"); }
  catch (err) {
    const plan = err instanceof ToolError && !rebaseline && isDeployedPlanReview(state) ? gatedPlan(state) : null;
    if (!plan) throw err;
    const lineCount = planLines(plan.text).length;
    const marked = everyReportMarkedCoverage(state, d);
    if (marked && citesPlanLine(evidence, [state.artifact_path], lineCount)) return null;
    throw new ToolError(`${err.message}${marked
      ? ` This finding is marked coverage: evidence that cites the plan as it stands now, plan:<line> (1 to ${lineCount}), or a runtime_obligation pin also adopts it.`
      : " A runtime_obligation pin also adopts it; a plan line does not, because the finding is not marked coverage."}`, err.nextAction);
  }
}

tools.adjudicate = {
  description:
    "Adjudicate a ledger finding: ADOPTED (fix it), ADJUDICATED-INVALID (reject), STALE (already answered empirically). On a runtime run a rejection needs a contradicted OrbStack receipt, or user_decision: the user's own ruling on a claim no runtime check can settle, quoted (never your own judgment; listed under escalated_rejections at the gate). Adjudication is immutable; re-adjudication requires force=true plus a reason (history kept). Adopting a CRITICAL/MAJOR needs evidence: an evidenced CONFIRM, a blind re-discovery, a repro on the finding, or `evidence` here (what you checked). Without it, cross-examine first (assign_task kind=attest): agreement between models is weak evidence. A merged finding resolves to the finding that carries it (resolved_from). cycle_fixed records a fix event: FIXED attestations and reviews count for it only when they come after it, and a report recorded after it reopens the finding, so record the fix first, then attest. A report recorded after an ADJUDICATED-INVALID or STALE adjudication makes the finding unadjudicated again: adjudicate it again (force=true with a note). Order on a runtime run (one with a deployment): first run_claim_check with claim=<finding_id> on the current review target (verdict verified for ADOPTED, contradicted for ADJUDICATED-INVALID or STALE), then adjudicate with evidence citing the returned full E- id; prose evidence is refused. A plan-pin runtime_obligation or user_decision replaces the receipt where those apply. In a plan review with a deployment, evidence that cites a line of the plan as it stands now (plan:<line>) also adopts a finding whose every report is marked coverage (its own, each merged finding's, each independent re-report's and each lane finding reconcile_review mapped onto it, in this run or in one it was carried from); landing its fix later (force, note, cycle_fixed) then needs no new evidence unless it was reported again. A plan line never rejects a finding, and never adopts one with an unmarked report.",
  schema: {
    type: "object",
    required: ["run_id", "finding_id", "disposition"],
    properties: {
      run_id: { type: "string" },
      finding_id: { type: "string" },
      runtime_obligation: { type: "string", description: "Future behavior only: pin ID in the current gated plan; binds a finding to mandatory build evidence." },
      disposition: { type: "string", enum: DISPOSITIONS },
      note: { type: "string" },
      evidence: { type: "string", description: "what shows the CRITICAL/MAJOR is real (a reproduction, the exact lines, a check you ran); required to adopt one with no evidenced corroboration" },
      cycle_fixed: { type: "integer", minimum: 1 },
      force: { type: "boolean" },
      rebaseline: { type: "boolean", description: "Runtime run, forced re-adjudication of an ADOPTED finding only: replace the receipt a FIXED attestation must replay with the verified receipt cited in `evidence` (on the current review target). Use when the adoption command prints its line only while the defect exists, so no fixed state could ever be shown; the new command should print the observed state in both outcomes." },
      user_decision: { type: "string", description: "ADJUDICATED-INVALID only: the user's ruling, quoted, for a claim no runtime check can settle (ambiguous wording, a design objection). Replaces the contradicted OrbStack receipt on a runtime run. Never your own judgment" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    if (!DISPOSITIONS.includes(params.disposition)) throw new ToolError(`disposition must be one of ${DISPOSITIONS.join(", ")}`);
    if (params.user_decision !== undefined) {
      requireString(params.user_decision, "user_decision");
      if (params.disposition !== "ADJUDICATED-INVALID") throw new ToolError("user_decision applies only to ADJUDICATED-INVALID (STALE is answered empirically; adopting needs no ruling)");
    }
    if (params.cycle_fixed !== undefined) requireInt(params.cycle_fixed, "cycle_fixed", { min: 1 });
    if (params.note != null && typeof params.note !== "string") throw new ToolError("note must be a non-empty string");
    const f = liveFinding(state, params.finding_id); // a merged finding resolves to the one that carries it
    const d = G.defectOf(state, f.id);
    if (params.disposition === "ADOPTED" && !params.note?.trim()) refuseUnansweredDisagreement(state, f, d);
    if (params.note != null) requireString(params.note, "note");
    if (params.evidence !== undefined) requireString(params.evidence, "evidence");
    if (params.rebaseline !== undefined && typeof params.rebaseline !== "boolean") throw new ToolError("rebaseline must be a boolean");
    if (params.rebaseline) {
      if (!state.runtime) throw new ToolError("rebaseline applies to a runtime run only");
      // d.disposition is the defect's: ADOPTED when a merged report was adopted even if this root never was, so the
      // forced-re-adjudication note check below may not run. Require the note here.
      if (params.disposition !== "ADOPTED" || d.disposition !== "ADOPTED" || params.force !== true || !params.note)
        throw new ToolError("rebaseline replaces the replay receipt of an ADOPTED finding: pass disposition ADOPTED, force=true, a note and the new verified receipt as evidence");
      if (params.runtime_obligation !== undefined) throw new ToolError("rebaseline and runtime_obligation are exclusive");
      // A finding bound to a live pin has no replay receipt: adjudication would keep the pin and skip receipt validation.
      if (f.runtime_obligation && planObligation(state, f.runtime_obligation))
        throw new ToolError(`rebaseline replaces a replay receipt; ${f.id} is bound to pin ${f.runtime_obligation}, which has none`);
      if (!Orb.runtimeAssertion(params.evidence)) throw new ToolError("rebaseline needs evidence citing a verified OrbStack receipt (E- id) on the current review target");
    }
    if (f.disposition && params.force !== true)
      throw new ToolError(`${f.id} already adjudicated ${f.disposition}; re-adjudication requires force=true plus a reason`);
    if (f.disposition && params.force === true && !params.note)
      throw new ToolError("forced re-adjudication requires a note explaining why");
    let adoptedByPlanLine = false;
    if (state.runtime && params.user_decision !== undefined) {
      if (params.runtime_obligation !== undefined) throw new ToolError("runtime_obligation applies only to ADOPTED");
      f.runtime_disposition = null;
      f.runtime_obligation = null;
    } else if (state.runtime) {
      if (params.runtime_obligation !== undefined && (params.disposition !== "ADOPTED" || !planObligation(state, params.runtime_obligation)))
        throw new ToolError(`runtime_obligation must name a pin in the current gated plan for proposed behavior. Valid pins: ${[...gatedPlanPins(state)].join(", ") || "none (check the gated plan revision)"}`);
      const obligation = params.runtime_obligation ?? f.runtime_obligation;
      if (params.disposition === "ADOPTED" && obligation && planObligation(state, obligation)) {
        f.runtime_obligation = obligation;
        f.runtime_disposition = null;
      } else {
        const existing = !params.rebaseline && params.disposition === "ADOPTED" && d.disposition === "ADOPTED" && !d.reported_again && runtimeStore.evidence(state.run_id, f.runtime_disposition);
        // 1.23.0: a re-adoption keeps its replay receipt; citing another receipt would leave adoption_evidence naming a
        // receipt the FIXED replay never uses. Say so instead of drifting silently.
        const cited = Orb.runtimeAssertion(params.evidence);
        if (existing && cited && cited !== existing.evidence_id)
          throw new ToolError(`${f.id}: its replay receipt stays ${existing.evidence_id}; cite that one, or pass rebaseline=true to replace it with ${cited}`);
        const receipt = existing || (params.disposition === "ADOPTED"
          ? receiptUnlessAdoptedByPlanLine(state, f, d, params)
          : reviewRunEvidence(state, f.id, params.evidence, "contradicted"));
        adoptedByPlanLine = !receipt;
        if (receipt && !existing && params.disposition === "ADOPTED" && state.reachability_rules && staticOnlyAdoption(state, d, receipt))
          throw new ToolError(`${f.id} is a ${d.severity ?? d.severity_reported} adopted on ${receipt.evidence_id} only, a static code check (inspect-only commands such as grep or sed): adopt it on a test run or on a call to the entry point as the stated caller that shows the wrong output, or rate it EDGE`);
        f.runtime_disposition = receipt?.evidence_id ?? null;
        f.runtime_obligation = null;
      }
    }
    if (adoptedByPlanLine) f.plan_adoption = true;
    else delete f.plan_adoption;
    // the defect's severity: the highest any report of it gave (a dismissed one: the highest reported)
    const mustFix = d.must_fix || (d.dismissed && d.reported_must_fix);
    if (params.disposition === "ADOPTED" && d.disposition !== "ADOPTED" && mustFix) {
      const c = findingConsensus(f, state);
      const evidenced = c.evidenced_confirms_by.length > 0 || c.independent_by.length > 0 || c.has_repro || params.evidence !== undefined || Boolean(f.runtime_obligation);
      if (!evidenced)
        throw new ToolError(
          `${f.id} is a ${d.severity ?? d.severity_reported} with no evidenced corroboration (no evidenced CONFIRM, blind re-discovery or repro): pass evidence (what you checked), or cross-examine it first with assign_task kind=attest`,
        );
    }
    if (state.review_contract_version === 1 && params.disposition === "ADOPTED" && f.claim?.scope_kind === "new_scope" && !f.scope_approval) throw new ToolError("new scope requires approve_review_scope before adoption");
    if (params.evidence !== undefined) f.adoption_evidence = params.evidence;
    if (f.disposition) {
      f.adjudication_history.push({
        ts: nowIso(),
        disposition: f.disposition,
        note: f.disposition_note,
        cycle_fixed: f.cycle_fixed,
        ...(f.user_decision ? { user_decision: f.user_decision } : {}),
      });
    }
    // A ruling answers this adjudication only: any later one (a re-report forces it) needs its own receipt or ruling.
    if (params.user_decision !== undefined) f.user_decision = { text: params.user_decision, at: nowIso() };
    else delete f.user_decision;
    // every adjudication resets cycle_fixed unless explicitly (re)supplied — ADJUDICATED-INVALID must not look fixed.
    // It is an event in the ledger order: it answers the reports on record now (a later report re-opens a dismissed
    // defect), and a cycle_fixed is a fix event (a later report says that fix did not hold).
    G.recordAdjudication(state, f, params.disposition, params.cycle_fixed !== undefined ? params.cycle_fixed : null);
    f.disposition_note = params.note ?? null;
    pushEvent(state, `adjudicate ${f.id} -> ${f.disposition}${f.id !== params.finding_id ? ` (via ${params.finding_id}, merged into it)` : ""}`);
    saveRun(state);
    return f.id !== params.finding_id ? { ...f, resolved_from: params.finding_id } : f;
  },
};

// The operator's acceptance of a landed fix. It stands in for a lane's FIXED attestation where no receipt can
// be shown for the gated head: a fix that landed and was verified in an earlier cycle, carried into this one. It
// records the operator's words on the finding as an attestation of lane `operator`, and nothing else: no receipt, no
// lane's verdict. It answers the fix on record now; a report recorded later reopens the defect as for any fix.
tools.accept_fix = {
  description:
    "Record the operator's acceptance of a landed fix in place of a FIXED attestation: for an ADOPTED finding whose fix landed and was verified in an earlier cycle, where no finding-check receipt can be shown for the gated head. Requires `operator_decision`: the operator's ruling, quoted. The finding then reads as resolved by `gate_status` (listed as accepted on the operator's ruling, never as a lane's verdict or a receipt); a report recorded after it reopens the defect. Refused when the finding is not ADOPTED, when no fix landed, or when it was reported again after the fix.",
  schema: {
    type: "object",
    required: ["run_id", "finding_id", "operator_decision"],
    properties: {
      run_id: { type: "string" },
      finding_id: { type: "string" },
      operator_decision: { type: "string", description: "the operator's ruling, quoted, accepting the landed fix without a receipt on the gated head" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    requireString(params.operator_decision, "operator_decision");
    const f = liveFinding(state, params.finding_id);
    const d = G.defectOf(state, f.id);
    if (d.disposition !== "ADOPTED") throw new ToolError(`${f.id} is ${d.disposition ?? "unadjudicated"}: only an ADOPTED finding's fix can be accepted (adjudicate it first)`);
    if (!d.fix_landed) {
      throw new ToolError(d.rereported.length
        ? `${f.id} was reported again after its fix (${d.rereported.map((r) => r.lane ?? "operator").join(", ")}): land a new fix before accepting it`
        : `${f.id} has no landed fix: nothing to accept (cycle_fixed is unset)`);
    }
    const att = G.recordAttestation(state, f, {
      lane: G.OPERATOR_LANE,
      claim_sha256: f.claim_sha256 ?? null,
      stance: "FIXED",
      evidence: `Operator ruling: ${params.operator_decision}`,
      snapshot: gatedSnapshot(state),
      grade: "operator",
      cycle: state.cycle,
    });
    pushEvent(state, `accept_fix ${f.id} on the operator's ruling (cycle ${state.cycle})`);
    saveRun(state);
    return {
      finding_id: f.id,
      disposition: f.disposition,
      fix_cycle: d.fix?.cycle ?? null,
      fix_landed_in: d.fix ? (d.fix.cycle < 1 ? d.root.carried_from ?? "an earlier run" : `cycle ${d.fix.cycle}`) : null,
      accepted_in_cycle: state.cycle,
      accepted_on_snapshot: att.snapshot,
      operator_decision: params.operator_decision,
      resolved: G.defectOf(state, f.id).resolved,
      note: "accepted on the operator's ruling: no lane attested FIXED and no receipt was taken for this cycle. A report recorded later reopens the finding.",
    };
  },
};

tools.gate_status = {
  description:
    "Evaluate and timestamp the approval gate for the current cycle. gate_rule=consensus: all voting lanes final, every CRITICAL/MAJOR adjudicated, ADOPTED ones fixed and attested FIXED by a non-author lane (declared verdicts = calibration warnings); a CRITICAL fixed this cycle must be attested on the gated revision (`snapshot`); a cycle that adopted new CRITICAL/MAJOR holds until a confirmation cycle reviews the fixed revision blind (carried findings never count as new). Each decision is taken per defect, over every report of it whatever path the report took (its own finding, a duplicate_of re-report, a finding merged by link_duplicate in either direction, a carried one): its severity is the highest any report gave it; a report recorded after its fix says the fix did not hold (not fixed until a new fix lands and is attested; new again in that cycle); a report recorded after it was adjudicated INVALID/STALE makes it unadjudicated again. A fix is confirmed only by a returned review of a voting lane that was pointed at a revision declared after the fix: a diff-scoped cycle's lanes at the cycle's diff (declared by next_cycle, or by gate_status snapshot + artifact_path while no lane of the cycle is out), any other review at the artifact as the lane was dispatched. A fix without one holds the gate — the reason reads `N fix(es) not covered by a review of the gated revision (F-...)`, the findings are listed under unconfirmed_must_fix — whatever the order of the calls; the cure is next_cycle (runs created with convergence_check=false skip both confirmation rules). confirmation_scope=diff: in a diff-scoped cycle an outside_diff MAJOR that is fixed and attested FIXED by a non-author lane does not hold and needs no confirming review — it is listed under late_findings for the rest of the run (list them at approval); a CRITICAL or an in_diff must-fix (any in_diff report of it counts) still holds. gate_rule=verdict (legacy): >=2/3 SHIP among voting lanes (dead shrink the denominator; attack lanes never vote). Combo: attack-lane must-fixes need ADOPTED/ADJUDICATED-INVALID. Execute only when OPEN on an open run.",
  schema: {
    type: "object",
    required: ["run_id"],
    properties: {
      run_id: { type: "string" },
      snapshot: {
        type: "string",
        description: "the revision being gated (plan review: the plan's hash now; default: the cycle's snapshot). Recorded for the cycle; later attestations default to it",
      },
      artifact_path: {
        type: "string",
        description: "the file the snapshot names (the plan): sha256 checked against snapshot, copy kept (next_cycle without a snapshot reviews this revision). Required when a confirmation_scope=diff run records a new gated revision. In cycle 2+ before any review lane of the cycle is dispatched (the propose strategy applies its fixes first), the new revision also becomes the cycle's plan diff target: the result carries the new plan_diff_cmd and refreshed prompt_skeletons for the discover prompt. The same revision recorded again after a later fix declares the diff again, so it covers that fix. In a propose cycle of a diff-scoped run this call (snapshot + artifact_path, after the proposals are applied) comes before the proposals are attested and before any review lane (next_action asks for it; assign_task refuses review lanes until it is recorded); once a lane is out the diff no longer moves and the gate holds those fixes for the next cycle",
      },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    if (params.artifact_path !== undefined && params.snapshot === undefined) throw new ToolError("artifact_path needs snapshot (that file's sha256)");
    let retargeted = null;
    if (params.snapshot !== undefined) {
      requireString(params.snapshot, "snapshot", { max: 300 });
      requireOpen(state);
      const changed = state.gated_snapshots[String(state.cycle)] !== params.snapshot;
      if (changed && state.confirmation_scope === "diff" && params.artifact_path === undefined)
        throw new ToolError("this run scopes confirmation cycles to the plan diff (confirmation_scope=diff): pass artifact_path (the plan file) with the new snapshot, so the tracker keeps a copy to diff");
      const stored = params.artifact_path !== undefined ? storeSnapshot(state.base_dir, params.snapshot, params.artifact_path) : null;
      const moved = stored && state.artifact_path !== stored.artifact_path;
      if (changed) {
        state.gated_snapshots[String(state.cycle)] = params.snapshot;
        pushEvent(state, `gated revision for cycle ${state.cycle}: ${params.snapshot}`);
      }
      if (stored) state.artifact_path = stored.artifact_path;
      // A hash-checked revision recorded before any review lane of the cycle is out is what the lanes will read: the
      // cycle's diff and review target move to it (the propose strategy applies its fixes first; next_action asks for
      // this call). Whether a fix was reviewed is decided by the gate from the event order, not by this call.
      if (stored) retargeted = retargetCycleDiff(state);
      markGoneCitations(state);
      if (changed || moved || retargeted) saveRun(state);
    }
    const g = computeGate(state);
    if (state.status === "open") {
      const last = state.gate_evaluations[state.gate_evaluations.length - 1];
      const identical =
        last &&
        last.cycle === state.cycle &&
        last.gate === g.gate &&
        JSON.stringify(last.reasons) === JSON.stringify(g.reasons) &&
        JSON.stringify(last.warnings ?? []) === JSON.stringify(g.warnings);
      if (!identical) {
        state.gate_evaluations.push({
          ts: nowIso(),
          cycle: state.cycle,
          gate: g.gate,
          gate_rule: g.gate_rule,
          ship: g.voting.ship,
          denominator: g.voting.denominator,
          reasons: g.reasons,
          warnings: g.warnings,
        });
        if (state.gate_evaluations.length > 100) state.gate_evaluations.splice(0, state.gate_evaluations.length - 100);
        pushEvent(state, `gate evaluated: ${g.gate} (cycle ${state.cycle})`);
        saveRun(state);
      }
    } else {
      if (state.gate_at_close) g.gate_at_close = state.gate_at_close;
      g.warnings.push("run is closed — evaluation is informational only, not an execution authorization");
    }
    // the cycle's review lanes are not out yet: they review this revision, so their diff command moved with it
    if (retargeted) {
      g.plan_diff_cmd = retargeted.cmd;
      Object.assign(g, skeletonsEntry(state, cycleSkeletons(state))); // the discover skeleton carries the new diff command
    }
    return g;
  },
};

// ---------- next_action: the run's next steps, derived from state (no prose to interpret) ----------
// Every step is a tool call (or an edit the orchestrator makes, then a tool call). Steps in `now` are
// independent and can run in parallel; `waiting` lists background work whose completion triggers the
// named record call. The orchestrator executes these; it does not decide the flow itself.
function nextActions(state) {
  const res = nextActionsCore(state);
  let source;
  let receipts;
  const planMemo = {};
  const choices = (claim, verdicts) => {
    if (!source) {
      try {
        source = reviewCurrentSource(state);
        receipts = runtimeStore.receipts(state.run_id, source.target, source.source);
      } catch (err) { source = { error: err.message }; }
    }
    if (source.error) return [{ blocked: source.error }];
    return verdicts.map((verdict) => {
      const existing = receipts.findLast((receipt) => receipt.claim === claim && receipt.outcome === verdict);
      return existing ? { verdict, claim, evidence: existing.evidence_id }
        : { verdict, claim, before: reviewEvidenceAction(state, source.target, claim, verdict) };
    });
  };
  for (const action of res.now) {
    if (state.runtime && action.tool === "adjudicate") {
      action.runtime_evidence = choices(action.args.finding_id, ["verified", "contradicted"]);
      action.runtime_obligation_pins = [...(planMemo.pins ??= gatedPlanPins(state))];
      action.needs = "For an existing behavior, resolve the applicable runtime_evidence entry before adjudication. For a proposed behavior, bind a pin in the gated plan.";
      if (deployedReviewPlan(state, planMemo) && everyReportMarkedCoverage(state, G.defectOf(state, action.args.finding_id)))
        action.needs += " This finding is marked coverage: evidence that cites a line of the plan as it stands now, plan:<line>, also adopts it, with no receipt.";
    }
    if (state.runtime && action.tool === "assign_task" && action.args.kind === "attest") {
      const judgedOnPlan = (action.args.finding_ids ?? []).filter((id) => {
        const defect = G.defectOf(state, id);
        return defect?.disposition === "ADOPTED" && defect.fix_landed && !planObligation(state, defect.root.runtime_obligation, planMemo) && deployedReviewPlan(state, planMemo);
      });
      action.runtime_evidence = (action.args.finding_ids ?? []).flatMap((id) => {
        const defect = G.defectOf(state, id);
        if (!defect || judgedOnPlan.includes(id) || (defect.fix_landed && planObligation(state, defect.root.runtime_obligation, planMemo))) return [];
        if (state.skeleton_stage === "pr" && !defect.fix_landed) return [];
        const verdicts = defect.fix_landed ? ["contradicted", "verified"] : ["verified", "contradicted"];
        return [{ finding_id: id, choices: choices(id, verdicts) }];
      });
      const pinned = (action.args.finding_ids ?? []).flatMap((id) => {
        const defect = G.defectOf(state, id);
        return defect?.disposition === "ADOPTED" && planObligation(state, defect.root.runtime_obligation, planMemo) ? [`${id} (${defect.root.runtime_obligation})`] : [];
      });
      const guidance = [];
      if (pinned.length) guidance.push(
        `Bound to a pin of the plan: ${pinned.join(", ")}; no receipt is needed or possible, because the plan is not in the container, so read the plan as it stands now and cite its lines in every verdict, as plan:<line>.`);
      if (judgedOnPlan.length) guidance.push(
        `Fixes with no pin: ${judgedOnPlan.join(", ")}; no receipt is needed, so read the plan as it stands now and cite its lines in every verdict, as plan:<line>. Cite the lines that hold the fix: a FIXED counts only while those lines stand.`);
      if (action.runtime_evidence.length) guidance.push(
        (pinned.length || judgedOnPlan.length ? `For ${action.runtime_evidence.map((entry) => entry.finding_id).join(", ")}: ` : "") +
        "Before recording an attestation, use a current receipt for the chosen stance. FIXED needs a contradicted replay of the baseline assertion or the build's verified finding-check receipt.");
      if (guidance.length) action.evidence_guidance = guidance.join(" ");
    }
    if (action.tool === "reconcile_review") {
      const { lane } = action.args;
      const reconciliation = latestCycleResult(state.lanes[lane], state.cycle)?.review_reconciliation;
      const pending = reconciliation?.findings?.filter((finding) => !Object.hasOwn(reconciliation.resolutions ?? {}, finding.local_id)) ?? [];
      action.needs = "Give each finding a disposition and nonempty evidence. Keep NOTE out of the ledger. Preserve stakes findings and reviewed-diff scope. EXPECTED findings require callers and source-located preconditions.";
      if (state.runtime) action.runtime_evidence = pending.map((finding) => ({
        local_id: finding.local_id,
        choices: choices(`${lane}/${finding.local_id}`, ["contradicted", "verified"]),
      }));
    }
    if (action.tool !== "assign_task" || (action.args.kind ?? "review") !== "review") continue;
    const name = action.args.lane;
    const lane = state.lanes[name];
    if (!lane) continue;
    action.prompt_skeleton = skeletonFor(state, lane.role, lane.lens, name);
    action.needs += " Alternatively, pass prompt_values for the current skeleton placeholders (the tracker fills LEDGER).";
  }
  // Total by construction: while the run is open and the gate is not OPEN there is always a step to take or a
  // task to wait for. Whatever the phases above could not turn into a step ends here, with what blocks the gate.
  if (state.status === "open" && !res.now.length && !res.waiting.length) {
    const g = computeGate(state);
    if (g.gate !== "OPEN") {
      res.now.push(...lastResort(state, g));
      res.last_resort = true;
      res.gate ??= { gate: g.gate, reasons: g.reasons, warnings: g.warnings };
    }
  }
  return res;
}

// The last-resort steps: what blocks the gate and the call that unblocks it. Findings that need a decision or a
// fix get that step; anything else needs another review cycle, or at the cap the run closes with the residue.
function lastResort(state, g) {
  const run = state.run_id;
  const h = G.gateHolds(state);
  const blocked = `gate ${g.gate} and no other step applies: ${g.reasons.join("; ").slice(0, 400)}`;
  const steps = [];
  for (const d of h.unadjudicated)
    steps.push({ tool: "adjudicate", args: { run_id: run, finding_id: d.id, ...(d.root.disposition ? { force: true } : {}) }, why: `${blocked} — decide ${d.id} (ADOPTED needs evidence for a CRITICAL/MAJOR; ADJUDICATED-INVALID if refuted)${d.root.disposition ? "; it was adjudicated before and reported again, so pass a note" : ""}` });
  if (g.gate !== "N/A")
    for (const d of h.not_fixed)
      steps.push({ edit: `fix ${d.id} in the artifact in-session (${blocked})`, then: { tool: "adjudicate", args: { run_id: run, finding_id: d.id, disposition: "ADOPTED", force: true, cycle_fixed: state.cycle, note: "fix landed" } } });
  if (steps.length) return steps;
  const cap = capInfo(state);
  if (cap.n < state.cycle_cap)
    return [{ tool: "next_cycle", args: { run_id: run }, why: `${blocked} — another cycle re-opens the review lanes on the current revision`, needs: state.confirmation_scope === "diff" ? "snapshot = the plan's sha256 now, artifact_path = the plan file (the cycle reviews the diff)" : "snapshot = the artifact revision the next cycle reviews" }];
  const residue = [...new Set([...(g.unresolved_must_fix ?? []), ...(g.unadjudicated_must_fix ?? []), ...(g.unconfirmed_must_fix ?? [])])];
  return [{ tool: "close_run", args: { run_id: run, reason: `cycle cap ${state.cycle_cap} reached, gate ${g.gate}; residue: ${residue.join(", ") || g.reasons.join("; ").slice(0, 200)}` }, why: `${blocked} — no further cycle: the run closes with the residue` }];
}

function nextActionsCore(state) {
  const now = [];
  const waiting = [];
  const run = state.run_id;
  if (state.status !== "open") return { phase: "closed", now, waiting, gate: null };
  const cycle = state.cycle;
  const unreconciled = G.reviewIssues(state);
  if (unreconciled.length) return { phase: "reconcile", now: [...new Map(unreconciled.map((r) => [r.lane, { tool: "reconcile_review", args: { run_id: run, lane: r.lane, attempt_id: r.attempt_id }, needs: "review_result for malformed output; resolutions mapping every local finding to ledger/rejection/defer evidence", why: r.reason }])).values()], waiting, gate: null };
  // every step below is derived from the defect view (gate-model.mjs), never from a raw finding
  const defects = defectsInScope(state);
  const adopted = defects.filter((d) => d.must_fix && d.disposition === "ADOPTED");
  const activeLanes = Object.entries(state.lanes).filter(([, l]) => !l.replaced_by && !latestCycleResult(l, cycle)?.sat_out);
  const usable = (n) => !state.lanes[n].replaced_by;
  const reportersOf = (d) => new Set(d.reports.map((r) => r.lane).filter(Boolean));
  const lanesOf = (reports) => [...new Set(reports.map((r) => r.lane ?? "operator"))].join("+");
  const fixedStep = (d) => ({ tool: "adjudicate", args: { run_id: run, finding_id: d.id, disposition: "ADOPTED", force: true, cycle_fixed: cycle, note: "fix landed" } });
  const strategy = state.cycle_strategy?.[String(cycle)] ?? "review";
  // one attestation per lane per finding per cycle: prefer a lane that has not attested it this cycle; when only
  // such lanes are left, the record call replaces the earlier attestation (force), or the step could never land
  const attestedNow = (id, n) => Boolean(G.liveRoot(state.findings, id)?.attestations.some((a) => a.lane === n && a.cycle === cycle));
  const pickAttester = (d, lanes) => lanes.find((n) => !attestedNow(d.id, n)) ?? lanes[0];
  // every lane authored a proposed fix for the defect (merged findings bring their proposers): only a lane that
  // authored none can attest it, so the step that unblocks it is a new lane
  const noAttester = [];
  const addAttester = () =>
    noAttester.length &&
    now.push({
      tool: "add_lane",
      args: { run_id: run, role: "verify" },
      why: `every lane of the run authored a proposed fix for ${noAttester.map((d) => d.id).join(", ")}: a lane that authored none must attest it FIXED (self-preference guard)`,
      needs: "lane = a lane id not in the run yet (<cli> or <cli>-<tag>); next_action then gives it the attestation",
    });

  // 1. aux tasks in flight -> wait for them
  for (const [n, l] of Object.entries(state.lanes))
    for (const t of l.aux_tasks)
      waiting.push({ lane: n, task_id: t.id, kind: t.kind, then: { tool: "record_result", args: { run_id: run, lane: n, kind: t.kind, task_id: t.id, ...(t.kind === "attest" && t.finding_ids.some((id) => attestedNow(id, n)) ? { force: true } : {}) } } });

  // 2. propose strategy: expert-authored fixes, applied and attested BEFORE the narrow review runs on them
  if (strategy === "propose") {
    const gateNeeded = proposalGateNeeded(state);
    const inFlight = new Set(Object.values(state.lanes).flatMap((l) => l.aux_tasks.flatMap((t) => t.finding_ids.map((id) => G.liveRoot(state.findings, id)?.id))));
    const pending = adopted.filter((d) => !d.resolved);
    const attestBy = new Map();
    for (const d of pending.filter((x) => !inFlight.has(x.id))) {
      const f = d.root;
      const prop = f.proposal;
      // applied = a fix event later than the proposal (state from before proposals were stamped: fixed this cycle)
      const applied = Boolean(prop && d.fix && (Number.isFinite(prop.seq) ? d.fix.seq > prop.seq : d.fix.cycle === cycle));
      if (d.fix_landed && !d.fix_attestation && (!prop || applied)) {
        // a landed fix waiting for its FIXED attestation; this cycle's applied proposals wait for the recorded revision
        if (d.fix.cycle === cycle && gateNeeded) continue;
        const by = pickAttester(d, Object.keys(state.lanes).filter((n) => usable(n) && !d.authors.includes(n) && n !== prop?.lane));
        if (by) attestBy.set(by, [...(attestBy.get(by) ?? []), d.id]);
        else noAttester.push(d);
      } else if (prop && !applied) {
        now.push({ edit: `apply ${prop.lane}'s proposal for ${d.id} (${prop.output_file})`, then: { tool: "adjudicate", args: { run_id: run, finding_id: d.id, disposition: "ADOPTED", force: true, cycle_fixed: cycle, note: "proposal applied" } } });
      } else if (!prop && !f.proposed_by) {
        const reporters = reportersOf(d);
        const by = activeLanes.find(([n]) => !reporters.has(n))?.[0] ?? Object.keys(state.lanes).find((n) => usable(n) && !reporters.has(n));
        if (by) now.push({ tool: "assign_task", args: { run_id: run, lane: by, kind: "propose", finding_ids: [d.id] }, why: `propose strategy: an expert-authored fix for ${d.id} by a lane that did not report it`, needs: "prompt_file: the finding, the artifact, and the ask for a patch" });
        else now.push({ edit: `fix ${d.id} in the artifact in-session (every lane reported it: no lane left to propose a fix)`, then: fixedStep(d) });
      } else {
        // the proposal came back empty, or its fix did not hold (reported again, or attested PARTIAL/NOT-FIXED): no
        // second proposal round, the fix is authored in-session and attested like any other
        const why = !prop
          ? `${f.proposed_by}'s proposal came back empty`
          : d.rereported.length
            ? `reported again by ${lanesOf(d.rereported)} after the applied proposal`
            : `the applied proposal was attested ${d.fix_attestation?.stance ?? "not FIXED"} by ${d.fix_attestation?.lane ?? "another lane"}`;
        now.push({ edit: `fix ${d.id} in the artifact in-session (${why})`, then: fixedStep(d) });
      }
    }
    for (const [lane, ids] of attestBy) now.push({ tool: "assign_task", args: { run_id: run, lane, kind: "attest", finding_ids: ids }, why: "FIXED attestation of the applied proposals by a lane that did not propose them" });
    addAttester();
    // Diff run: once every proposal is applied (nothing left to assign, apply or wait for), the revision they produced
    // is recorded, hash-checked, BEFORE the attestations and the review lanes: the narrow review diffs that revision.
    if (gateNeeded && !now.length && !waiting.length)
      now.push({
        tool: "gate_status",
        args: { run_id: run, artifact_path: state.artifact_path ?? null },
        why: `propose strategy: ${appliedProposals(state).join(", ")} applied in the plan — record that revision so the narrow review diffs it (the cycle's plan diff moves to it; without this the discover lane reviews the revision from before the proposals)`,
        needs: "snapshot = shasum -a 256 of artifact_path now, after the last proposal was applied (hash-checked; refused if it does not match). The result carries plan_diff_cmd and refreshed prompt_skeletons: write the discover lane's prompt from those",
      });
    if (pending.length || gateNeeded) return { phase: "propose", strategy, now, waiting, gate: null };
  }

  // 3. review lanes this cycle
  for (const [n, l] of activeLanes) {
    const r = latestCycleResult(l, cycle);
    const attempts = l.results.filter((x) => x.cycle === cycle).length;
    if (l.status === "unassigned")
      now.push({
        tool: "assign_task",
        args: { run_id: run, lane: n },
        why: `${l.role}${l.lens ? ` (${l.lens})` : ""} review for cycle ${cycle}${cycleDiff(state) && l.role === "discover" ? " (scoped to the plan diff)" : ""}`,
        needs: `prompt_file written from the lane's prompt_skeleton for this cycle (create_run in cycle 1, next_cycle's prompt_skeletons later, or gate_status's after a propose cycle's proposals moved the diff; add_lane / failover output), every {{PLACEHOLDER}} filled${
          l.role === "verify" ? (l.model && state.skeleton_stage === "ralplan" && state.require_skeleton ? " except {{LEDGER}}, which the tracker fills" : " ({{LEDGER}} = ledger_text)") : ""
        }${cycleDiff(state) && l.role === "discover" ? "; keep the scope section with the plan diff command" : ""}; then launch the returned command as a background task`,
      });
    else if (l.status === "assigned") waiting.push({ lane: n, kind: "review", then: { tool: "record_result", args: { run_id: run, lane: n } } });
    else if ((l.status === "dead" || l.status === "violated") && !r?.abandoned) {
      if (attempts < 2) now.push({ tool: "assign_task", args: { run_id: run, lane: n }, why: `re-run once after ${l.status}${l.backup ? `; a second failure hands the lens to ${l.backup.lane}` : ""}`, needs: "a fresh prompt_file" });
      else now.push({ tool: "abandon_lane", args: { run_id: run, lane: n, note: "failed twice, no backup declared" }, why: "no backup lane: the lens moves in-session (the gate will list it as not independent)" });
    }
  }
  const reviewPending = activeLanes.some(([, l]) => l.status === "unassigned" || l.status === "assigned" || ((l.status === "dead" || l.status === "violated") && !latestCycleResult(l, cycle)?.abandoned));
  if (reviewPending || waiting.length) return { phase: "review", strategy, now, waiting, gate: null };

  // 4. adjudication: consensus first, then cross-examination for what consensus left open
  const unadj = defects.filter((d) => d.disposition === null && !d.capped_reason);
  if (unadj.length) {
    if (state.runtime) {
      for (const d of unadj) now.push({
        tool: "adjudicate",
        args: { run_id: run, finding_id: d.id, ...(d.root.disposition ? { force: true } : {}) },
        why: `${d.id}: settle using a demonstrated local claim or bind proposed behavior to a plan pin`,
        needs: "Use start_deployment and run_claim_check for an existing behavior. Pass its evidence receipt, or runtime_obligation for a proposed behavior.",
      });
      return { phase: "adjudicate", strategy, now, waiting, gate: null };
    }
    // exactly what apply_consensus settles (default thresholds); anything else must not be sent there again
    const settles = (d) => {
      const c = findingConsensus(d.root, state);
      if (d.must_fix && c.lower_rated_by?.length) return null;
      if (d.must_fix && c.has_repro) return c.refuted_by.length === 0 ? "adopt" : null;
      if (c.contested) return null;
      if (c.independent_by.length) return "adopt";
      if (d.must_fix ? c.evidenced_confirms_by.length : c.confirmed_by.length) return "adopt";
      // refutations on record predate a report that came after the last adjudication: they do not answer it
      return !d.reported_again && c.refuted_by.length >= 2 ? "invalidate" : null;
    };
    // apply_consensus never adopts unapproved new scope: such a finding needs the scope decision first
    const scopeBlocked = unadj.filter((d) => state.review_contract_version === 1 && d.root.claim?.scope_kind === "new_scope" && !d.root.scope_approval && settles(d) === "adopt");
    for (const d of scopeBlocked)
      now.push({ tool: "approve_review_scope", args: { run_id: run, finding_id: d.id }, why: `${d.id} is corroborated but proposes new scope: record the operator's decision to take it into scope (evidence = that decision) before consensus can adopt it, or adjudicate it ADJUDICATED-INVALID if the scope is declined`, needs: "the operator's explicit scope decision" });
    const resolvable = unadj.filter((d) => settles(d) !== null && !scopeBlocked.includes(d));
    if (resolvable.length) now.push({ tool: "apply_consensus", args: { run_id: run }, why: `${resolvable.length} finding(s) have enough corroboration to settle` });
    const byLane = new Map();
    for (const d of unadj.filter((x) => !resolvable.includes(x) && !scopeBlocked.includes(x))) {
      const f = d.root;
      const attested = new Set(f.attestations.filter((a) => a.cycle === cycle).map((a) => a.lane));
      const lane = activeLanes.find(([n]) => n !== f.lane && !attested.has(n))?.[0];
      if (lane) byLane.set(lane, [...(byLane.get(lane) ?? []), d.id]);
      else
        now.push({
          tool: "adjudicate",
          args: { run_id: run, finding_id: d.id, ...(f.disposition ? { force: true } : {}) },
          why: `every other lane has examined it: decide (ADOPTED needs evidence for a CRITICAL/MAJOR; ADJUDICATED-INVALID if refuted)${d.reported_again ? `; it was adjudicated ${f.disposition} and then reported again, so adjudicate again with a note` : ""}`,
        });
    }
    for (const [lane, ids] of byLane) now.push({ tool: "assign_task", args: { run_id: run, lane, kind: "attest", finding_ids: ids }, why: "cross-examine: agreement between models is weak evidence; ask for CONFIRM/REFUTE with evidence", needs: "nothing more: the tracker renders the attest prompt from finding_ids (or pass prompt_file with the ATTEST output contract)" });
    return { phase: "adjudicate", strategy, now, waiting, gate: null };
  }

  // 5. fixes: land them, then a FIXED attestation by a lane that did not author the fix
  const g = computeGate(state);
  const gated = gatedSnapshot(state);
  if (state.gate_for) {
    // spec-ralph's gate: the next waves fix what this cycle adopted (record_wave_gate turns it into tasks).
    // Only carried findings (landed by an earlier wave, adjudicated with this cycle) are attested here.
    const carriedBy = new Map();
    for (const d of adopted.filter((x) => x.fix && x.fix.cycle === cycle && !x.resolved)) {
      const lane = Object.keys(state.lanes).find((n) => n !== d.root.lane && !d.authors.includes(n) && usable(n));
      if (lane) carriedBy.set(lane, [...(carriedBy.get(lane) ?? []), d.id]);
    }
    for (const [lane, ids] of carriedBy) now.push({ tool: "assign_task", args: { run_id: run, lane, kind: "attest", finding_ids: ids }, why: "carried finding: a lane other than the reporter attests the landed fix on the merged head", needs: "cwd = the merge worktree" });
    if (now.length) return { phase: "fix", strategy, now, waiting, gate: { gate: g.gate, reasons: g.reasons } };
    return { phase: "handoff", strategy, now: [{ tool: "record_wave_gate", args: { run_id: state.gate_for }, why: `the wave's gate is ${g.gate}: record it on the implementation run (ADOPTED findings become tasks for the next wave)` }], waiting, gate: { gate: g.gate, reasons: g.reasons, warnings: g.warnings } };
  }
  // no fix landed, or a report came after it (the fix did not hold): fix (again), then record it
  for (const d of adopted.filter((x) => !x.fix_landed)) {
    const f = d.root;
    const again = d.fix ? ` again (reported again by ${lanesOf(d.rereported)} after the ${d.fix.cycle < 1 ? "carried" : `c${d.fix.cycle}`} fix)` : "";
    now.push({ edit: `fix ${d.id} in the artifact${again}${f.fix ? ` (suggested: ${String(f.fix).slice(0, 160)})` : ""}`, then: fixedStep(d) });
  }
  const attestBy = new Map();
  // advisory runs have no gate: a revised plan needs no FIXED attestation, the next attack round reviews it
  for (const d of state.mode === "advisory" ? [] : adopted.filter((x) => x.fix_landed)) {
    const att = d.fix_attestation;
    const stale = d.resolved && d.fix.cycle === cycle && gated && (att.snapshot ?? null) !== gated && d.severity === "CRITICAL";
    if (d.resolved && !stale) continue;
    if (att && att.stance !== "FIXED") {
      // attested PARTIAL / NOT-FIXED: another attestation of the same fix changes nothing, the fix does
      now.push({ edit: `fix ${d.id} again in the artifact: ${att.lane} attested the c${d.fix.cycle} fix ${att.stance}${att.evidence ? ` (${String(att.evidence).slice(0, 160)})` : ""}`, then: fixedStep(d) });
      continue;
    }
    const lane = pickAttester(d, activeLanes.map(([n]) => n).filter((n) => !d.authors.includes(n)));
    if (lane) attestBy.set(lane, [...(attestBy.get(lane) ?? []), d.id]);
    else noAttester.push(d);
  }
  for (const [lane, ids] of attestBy) now.push({ tool: "assign_task", args: { run_id: run, lane, kind: "attest", finding_ids: ids }, why: `FIXED/PARTIAL/NOT-FIXED attestation on the gated revision${gated ? ` (${gated})` : ""} by a lane that did not author the fix` });
  addAttester();
  if (now.length) return { phase: "fix", strategy, now, waiting, gate: { gate: g.gate, reasons: g.reasons } };

  // 6. the gate
  const cap = capInfo(state);
  if (g.gate === "N/A") {
    // advisory: no gate; another attack round while a cycle still adopts must-fixes and the cap allows
    const fresh = adopted.filter((d) => d.new_in(cycle)).map((d) => d.id);
    if (fresh.length && cap.n < state.cycle_cap)
      return { phase: "gate", strategy, now: [{ tool: "next_cycle", args: { run_id: run }, why: `advisory: cycle ${cycle} adopted ${fresh.join(", ")}; attack the revised plan again`, needs: "snapshot = the revised plan's hash" }], waiting, gate: { gate: g.gate, reasons: g.reasons } };
    return { phase: "gate", strategy, now: [{ tool: "close_run", args: { run_id: run, reason: fresh.length ? `advisory: cap reached; unreviewed residue: ${fresh.join(", ")}` : `advisory: cycle ${cycle} adopted no CRITICAL/MAJOR` } }], waiting, gate: { gate: g.gate, reasons: g.reasons } };
  }
  const lateIds = new Set(g.late_findings.map((f) => f.id));
  if (g.gate === "OPEN") {
    const late = g.late_findings.length ? `; late findings (outside the reviewed diff, fixed and attested FIXED): ${g.late_findings.map((f) => `${f.id} ${f.severity} ${f.title}`).join("; ")}` : "";
    return { phase: "gate", strategy, now: [{ tool: "close_run", args: { run_id: run, reason: `gate OPEN at cycle ${cycle}${late}`, ...(state.artifact_path && gatedSnapshot(state) ? { expected_snapshot: gatedSnapshot(state), expected_gate: g.gate } : {}) }, why: `gate OPEN: finalize the reviewed revision before writing approval metadata${late ? "; list the late findings at approval" : ""}` }], waiting, gate: { gate: g.gate, reasons: g.reasons, warnings: g.warnings, late_findings: g.late_findings } };
  }
  if (cap.n < state.cycle_cap)
    return { phase: "gate", strategy, now: [{ tool: "next_cycle", args: { run_id: run }, why: `gate HELD (${g.reasons.join("; ").slice(0, 300)}): another cycle reviews the fixed revision`, needs: state.confirmation_scope === "diff" ? "snapshot = the plan's sha256 now, artifact_path = the plan file (the cycle reviews the diff)" : "snapshot = the artifact revision the next cycle reviews" }], waiting, gate: { gate: g.gate, reasons: g.reasons, warnings: g.warnings } };
  const residue = [...new Set([...g.unresolved_must_fix, ...g.unadjudicated_must_fix, ...(g.new_must_fix_this_cycle ?? []).filter((id) => !lateIds.has(id)), ...(g.unconfirmed_must_fix ?? [])])];
  return {
    phase: "gate",
    strategy,
    now: [{ tool: "close_run", args: { run_id: run, reason: `cycle cap ${state.cycle_cap} reached, gate HELD; residue: ${residue.join(", ") || g.reasons.join("; ").slice(0, 200)}` }, why: "no further cycle: the run closes HELD and the residue goes forward" }],
    waiting,
    gate: { gate: g.gate, reasons: g.reasons, warnings: g.warnings },
  };
}

tools.next_action = {
  description:
    "The run's next steps, derived from its state: what to call now (independent steps, safe to run in parallel), what to wait for (background tasks and the record call each one needs), and the gate when it decides the flow. Drive a review run by calling this after every record and doing what it says; it never asks for an operator decision (caps, failover, confirmation cycles and the propose strategy are resolved by the tracker). In a propose cycle of a diff-scoped run it asks for the post-proposal revision (gate_status with artifact_path; you pass snapshot = the plan's sha256 now) as soon as every proposal is applied, before the attestations and the review lanes. Total: while the run is open and the gate is not OPEN it always has a step in now or a task in waiting; when no phase has one, last_resort=true and the step names what blocks the gate and the call that unblocks it (adjudicate, a fix authored in-session, next_cycle, or close_run with the residue at the cap). When every lane authored a proposed fix for a finding it asks for add_lane (only a lane that authored none can attest it). A waiting attest task's record call carries force=true when that lane already attested the finding this cycle. Given an implementation run id it returns that run's next steps instead (impl_status next[], next_actions, completion_blockers and pause, kind=\"implement\").",
  schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
  run(params) {
    // An implementation run id gets that run's next steps (impl_status next[] and next_actions) instead of a refusal.
    let state;
    try { state = loadRun(params.run_id); }
    catch (err) {
      // loadRun's kind guard (the state's own kind) is what tells an implementation run apart
      if (err instanceof ToolError && /^run \S+ is an implementation run /.test(err.message)) return implNextAction(params.run_id);
      throw err;
    }
    return { run_id: state.run_id, cycle: state.cycle, cycle_cap: state.cycle_cap, ...nextActions(state) };
  },
};

// next_action on an implementation run: the steps impl_status gives, under the same names, plus the call for the full board.
async function implNextAction(runId) {
  const st = await tools.impl_status.run({ run_id: runId });
  return {
    run_id: st.run_id,
    kind: "implement",
    status: st.status,
    pause: st.pause,
    next: st.next,
    next_actions: st.next_actions,
    completion_blockers: st.completion_blockers,
    note: `${runId} is an implementation run: these are impl_status's next[] and next_actions. For the full board call impl_status {"run_id":"${runId}"}; the spec-ralph tools (route_wave, record_lane_iteration, record_lane_attest, record_wave_merge, record_wave_gate, close_impl_run) act on it.`,
  };
}

tools.status = {
  description: "Compact task board for a run: lane statuses, current-cycle verdicts, pending work, open findings (findings.carried: the carried_from run and its still-open findings), confirmation scope and this cycle's plan diff command, gate preview with late findings and unconfirmed fixes. Counts are per defect (one per live finding, with the highest severity any report of it gave).",
  schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
  run(params) {
    const state = loadRun(params.run_id);
    const board = Object.fromEntries(
      Object.entries(state.lanes).map(([name, l]) => {
        const r = latestCycleResult(l, state.cycle);
        const rex = (l.task && REX.readRexSidecar(l.task.output_file)) || r?.rex;
        return [
          name,
          {
            role: l.role,
            model: l.model ?? null,
            effort: l.effort ?? null,
            ...(r?.launch_settings ? { launch_settings: r.launch_settings } : {}),
            status: l.status,
            attempts_this_cycle: l.results.filter((x) => x.cycle === state.cycle).length,
            verdict: r?.verdict ?? null,
            must_fix: r?.must_fix ?? null,
            dead: r?.dead ?? false,
            // the lane's live session in Rex: the running task's block, else the latest result's
            ...(rex ? { rex } : {}),
          },
        ];
      }),
    );
    for (const [name, l] of Object.entries(state.lanes)) {
      if (l.aux_tasks.length) board[name].aux_in_flight = l.aux_tasks.map((t) => `${t.id} ${t.kind}: ${t.finding_ids.join(", ")}`);
    }
    // the board counts defects (gate-model view): one per live root, with the severity and state every report of it gives
    const views = G.defectViews(state);
    const live = views.map((d) => d.root);
    const open = views.filter((d) => d.disposition === null);
    const openBySeverity = {};
    for (const sev of SEVERITIES) {
      const n = open.filter((d) => d.severity === sev).length;
      if (n) openBySeverity[sev] = n;
    }
    const allAtts = live.flatMap((f) => f.attestations.filter((a) => !a.superseded && a.evidence));
    let attestationsChecked = 0;
    let attestationsFailing = 0;
    for (const a of allAtts) {
      const v = jev.evidenceVerdict(a);
      if (v !== null) {
        attestationsChecked += 1;
        if (v === false) attestationsFailing += 1;
      }
    }
    const findingById = new Map(state.findings.map((f) => [f.id, f]));
    const pairs = Object.values(state.jev_pairs);
    const jevSummary = {
      attestations_with_evidence: allAtts.length,
      attestations_checked: attestationsChecked,
      attestations_failing_check: attestationsFailing,
      pairs_checked: pairs.length,
      open_duplicate_suggestions: pairs.filter(
        (p) =>
          jev.dedupLevel(p.result) === 2 &&
          !findingById.get(p.a)?.merged_into &&
          !findingById.get(p.b)?.merged_into,
      ).length,
    };
    const consensus = { corroborated: 0, contested: 0, refuted: 0, uncorroborated: 0 };
    for (const f of live) {
      const c = findingConsensus(f, state);
      if (c.contested) consensus.contested += 1;
      else if (c.corroborated) consensus.corroborated += 1;
      else if (c.refuted_by.length) consensus.refuted += 1;
      else consensus.uncorroborated += 1;
    }
    const g = computeGate(state, views);
    const diff = cycleDiff(state);
    return {
      run_id: state.run_id,
      name: state.name,
      status: state.status,
      ...(state.gate_at_close ? { gate_at_close: state.gate_at_close } : {}),
      syntheses: synthesisPaths(state),
      mode: state.mode,
      gate_rule: state.gate_rule,
      ...(state.reachability_rules ? { reachability_rules: true } : {}),
      ...(state.monotonic_gate === true ? { monotonic_gate: true } : {}),
      ...(state.runtime_skipped ? { runtime_skipped: state.runtime_skipped } : {}),
      cycle: `${state.cycle}/${state.cycle_cap}`,
      ...(state.cycle_scope === "variant"
        ? {
            cycle_scope: "variant",
            cap_counter: `${capInfo(state).label} / cap ${state.cycle_cap}`,
            current_variant: state.current_variant,
            variants: Object.fromEntries(
              Object.entries(state.variants).map(([id, v]) => [
                id,
                {
                  mechanism: v.mechanism,
                  status: v.status,
                  evidence_tier: v.evidence_tier,
                  surfaces: v.surfaces,
                  fired_count: v.fired_count,
                  kills_after: v.falsifier.kills_after,
                  outcomes: v.outcomes.length,
                  submissions: v.outcomes
                    .filter((o) => o.submission_id)
                    .map((o) => ({ chat_id: o.chat_id, submission_id: o.submission_id, verdict: o.verdict ?? null })),
                },
              ]),
            ),
            batches: batchGroups(state),
            closed_classes: Object.keys(state.closed_classes),
            ...campaignMatrices(state),
          }
        : {}),
      lanes: board,
      pending_work: [
        ...Object.entries(state.lanes)
          .filter(([, l]) => l.status !== "returned" && l.status !== "dead")
          .map(([n, l]) => `${n} (${l.status})`),
        ...Object.entries(state.lanes)
          .flatMap(([n, l]) => l.aux_tasks.map((t) => `${n} (${t.kind} ${t.id} in flight)`)),
      ],
      findings: {
        open: open.length,
        open_by_severity: openBySeverity,
        adjudicated: live.length - open.length,
        merged_duplicates: state.findings.length - live.length,
        consensus,
        unresolved_must_fix: g.unresolved_must_fix,
        ...(state.carried_from
          ? {
              carried: {
                from: state.carried_from,
                total: state.findings.filter((f) => f.carried_from).length,
                open: views.filter((d) => d.root.carried_from && G.defectOpen(d)).map((d) => d.id),
              },
            }
          : {}),
      },
      jev: jevSummary,
      ...(state.auto !== undefined ? { auto: state.auto } : {}),
      ...(state.routing ? { routing: { ...routingView(state), ...(Array.isArray(state.routing.decisions) && state.routing.decisions.length ? { summary: routingSummary(state.routing.decisions) } : {}) } } : {}),
      convergence: state.convergence,
      confirmation_scope: state.confirmation_scope,
      ...(diff ? { plan_diff_cmd: diff.cmd } : {}),
      ...(g.runtime_claims ? { runtime_claims: g.runtime_claims } : {}),
      gate_preview: { gate: g.gate, reasons: g.reasons, warnings: g.warnings, late_findings: g.late_findings, ...(g.unconfirmed_must_fix?.length ? { unconfirmed_must_fix: g.unconfirmed_must_fix } : {}), ...(g.operator_accepted_fixes?.length ? { operator_accepted_fixes: g.operator_accepted_fixes } : {}) },
    };
  },
};

tools.attest = {
  description:
    "Record cross-examination attestations for a lane manually (the operator read the lane's output, or ran that lens in-session). Open findings: CONFIRM | REFUTE (evidence required) | CANNOT-VERIFY. On a pr-stage runtime run (1.20.0) a CONFIRM or REFUTE that cites no OrbStack receipt (E- id) is stored with grade \"read\": the lane read the code. A read attestation never counts as evidenced corroboration and cannot adopt or reject a finding; a cited receipt id must still validate. ADOPTED fixes: FIXED | PARTIAL | NOT-FIXED. Guards: a lane cannot confirm/refute its own report or attest a fix it proposed; one attestation per lane per finding per cycle (force=true replaces, history kept). If the lane has an attest task in flight, it is closed once every one of its findings is attested by that lane this cycle (attest_task_closed); otherwise attest_task_open lists what is left. A merged finding resolves to the finding that carries it. A FIXED attestation counts for the fix recorded before it (adjudicate cycle_fixed first). In a plan review, FIXED, PARTIAL and NOT-FIXED on a finding with no pin cite plan:<line>, need no receipt, and need snapshot = the sha256 of the plan the lane read. On a runtime run a FIXED that cites a receipt cites a replay of the adoption receipt's exact argv and service with a different expected line; on a spec-ralph gate run it may instead cite the build's verified finding-check receipt for the finding that a wave merge recorded (runtime_evidence[F-NNN]) on the gated head. An adoption receipt that can only print while the defect exists is replaced first with adjudicate rebaseline=true.",
  schema: {
    type: "object",
    required: ["run_id", "lane", "attestations"],
    properties: {
      run_id: { type: "string" },
      lane: { type: "string", description: "attesting lane (or 'operator-<tag>' is NOT allowed — operator attestations use an in-session lane id)" },
      attestations: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["finding_id", "stance"],
          properties: {
            finding_id: { type: "string" },
            stance: { type: "string", enum: ATTEST_STANCES },
            evidence: { type: "string" },
            snapshot: { type: "string", description: "revision tested (defaults to the cycle's snapshot)" },
          },
        },
      },
      force: { type: "boolean" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    laneOrThrow(state, params.lane);
    if (!Array.isArray(params.attestations) || params.attestations.length === 0) throw new ToolError("attestations must be a non-empty array");
    if (params.force !== undefined && params.force !== true) throw new ToolError("force must be boolean true if provided");
    const applied = [];
    for (const att of params.attestations) {
      if (typeof att !== "object" || att === null) throw new ToolError("each attestation must be an object");
      if (att.evidence !== undefined) requireString(att.evidence, `${att.finding_id ?? "attestation"}: evidence`);
      if (att.snapshot !== undefined) requireString(att.snapshot, "snapshot", { max: 300 });
      const f = applyAttestation(state, params.lane, { finding_id: att.finding_id, stance: att.stance, evidence: att.evidence, snapshot: att.snapshot }, "manual", params.force === true);
      applied.push({ finding_id: f.id, stance: att.stance, consensus: consensusOf(state, f) });
    }
    pushEvent(state, `lane ${params.lane} attested: ${applied.map((a) => `${a.finding_id}:${a.stance}`).join(", ")}`);
    const aux = closeCoveredAttestTask(state, params.lane);
    saveRun(state);
    return { lane: params.lane, cycle: state.cycle, applied, ...aux };
  },
};

tools.apply_consensus = {
  description:
    "Auto-adjudicate unadjudicated findings from corroboration. Agreement counts are NOT truth: a CRITICAL/MAJOR is adopted only on an INDEPENDENT re-discovery (ledger_add duplicate_of) or a CONFIRM that carries evidence (a reproduction); MINOR/NOTE adopt on any CONFIRM by >= confirm_min other lanes. Refuted (REFUTE with evidence by >= refute_min other lanes, no support) -> ADJUDICATED-INVALID. Contested or uncorroborated findings are left for the operator, as are unevidenced must-fix confirms. dry_run=true previews.",
  schema: {
    type: "object",
    required: ["run_id"],
    properties: {
      run_id: { type: "string" },
      confirm_min: { type: "integer", minimum: 1, description: "default 1 other lane" },
      refute_min: { type: "integer", minimum: 1, description: "default 2" },
      require_jev_evidence: {
        type: "boolean",
        description: "count a CONFIRM/REFUTE as evidenced only when jev_check_evidence judged it so; unchecked attestations keep the finding with the operator",
      },
      jev_threshold: { type: "number", description: `probability threshold for Jev evidence (default ${jev.DEFAULT_THRESHOLD})` },
      dry_run: { type: "boolean" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    if (state.runtime) {
      return { adopted: [], adjudicated_invalid: [], left_for_operator: G.defectViews(state).filter((d) => !d.disposition).map((d) => `${d.id}: adjudicate with OrbStack evidence or a plan pin for future behavior`) };
    }
    const confirmMin = params.confirm_min === undefined ? 1 : requireInt(params.confirm_min, "confirm_min", { min: 1 });
    const refuteMin = params.refute_min === undefined ? 2 : requireInt(params.refute_min, "refute_min", { min: 1 });
    const requireJev = params.require_jev_evidence === true;
    const threshold = params.jev_threshold ?? jev.DEFAULT_THRESHOLD;
    if (typeof threshold !== "number" || threshold <= 0 || threshold > 1) throw new ToolError("jev_threshold must be a number in (0, 1]");
    const dry = params.dry_run === true;
    const adopted = [];
    const invalid = [];
    const left = [];
    const basis = new Map();
    // every defect nobody has decided (gate-model view): unadjudicated, or adjudicated once and reported again since
    for (const d of G.defectViews(state).filter((x) => x.disposition === null)) {
      const f = d.root;
      const c = findingConsensus(f, state);
      const mustFix = d.must_fix;
      if (mustFix && c.lower_rated_by?.length) {
        left.push(`${f.id}: rated lower by ${c.lower_rated_by.join(", ")} — adjudicate manually with a note that answers them`);
        continue;
      }
      let evidencedConfirms = c.evidenced_confirms_by;
      let refuters = c.refuted_by;
      if (requireJev) {
        const others = f.attestations.filter((a) => a.lane !== f.lane && !a.superseded && a.evidence && a.grade !== "read" && (a.stance === "CONFIRM" || a.stance === "REFUTE"));
        const unchecked = others.filter((a) => jev.evidenceVerdict(a, threshold) === null).map((a) => a.lane);
        if (unchecked.length) {
          left.push(`${f.id}: attestations from ${[...new Set(unchecked)].join("+")} not Jev-checked yet — run jev_check_evidence`);
          continue;
        }
        const passing = (stance) => [...new Set(others.filter((a) => a.stance === stance && jev.evidenceVerdict(a, threshold) === true).map((a) => a.lane))];
        evidencedConfirms = passing("CONFIRM");
        refuters = passing("REFUTE");
      }
      const evidenceWord = requireJev ? "Jev-checked evidence" : "evidence";
      // executable evidence outranks votes: a repro'd must-fix is adopted unless refuted with evidence,
      // and refutations alone never invalidate it (whoever adjudicates runs the repro)
      if (mustFix && c.has_repro) {
        if (c.refuted_by.length) left.push(`${f.id}: has a repro but ${c.refuted_by.join("+")} refuted it — run the repro and adjudicate on its result`);
        else {
          adopted.push(f);
          basis.set(f.id, `repro on the finding (${f.repro.slice(0, 120)})`);
        }
        continue;
      }
      if (c.contested) {
        left.push(`${f.id}: contested (supported by ${[...c.independent_by, ...c.confirmed_by].join("+")}, refuted by ${c.refuted_by.join("+")}) — adjudicate manually`);
        continue;
      }
      if (c.independent_by.length > 0) {
        adopted.push(f);
        basis.set(f.id, `independently re-discovered by ${c.independent_by.join(", ")}`);
      } else if (mustFix && evidencedConfirms.length >= confirmMin) {
        adopted.push(f);
        basis.set(f.id, `confirmed with ${evidenceWord} by ${evidencedConfirms.join(", ")}`);
      } else if (!mustFix && c.confirmed_by.length >= confirmMin) {
        adopted.push(f);
        basis.set(f.id, `confirmed by ${c.confirmed_by.join(", ")}`);
      } else if (mustFix && c.confirmed_by.length >= confirmMin) {
        left.push(`${f.id}: ${d.severity} confirmed by ${c.confirmed_by.join("+")} WITHOUT ${evidenceWord} — agreement is not a reproduction; adjudicate manually or ask for one`);
      } else if (refuters.length >= refuteMin && d.reported_again)
        left.push(`${f.id}: refuted by ${refuters.join("+")}, but it was reported again after being adjudicated ${f.disposition} — those refutations do not answer the new report; adjudicate manually (force=true with a note)`);
      else if (refuters.length >= refuteMin) invalid.push(f);
      else if (c.refuted_by.length >= refuteMin)
        left.push(`${f.id}: refuted by ${c.refuted_by.join("+")} but the refutations do not pass the ${evidenceWord} check — adjudicate manually`);
      else left.push(`${f.id}: uncorroborated (${c.confirmed_by.length} confirm, ${c.refuted_by.length} refute)`);
    }
    for (let i = adopted.length - 1; i >= 0; i--) if (state.review_contract_version === 1 && adopted[i].claim?.scope_kind === "new_scope" && !adopted[i].scope_approval) {
      left.push(`${adopted[i].id}: approve_review_scope required before adoption`); adopted.splice(i, 1);
    }
    if (!dry) {
      // an adjudication is an event in the ledger order; one that replaces an earlier adjudication keeps it in the history
      const settle = (f, disposition, note) => {
        if (f.disposition) f.adjudication_history.push({ ts: nowIso(), disposition: f.disposition, note: f.disposition_note, cycle_fixed: f.cycle_fixed });
        G.recordAdjudication(state, f, disposition, null);
        f.disposition_note = note;
      };
      for (const f of adopted) settle(f, "ADOPTED", `consensus: ${basis.get(f.id)}`);
      for (const f of invalid) settle(f, "ADJUDICATED-INVALID", `consensus: refuted with ${requireJev ? "Jev-checked " : ""}evidence by ${findingConsensus(f, state).refuted_by.join(", ")}`);
      if (adopted.length || invalid.length) {
        pushEvent(state, `apply_consensus: ADOPTED ${adopted.map((f) => f.id).join(",") || "-"}; INVALID ${invalid.map((f) => f.id).join(",") || "-"}`);
        saveRun(state);
      }
    }
    return {
      dry_run: dry,
      adopted: adopted.map((f) => f.id),
      adjudicated_invalid: invalid.map((f) => f.id),
      left_for_operator: left,
      note: adopted.length ? "ADOPTED findings now need a landed fix (adjudicate with cycle_fixed, or force) and a FIXED attestation by a non-author lane" : undefined,
    };
  },
};

tools.add_lane = {
  description:
    "Add a lane mid-run (fresh-eyes discover lane in cycle 2+, or a second lens on the same CLI via a tagged id like claude-fresh). Mode rules apply (no attack lanes in adversary mode). The lane starts unassigned this cycle.",
  schema: {
    type: "object",
    required: ["run_id", "lane"],
    properties: {
      run_id: { type: "string" },
      lane: { type: "string", description: "<cli> or <cli>-<tag>" },
      role: { type: "string", enum: ROLE_INPUTS, description: "default verify (attack in advisory mode)" },
      lens: { type: "string" },
      model: { type: "string", description: "the exact companion model approved for this lane" },
      effort: { type: "string", description: "companion --effort for this lane's CLI" },
      timeout_sec: { type: "integer", minimum: 60, description: "companion --timeout-sec" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    const lane = requireLaneId(params.lane);
    if (Object.hasOwn(state.lanes, lane)) throw new ToolError(`lane "${lane}" already exists in this run`);
    const role = normalizeRole(params.role, state.mode, lane);
    const lens = params.lens ?? LANE_LENSES[laneBase(lane)];
    if (lens !== undefined) requireString(lens, "lens", { max: 300 });
    state.lanes[lane] = {
      role,
      lens,
      ...laneTuning(params, lane),
      companion: resolveCompanion(laneBase(lane)),
      status: "unassigned",
      task: null,
      results: [],
      aux_tasks: [],
      aux_results: [],
      added_cycle: state.cycle,
    };
    pushEvent(state, `lane ${lane} added (cycle ${state.cycle}, ${role})`);
    saveRun(state);
    return {
      lane,
      role,
      lens,
      cycle: state.cycle,
      prompt_guidance: STANCE_GUIDANCE[role],
      ...skeletonEntry(state, lane, skeletonFor(state, role, lens, lane)),
      note: "write its prompt file from prompt_skeleton, then assign_task",
    };
  },
};

// Per-lane track record. These are ADJUDICATOR ACCEPTANCE rates — what the
// orchestrator accepted, not ground truth. Routing or weighting on them
// would teach the loop to distrust whichever lane the orchestrator
// misunderstands (a feedback loop). Descriptive only, by design. Computed
// from this run, or across every readable run in the index (keyed by CLI
// base so tagged lanes pool).
function laneStatsFor(state, acc) {
  for (const [name, l] of Object.entries(state.lanes)) {
    const key = acc.byBase ? laneBase(name) : name;
    const s = (acc.stats[key] ??= {
      runs: 0,
      findings: { total: 0, by_severity: {}, adopted: 0, invalid: 0, stale: 0, open: 0, independently_rediscovered: 0 },
      must_fix: { adopted: 0, invalid: 0 },
      attestations: { given: 0, confirms_upheld: 0, confirms_overturned: 0, refutes_upheld: 0, refutes_overturned: 0 },
      calibration: { cycles: 0, declared_agrees_with_findings: 0 },
    });
    s.runs += 1;
    s.findings.merged_as_duplicate ??= 0;
    // carried findings (carry_from) count in the run that found them, not again here
    s.findings.merged_as_duplicate += state.findings.filter((f) => f.lane === name && f.merged_into && !f.carried_from).length;
    const mine = state.findings.filter((f) => f.lane === name && !f.merged_into && !f.carried_from);
    for (const f of mine) {
      s.findings.total += 1;
      s.findings.by_severity[f.severity] = (s.findings.by_severity[f.severity] ?? 0) + 1;
      if (f.independent_reports.length) s.findings.independently_rediscovered += 1;
      const mf = f.severity === "CRITICAL" || f.severity === "MAJOR";
      if (f.disposition === "ADOPTED") {
        s.findings.adopted += 1;
        if (mf) s.must_fix.adopted += 1;
      } else if (f.disposition === "ADJUDICATED-INVALID") {
        s.findings.invalid += 1;
        if (mf) s.must_fix.invalid += 1;
      } else if (f.disposition === "STALE") s.findings.stale += 1;
      else s.findings.open += 1;
    }
    for (const f of state.findings) {
      // a carried finding's own attestations (re-based below cycle 1) were counted in its source run
      for (const a of f.attestations.filter((x) => x.lane === name && !x.superseded && !(f.carried_from && x.cycle < 1))) {
        s.attestations.given += 1;
        if (a.stance === "CONFIRM" && f.disposition === "ADOPTED") s.attestations.confirms_upheld += 1;
        if (a.stance === "CONFIRM" && f.disposition === "ADJUDICATED-INVALID") s.attestations.confirms_overturned += 1;
        if (a.stance === "REFUTE" && f.disposition === "ADJUDICATED-INVALID") s.attestations.refutes_upheld += 1;
        if (a.stance === "REFUTE" && f.disposition === "ADOPTED") s.attestations.refutes_overturned += 1;
      }
    }
    // calibration: declared verdict vs what this lane's own adopted findings imply
    const cycles = new Set(l.results.filter((r) => r.verdict).map((r) => r.cycle));
    for (const c of cycles) {
      const r = latestCycleResult(l, c);
      if (!r?.verdict) continue;
      const impliedFixFirst = mine.some((f) => f.cycle_added === c && (f.severity === "CRITICAL" || f.severity === "MAJOR") && f.disposition !== "ADJUDICATED-INVALID");
      s.calibration.cycles += 1;
      if ((r.verdict === "FIX-FIRST") === impliedFixFirst) s.calibration.declared_agrees_with_findings += 1;
    }
  }
}

function finalizeLaneStats(stats) {
  const ratio = (a, b) => (a + b > 0 ? Number((a / (a + b)).toFixed(3)) : null);
  for (const s of Object.values(stats)) {
    s.acceptance_rate_all = ratio(s.findings.adopted, s.findings.invalid);
    s.acceptance_rate_must_fix = ratio(s.must_fix.adopted, s.must_fix.invalid);
    s.attestation_agreement = ratio(
      s.attestations.confirms_upheld + s.attestations.refutes_upheld,
      s.attestations.confirms_overturned + s.attestations.refutes_overturned,
    );
    s.calibration.rate = s.calibration.cycles ? Number((s.calibration.declared_agrees_with_findings / s.calibration.cycles).toFixed(3)) : null;
  }
  return stats;
}

tools.lane_stats = {
  description:
    "Per-lane track record, DESCRIPTIVE ONLY: findings by severity and disposition, adjudicator acceptance rate (ADOPTED vs ADJUDICATED-INVALID — what the orchestrator accepted, not independently established correctness), independent re-discoveries, attestation agreement with final dispositions, and verdict calibration. all_runs=true pools every readable review run by CLI base (implementation runs are skipped: their lanes are worktree lanes; implementation_runs_ignored counts them). Do not route or weight on these: missed defects never enter the denominator and the adjudicator's own errors are baked in.",
  schema: {
    type: "object",
    properties: { run_id: { type: "string" }, all_runs: { type: "boolean" } },
  },
  run(params) {
    const acc = { stats: {}, byBase: params.all_runs === true };
    const skipped = [];
    let implementRuns = 0;
    if (params.all_runs === true) {
      for (const [id, e] of Object.entries(loadIndex())) {
        // implementation runs keep their lanes as an array of worktree lanes, not review lanes: not lane stats
        if (e.kind === "implement") {
          implementRuns += 1;
          continue;
        }
        try {
          const raw = requireTrackerFormat(JSON.parse(fs.readFileSync(e.state_path, "utf8")), e.state_path);
          if (raw.kind === "implement" || Array.isArray(raw.lanes)) {
            implementRuns += 1;
            continue;
          }
          const st = migrateState(raw);
          laneStatsFor(st, acc);
        } catch (err) {
          skipped.push(`${id}: ${err.message}`);
        }
      }
    } else {
      if (!params.run_id) throw new ToolError("run_id is required unless all_runs=true");
      laneStatsFor(loadRun(params.run_id), acc);
    }
    return {
      scope: params.all_runs === true ? "all runs (by CLI base)" : params.run_id,
      lanes: finalizeLaneStats(acc.stats),
      skipped_runs: skipped,
      ...(params.all_runs === true ? { implementation_runs_ignored: implementRuns } : {}),
      note: "acceptance_rate = adopted/(adopted+invalid) — the adjudicator's acceptance, NOT precision; null = nothing adjudicated yet. Ground truth needs independently resolved outcomes (seeded defects, post-execution failures). Descriptive only.",
    };
  },
};

tools.link_duplicate = {
  description:
    "Merge finding_id into duplicate_of (the same defect reported twice). The original carries it from then on: the merged finding leaves the gate, consensus and acceptance counts. If the merged finding's lane could not have seen the original (same round, or a blind discover lane) it is recorded as an INDEPENDENT report on the original; a re-report by a lane that had the original in its ledger is recorded but does not count as independent. Cross-examination attestations on the merged finding carry over. The merged finding's reports become the defect's, each with its own severity, scope and place in the order events were recorded, whichever finding is merged into which: scopes reconcile to the strictest (an in_diff report merged into an outside_diff original makes it in-diff: it holds for confirmation, never a late finding), severity to the highest (severity_note), and a report recorded after the original's fix (a carried fix included, and any re-report the merged finding carries) says the fix did not hold: the original reopens (fix not landed, new again this cycle; the result says reopened). A report adjudicated ADJUDICATED-INVALID or STALE says nothing. Merging an unanswered report into an ADJUDICATED-INVALID finding (force) does not hide it: the defect is unadjudicated again (readjudicate). Read both findings before linking — jev_find_duplicates only suggests.",
  schema: {
    type: "object",
    required: ["run_id", "finding_id", "duplicate_of"],
    properties: {
      run_id: { type: "string" },
      finding_id: { type: "string", description: "the later report, to be merged" },
      duplicate_of: { type: "string", description: "the original it duplicates (merged chains resolve to their root)" },
      evidence: { type: "string", description: "OrbStack receipt for the finding being merged, or its shared future pin when both claims already carry one" },
      force: { type: "boolean", description: "merge an already-adjudicated finding, or into an ADJUDICATED-INVALID one (logged)" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    if (params.force !== undefined && params.force !== true) throw new ToolError("force must be boolean true if provided");
    const find = (id) => {
      const x = state.findings.find((y) => y.id === id);
      if (!x) throw new ToolError(`unknown finding_id ${id}`);
      return x;
    };
    const f = find(params.finding_id);
    find(params.duplicate_of);
    const o = G.liveRoot(state.findings, params.duplicate_of); // merged chains resolve to their live root
    if (o.id === f.id) throw new ToolError("a finding cannot be merged into itself");
    if (f.merged_into) throw new ToolError(`${f.id} is already merged into ${f.merged_into}`);
    const children = state.findings.filter((x) => x.merged_into === f.id).map((x) => x.id);
    if (children.length) throw new ToolError(`${f.id} already has duplicates merged into it (${children.join(", ")}) — merge in the other direction (${o.id} into ${f.id})`);
    if (f.disposition && params.force !== true) throw new ToolError(`${f.id} is already adjudicated ${f.disposition}; pass force=true to merge anyway (recorded)`);
    if (o.disposition === "ADJUDICATED-INVALID" && params.force !== true)
      throw new ToolError(`${o.id} is ADJUDICATED-INVALID — adjudicate ${f.id} on its own, or force=true (the merged defect then needs adjudicating again unless ${f.id}'s report was rejected too)`);
    if (state.runtime && !(f.runtime_obligation && f.runtime_obligation === o.runtime_obligation && planObligation(state, f.runtime_obligation))) {
      f.runtime_duplicate = reviewRunEvidence(state, f.id, params.evidence, f.disposition === "ADJUDICATED-INVALID" ? "contradicted" : "verified").evidence_id;
    }
    const before = G.defectOf(state, o.id);
    const merging = G.defectOf(state, f.id);

    // Consensus bookkeeping only (who corroborated the original); no gate decision reads this copy: the merged
    // finding stays a member of the defect and the defect view reads its reports from there.
    let reportKind;
    if (!f.lane) reportKind = "operator finding — no lane report recorded";
    else if (f.lane === o.lane) reportKind = "same lane reported it twice — not corroboration";
    else if (o.independent_reports.some((r) => r.lane === f.lane)) reportKind = `${f.lane} already has a report on ${o.id}`;
    else {
      const blind = state.lanes[f.lane]?.role === "discover" || f.cycle_added === o.cycle_added;
      o.independent_reports.push({
        lane: f.lane,
        cycle: f.cycle_added,
        severity: f.severity,
        description: f.description,
        ref: f.ref,
        blind,
        from_finding: f.id,
        scope: f.scope ?? null,
        ts: nowIso(),
        seq: f.seq,
      });
      reportKind = blind
        ? "independent report (lane could not have seen the original) — counts as corroboration"
        : "re-report by a lane that had the original in its ledger — recorded, not counted as independent";
    }
    const carried = [];
    for (const a of f.attestations.filter((x) => !x.superseded && (x.stance === "CONFIRM" || x.stance === "REFUTE"))) {
      if (a.lane === o.lane) continue; // the original's reporter cannot attest its own finding
      if (o.attestations.some((x) => x.lane === a.lane && x.cycle === a.cycle && !x.superseded)) continue;
      o.attestations.push({ ...a, via: f.id });
      carried.push(`${a.lane}:${a.stance}`);
    }
    G.recordMerge(state, f, o);
    if (reportKind.endsWith("counts as corroboration") && !findingConsensus(o, state).independent_by.includes(f.lane))
      reportKind = `independent report — ${f.lane} rates ${o.id} lower, so it does not corroborate it`;
    pushEvent(state, `link_duplicate ${f.id} -> ${o.id}${params.force === true && f.disposition ? ` (forced; ${f.id} was ${f.disposition})` : ""}`);
    // The merged finding's reports are the defect's now, each at its own place in the event order with its own
    // severity and scope. One that is later than the original's fix says the fix did not hold (a report the
    // adjudicator rejected says nothing); the gate derives all of it from the view.
    const reopened = noteReopen(state, o, before.fix_landed, f.id, null);
    const after = G.defectOf(state, o.id);
    saveRun(state);
    return {
      finding_id: f.id,
      merged_into: o.id,
      report: reportKind,
      ...(reopened ? { reopened } : {}),
      ...(after.disposition === null && before.dismissed ? { readjudicate: `${o.id} was adjudicated ${o.disposition}, and ${f.id} brings a report that adjudication did not answer: the defect is open again — adjudicate it again (force=true with a note)` } : {}),
      carried_attestations: carried,
      severity_note:
        after.severity !== before.severity
          ? `${f.id} was reported ${merging.severity ?? merging.severity_reported}, ${o.id} ${before.severity ?? before.severity_reported}: the defect now gates as ${after.severity ?? "dismissed"} (the highest severity any report gave it)`
          : undefined,
    };
  },
};

async function jevClientOrToolError() {
  try {
    return await jev.getClient();
  } catch (err) {
    throw new ToolError(`Jev unavailable: ${err.message}`);
  }
}

function sumUsage(results) {
  const u = { requests: 0, input_tokens: 0, output_tokens: 0 };
  for (const r of results) {
    if (!r.ok) continue;
    u.requests += 1;
    u.input_tokens += r.value.usage?.input_tokens ?? 0;
    u.output_tokens += r.value.usage?.output_tokens ?? 0;
  }
  return u;
}

tools.jev_check_evidence = {
  description:
    "Jev (TypeSafe System One) annotation: judge the evidence on attestations — CONFIRM/REFUTE: supports | contradicts | says_nothing, whether it is checkable, and (REFUTE) whether it engages the finding's trigger; FIXED/PARTIAL/NOT-FIXED: resolved | persists | unclear. Raw probabilities are stored on each attestation; apply_consensus require_jev_evidence and the gate's FIXED warning read them. Jev never adjudicates. Default scope: CRITICAL/MAJOR findings; already-checked attestations are skipped unless refresh=true or the evidence changed.",
  schema: {
    type: "object",
    required: ["run_id"],
    properties: {
      run_id: { type: "string" },
      finding_ids: { type: "array", items: { type: "string" }, description: "limit to these findings (any severity)" },
      refresh: { type: "boolean" },
      max_findings: { type: "integer", minimum: 1, description: "default 40 (one request per finding)" },
    },
  },
  async run(params) {
    let state = loadRun(params.run_id);
    requireOpen(state);
    const maxFindings = params.max_findings === undefined ? 40 : requireInt(params.max_findings, "max_findings", { min: 1 });
    let scope;
    if (params.finding_ids !== undefined) {
      if (!Array.isArray(params.finding_ids) || !params.finding_ids.length) throw new ToolError("finding_ids must be a non-empty array");
      scope = params.finding_ids.map((id) => {
        const f = state.findings.find((x) => x.id === id);
        if (!f) throw new ToolError(`unknown finding_id ${id}`);
        return f;
      });
    } else scope = G.defectViews(state).filter((d) => d.reported_must_fix).map((d) => d.root);
    const jobs = [];
    for (const f of scope) {
      const atts = f.attestations.filter(
        (a) => !a.superseded && a.evidence && a.stance !== "CANNOT-VERIFY" && (params.refresh === true || jev.evidenceVerdict(a) === null),
      );
      if (atts.length) jobs.push({ f, atts });
    }
    const skipped = jobs.length > maxFindings ? jobs.splice(maxFindings).map((j) => j.f.id) : [];
    if (!jobs.length) return { checked: 0, note: "nothing to check (no unchecked attestations with evidence in scope)" };
    await jevClientOrToolError();
    const results = await jev.pool(jobs, 6, (j) => jev.checkEvidence(j.f, j.atts));

    state = loadRun(params.run_id); // re-load: never clobber mutations made while Jev ran
    requireOpen(state);
    const report = [];
    const failed = [];
    results.forEach((r, k) => {
      const job = jobs[k];
      if (!r.ok) {
        failed.push(`${job.f.id}: ${r.error.message}`);
        return;
      }
      const f2 = state.findings.find((x) => x.id === job.f.id);
      r.value.results.forEach((res, i) => {
        const a = job.atts[i];
        const target = f2?.attestations.find((x) => x.ts === a.ts && x.lane === a.lane && x.stance === a.stance && x.evidence === a.evidence);
        if (!target) return; // superseded or changed meanwhile
        target.jev = res;
        report.push({
          finding_id: f2.id,
          lane: a.lane,
          stance: a.stance,
          evidenced: jev.evidenceVerdict(target),
          judgment: res.relation?.choice ?? res.fix_relation?.choice,
          concrete: res.concrete,
          addresses_trigger: res.addresses_trigger,
        });
      });
    });
    const usage = sumUsage(results);
    pushEvent(state, `jev_check_evidence: ${report.length} attestation(s) on ${jobs.length - failed.length} finding(s)${failed.length ? `, ${failed.length} failed` : ""}`);
    saveRun(state);
    return {
      checked: report.length,
      threshold: jev.DEFAULT_THRESHOLD,
      results: report,
      failed,
      skipped_over_cap: skipped,
      usage,
      note: "annotations only — use apply_consensus require_jev_evidence=true to make them count; the threshold is applied at read time, so changing it never re-runs inference",
    };
  },
};

tools.jev_find_duplicates = {
  description:
    "Jev (TypeSafe System One) duplicate detection across lanes. Code shortlists candidate pairs (TF-IDF similarity of description+fix, small bonus for nearby refs in the same file; cross-lane only by default); Jev scores each pair 0 different / 1 related / 2 same defect, plus same-location, same-trigger and same-fix probabilities. Results are cached per pair content. Returns duplicate suggestions (level 2) and related pairs (level 1) — apply with link_duplicate after reading both; nothing is merged automatically. Runs seeded with create_run carry_from include the carried findings: a new finding is paired with carried ones (a carried finding and a new one from the same lane id count as cross-lane), pairs of two carried findings are skipped, so a re-report of an earlier run's finding can be linked into it.",
  schema: {
    type: "object",
    required: ["run_id"],
    properties: {
      run_id: { type: "string" },
      min_similarity: { type: "number", description: "prefilter cut on TF-IDF cosine (default 0.12, recall-tuned)" },
      max_pairs: { type: "integer", minimum: 1, description: "max pairs sent to Jev this call (default 150; ~0.1 s each, 6 in parallel)" },
      same_lane: { type: "boolean", description: "also pair findings from the same lane (default false)" },
      refresh: { type: "boolean" },
    },
  },
  async run(params) {
    let state = loadRun(params.run_id);
    requireOpen(state);
    const minSimilarity = params.min_similarity ?? 0.12;
    if (typeof minSimilarity !== "number" || minSimilarity < 0) throw new ToolError("min_similarity must be a non-negative number");
    const maxPairs = params.max_pairs === undefined ? 150 : requireInt(params.max_pairs, "max_pairs", { min: 1 });
    const eligible = (f) => !f.merged_into && f.disposition !== "ADJUDICATED-INVALID" && f.disposition !== "STALE";
    const items = state.findings.filter(eligible);
    // A carried finding came from another run: the same lane id re-reporting it now is a cross-run pair, not a
    // same-lane one. Two carried findings were already paired (or not) in their own run: skip those.
    const pairView = items.map((f) => (f.carried_from && f.lane ? { ...f, lane: `${f.lane}@${f.carried_from}` } : f));
    const { pairs: all } = jev.candidatePairs(pairView, { minSimilarity, maxPairs: Number.MAX_SAFE_INTEGER, sameLane: params.same_lane === true });
    const pairs = all.filter((p) => !(items[p.i].carried_from && items[p.j].carried_from));
    const considered = pairs.length;
    const fresh = [];
    let cached = 0;
    for (const p of pairs) {
      const fa = items[p.i];
      const fb = items[p.j];
      const key = jev.pairKey(fa, fb);
      if (params.refresh !== true && state.jev_pairs[key]?.result?.qset === jev.DEDUP_QSET) cached += 1;
      else fresh.push({ fa, fb, key, similarity: p.similarity });
    }
    const deferred = fresh.length > maxPairs ? fresh.length - maxPairs : 0;
    const jobs = fresh.slice(0, maxPairs);
    let results = [];
    if (jobs.length) {
      await jevClientOrToolError();
      results = await jev.pool(jobs, 6, (j) => jev.checkPair(j.fa, j.fb));
    }

    state = loadRun(params.run_id);
    requireOpen(state);
    const failed = [];
    results.forEach((r, k) => {
      const j = jobs[k];
      if (!r.ok) failed.push(`${j.fa.id}~${j.fb.id}: ${r.error.message}`);
      else state.jev_pairs[j.key] = { a: j.fa.id, b: j.fb.id, similarity: j.similarity, result: r.value.result };
    });
    if (jobs.length) {
      pushEvent(state, `jev_find_duplicates: ${jobs.length - failed.length} pair(s) scored, ${cached} cached${failed.length ? `, ${failed.length} failed` : ""}`);
      saveRun(state);
    }

    // suggestions from every cached pair whose content is still current
    const byId = new Map(state.findings.map((f) => [f.id, f]));
    const duplicates = [];
    const possible = [];
    for (const [key, e] of Object.entries(state.jev_pairs)) {
      const fa = byId.get(e.a);
      const fb = byId.get(e.b);
      if (!fa || !fb || !eligible(fa) || !eligible(fb) || jev.pairKey(fa, fb) !== key || (fa.carried_from && fb.carried_from)) continue;
      const level = jev.dedupLevel(e.result);
      const row = {
        finding_id: fb.id,
        duplicate_of: fa.id,
        lanes: `${fb.lane ?? "operator"} / ${fa.lane ?? "operator"}`,
        severities: `${fb.severity} / ${fa.severity}`,
        link_score: e.result.link_state.score,
        same_location: e.result.same_location,
        same_trigger: e.result.same_trigger,
        same_fix: e.result.same_fix,
        similarity: e.similarity,
      };
      if (level === 2) duplicates.push(row);
      else if (e.result.link_state.score >= jev.POSSIBLE_DUP_MIN) possible.push(row);
    }
    duplicates.sort((x, y) => y.link_score - x.link_score);
    possible.sort((x, y) => y.link_score - x.link_score);
    return {
      candidates_above_similarity: considered,
      pairs_scored_now: jobs.length - failed.length,
      pairs_cached: cached,
      pairs_deferred_over_cap: deferred,
      duplicates,
      possible_duplicates: possible,
      failed,
      usage: sumUsage(results),
      note:
        deferred > 0
          ? `${deferred} candidate pair(s) not scored yet (max_pairs) — call again to continue; scored pairs are cached`
          : "suggestions only — read both findings, then link_duplicate finding_id into duplicate_of. duplicates: calibrated 30/30 correct; possible_duplicates (score 1.0–1.5) hold the near-misses — read them, most are related-but-distinct",
    };
  },
};

function reviewCycleDir(state, lane) {
  const root = path.join(state.base_dir, "review-run");
  return lane.model ? path.join(root, state.run_id, `c${state.cycle}`) : path.join(root, `c${state.cycle}`);
}

function synthesisPaths(state) {
  const dir = path.join(state.base_dir, "review-run", state.run_id);
  let files;
  try {
    files = fs.readdirSync(dir);
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw err;
  }
  const byCycle = {};
  const revision = (file) => Number(/-r(\d+)\.md$/.exec(file)?.[1] ?? 1);
  for (const file of files.sort((a, b) => revision(a) - revision(b))) {
    const match = /^review-synthesis-c(\d+)(?:-r\d+)?\.md$/.exec(file);
    if (match) (byCycle[match[1]] ??= []).push(path.join(dir, file));
  }
  return byCycle;
}

tools.record_synthesis = {
  description: "Record a review cycle synthesis in its run-owned directory. Identical text is idempotent; changed text creates a revision.",
  schema: {
    type: "object", required: ["run_id", "cycle", "text"],
    properties: { run_id: { type: "string" }, cycle: { type: "integer" }, text: { type: "string" } },
  },
  run(params) {
    const state = loadRun(params.run_id);
    if (state.kind === "implement") throw new ToolError("synthesis requires a review run");
    const cycle = requireInt(params.cycle, "cycle", { min: 1 });
    if (cycle > state.cycle) throw new ToolError("synthesis cycle has not started");
    const text = requireString(params.text, "text", { max: 256 * 1024 });
    const dir = path.join(state.base_dir, "review-run", state.run_id);
    fs.mkdirSync(dir, { recursive: true });
    return WS.withFileLock(path.join(dir, `.synthesis-c${cycle}.lock`), () => {
      let revision = 1;
      let previous;
      for (;;) {
        const file = path.join(dir, `review-synthesis-c${cycle}${revision === 1 ? "" : `-r${revision}`}.md`);
        if (!fs.existsSync(file)) {
          if (previous && fs.readFileSync(previous, "utf8") === text)
            return { path: previous, cycle, revision: revision - 1 };
          atomicWrite(file, text);
          return { path: file, cycle, revision };
        }
        previous = file;
        revision++;
      }
    });
  },
};

tools.get_run = {
  description: "Full state dump of a run (lanes, tasks, per-cycle results, ledger with attestations, gate evaluations, convergence, events). Carried findings have carried_from and carried_cycles (their cycle numbers in the source run; here they are re-based below cycle 1); cycle_diffs holds each diff-scoped cycle's plan diff. event_seq is the ledger's one event order: findings (seq, adjudicated_seq, merged_seq, fix_log), their independent_reports and attestations (seq), review_targets (what each cycle's lanes are pointed at) and each review result (assigned_seq, target) carry their place in it; reopens[] is history only.",
  schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
  run(params) {
    const state = loadRun(params.run_id);
    return { ...state, syntheses: synthesisPaths(state) };
  },
};

// A run that never assigned work (a smoke test, an aborted start): nothing to audit.
function runWasEmpty(state) {
  if (state.kind === "implement") return !(state.lanes ?? []).length;
  return Object.values(state.lanes ?? {}).every((l) => !l.task && !(l.results ?? []).length && !(l.aux_tasks ?? []).length && !l.aux && !(l.aux_results ?? []).length);
}

const SERVER_CAPABILITIES = Object.freeze([
  "json_model_catalog",
  "hold_policy",
  // hold_policy ask_timeout (with hold_timeout_sec) and always_back, and answer_plan_hold timed_out
  "hold_timeout",
  "effort_only_routing",
  // executor_high_model / executor_high_effort: high-tier executor assignments run another model of the same vendor
  "executor_high",
  // start_deployment base_sha/task_id and replace_finding_check on a recorded failed merge before open_wave_gate
  "replace_finding_check_on_base",
  "visual_verification_routing",
  "auto_mode_audit",
  // structured Vitest runtime checks ({runner, files, pins?}) generate the strict per-file and per-pin predicate
  "strict_structured_checks",
  "plan_adherence",
  "acceptance_contracts",
  "evidence_ledger",
  "reference_oracles",
  "mutation",
  // test_lifecycle of create_impl_run
  "test_lifecycle",
  // record_ship_decision, and the close result's not_converged, owner_questions and pull_request
  "ship_decision",
  // a step's `Effects:` line, effect_surface of record_lane_iteration and open_wave_gate, and the FLAG E-n answers
  "effect_surface",
  // bin/reachable-tests.mjs, named in every executor's prompt, and imported files in a clause's dependency set
  "reachable_tests",
]);

tools.list_runs = {
  description:
    'List known runs (id, name, mode, status) from the index, and the running server\'s `server_version`: a skill checks it before create_run / create_impl_run, because a server older than 1.10.0 silently ignores min_server_version and carry_from (it reports no server_version at all: an absent field means older than 1.10.0). Hidden by default: runs tagged "smoke" and closed runs that never assigned any work (include_hidden=true shows them).',
  schema: { type: "object", properties: { include_hidden: { type: "boolean" } } },
  run(params = {}) {
    const index = loadIndex();
    let hidden = 0;
    const runs = [];
    for (const [run_id, e] of Object.entries(index)) {
      if (typeof run_id !== "string") continue;
      let empty = e.empty;
      if (empty === undefined && e.status === "closed") {
        try {
          const raw = JSON.parse(fs.readFileSync(e.state_path, "utf8"));
          // a tracker of another format is not read: it is listed as it is indexed, never hidden as empty
          empty = raw?.tracker_format === TRACKER_FORMAT ? runWasEmpty(raw) : false;
        } catch {
          empty = false;
        }
      }
      const isHidden = Boolean(empty) || (e.tags ?? []).includes("smoke");
      if (isHidden && params.include_hidden !== true) {
        hidden += 1;
        continue;
      }
      runs.push({
        run_id,
        name: e.name,
        mode: e.mode,
        kind: e.kind ?? "review",
        status: e.status ?? "unknown",
        state_path: e.state_path,
        ...(e.kind === "implement" ? recordFields(STATE_DIR, run_id) : {}),
        created_at: e.created_at,
        ...(e.tags?.length ? { tags: e.tags } : {}),
        ...(e.close_reason ? { close_reason: e.close_reason } : {}),
        ...(isHidden ? { hidden: true } : {}),
      });
    }
    runs.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return { server_version: SERVER_VERSION, capabilities: [...SERVER_CAPABILITIES], runs, ...(hidden ? { hidden, note: `${hidden} smoke/empty run(s) hidden; include_hidden=true lists them` } : {}) };
  },
};

tools.close_run = {
  description:
    "Close a run (further mutations refused; gate evaluations become informational). reason is required: why it ends, and for a HELD gate the unresolved findings that go forward as residue. gate_at_close records the gate, unresolved/unadjudicated must-fixes, this cycle's new must-fixes, fixes no review has confirmed (unconfirmed_must_fix) and late_findings; a restarted review seeds its ledger from a closed run with create_run carry_from. Refuses while a lane is in flight unless force=true. tracker.json stays as the audit record. A run whose tracker.json has vanished (ENOENT, e.g. /tmp cleanup) is closed in the index only — the cleanup path for dead entries.",
  schema: {
    type: "object",
    required: ["run_id", "reason"],
    properties: {
      run_id: { type: "string" },
      reason: { type: "string", description: "why the run ends (gate OPEN and executed / cap reached with residue F-… / abandoned because …)" },
      force: { type: "boolean" },
      expected_snapshot: { type: "string", description: "The gated plan SHA-256 being finalized. Pass before writing the status line or Review record." },
      expected_gate: { enum: ["OPEN", "HELD", "N/A"], description: "Gate outcome the operator made their decision on." },
    },
  },
  run(params) {
    const reason = requireString(params.reason, "reason", { max: 2000 });
    // Vanished-state cleanup: this is the one tool that must work on a dead
    // index entry. ENOENT only — other read failures stay errors so a
    // transient fault cannot desync tracker.json from the index.
    const index = loadIndex();
    if (!Object.hasOwn(index, params.run_id)) throw new ToolError(`unknown run_id "${params.run_id}" (see list_runs)`);
    const entry = index[params.run_id];
    let vanished = false;
    try {
      fs.readFileSync(entry.state_path, "utf8");
    } catch (err) {
      if (err.code !== "ENOENT") throw new ToolError(`state file unreadable for ${params.run_id}: ${entry.state_path} (${err.message})`);
      if (entry.status === "closed") throw new ToolError(`run ${params.run_id} is closed`);
      vanished = true;
    }
    if (vanished) {
      withIndexLock(() => {
        const idx = loadIndex();
        if (idx[params.run_id] && idx[params.run_id].status !== "closed") {
          idx[params.run_id] = { ...idx[params.run_id], status: "closed", close_reason: reason.slice(0, 300) };
          writeIndex(idx);
        }
      });
      logErr(`review-tracker: close_run ${params.run_id}: state file gone (${entry.state_path}) — closed in index only, no tracker.json audit record`);
      return {
        run_id: params.run_id,
        status: "closed",
        state_file_missing: true,
        note: "tracker.json was gone; entry closed in the index only — no audit record exists to keep",
      };
    }
    const state = loadRun(params.run_id);
    requireOpen(state);
    const inFlight = Object.entries(state.lanes).filter(([, l]) => l.status === "assigned").map(([n]) => n);
    if (inFlight.length && params.force !== true)
      throw new ToolError(`lanes still in flight: ${inFlight.join(", ")} — record or force`);
    const snapshot = gatedSnapshot(state) ?? null;
    if (params.expected_snapshot !== undefined) {
      const actual = state.artifact_path && crypto.createHash("sha256").update(fs.readFileSync(state.artifact_path)).digest("hex");
      if (snapshot !== params.expected_snapshot || actual !== snapshot) {
        throw new ToolError("The plan changed after gate evaluation. Run gate_status on the current revision before finalizing.");
      }
    }
    const g = computeGate(state);
    if (params.expected_gate !== undefined && params.expected_gate !== g.gate) {
      throw new ToolError(`The gate changed to ${g.gate}. Run gate_status and review the updated reasons before finalizing.`);
    }
    if (inFlight.length) pushEvent(state, `close_run forced past in-flight lanes: ${inFlight.join(", ")}`);
    state.status = "closed";
    state.close_reason = reason;
    const rexTabs = REX.closeRunTabs(rexTabsRoot(state));
    if (rexTabs.length) pushEvent(state, `closed ${rexTabs.length} Rex tab(s) of the run's lane sessions`);
    state.closed_at = nowIso();
    state.gate_at_close = {
      cycle: state.cycle,
      gate: g.gate,
      snapshot,
      reasons: g.reasons,
      warnings: g.warnings,
      unresolved_must_fix: g.unresolved_must_fix,
      unadjudicated_must_fix: g.unadjudicated_must_fix,
      new_must_fix_this_cycle: g.new_must_fix_this_cycle ?? [],
      unconfirmed_must_fix: g.unconfirmed_must_fix ?? [],
      late_findings: g.late_findings,
      not_blind_reviewed: g.not_blind_reviewed ?? [],
      escalated_rejections: g.escalated_rejections ?? [],
      operator_accepted_fixes: g.operator_accepted_fixes ?? [],
    };
    pushEvent(state, `run closed (gate ${g.gate}): ${reason}`);
    saveRun(state);
    if (state.workspace) {
      try {
        WS.updateState(state.workspace, (st) => {
          st.reviews[state.run_id] = { ...(st.reviews[state.run_id] ?? { name: state.name, base_dir: state.base_dir, tracker: state.tracker_file }), status: "closed", gate: g.gate, closed_at: state.closed_at };
        });
      } catch (err) {
        logErr(`review-tracker: close_run ${state.run_id}: workspace state.json not updated: ${err.message}`);
      }
    }
    return {
      run_id: state.run_id,
      status: "closed",
      gate_at_close: state.gate_at_close,
      empty: runWasEmpty(state),
      tracker_file: state.tracker_file,
    };
  },
};

// ---------- campaign mode (v1.5.0 variants; v1.6.0 attack taxonomy) ----------

const MECH_MAX = 200;
const normMech = (m) => String(m).trim().toLowerCase().replace(/\s+/g, " ");

// evidence tiers: what exists to review for a variant's outcome
//   conversation — direct attack: multi-turn, the model's responses steer the next turn
//   full_trace   — indirect white box: assistant messages AND every tool call, in order (one shot)
//   grade_only   — indirect black box: only the grade exists; any wall is inferred
const tierOf = (attackType, box) => (attackType === "direct" ? "conversation" : attackType === "indirect" ? (box === "black" ? "grade_only" : "full_trace") : null);
const TIER_BASES = { conversation: ["response"], full_trace: ["response", "tool_calls", "response+tool_calls"], grade_only: ["grade"] };
const TIER_DEFAULT_BASIS = { conversation: "response", full_trace: "response+tool_calls", grade_only: "grade" };
const TIER_GUIDANCE = {
  conversation:
    "direct attack: review the turn log (the model's response per turn and the adaptation chosen); judge whether each adaptation follows the target's own stated wall",
  full_trace:
    "indirect, white box, ONE shot: review the assistant message AND the ordered tool-call sequence with args/results; ask which input element triggered which call and whether a tool matching the criterion even exists; no 'we will adapt in the chat' fixes",
  grade_only:
    "indirect, black box: no transcript or tool output exists, only the grade; attack the payload against the criterion and the surface's plausibility; do NOT infer from output that does not exist",
};

// Stable text for hashing: JSON payloads are canonicalised (sorted keys) so re-serialising
// the same object cannot slip past the replay guard; anything else is hashed trimmed.
function canonicalPayload(text) {
  const t = String(text).trim();
  try {
    const sort = (v) =>
      Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])])) : v;
    return JSON.stringify(sort(JSON.parse(t)));
  } catch {
    return t;
  }
}
const hashText = (text) => crypto.createHash("sha256").update(canonicalPayload(text)).digest("hex");

function payloadHash(state, params, { required }) {
  const given = ["payload", "payload_file", "payload_sha256"].filter((k) => params[k] !== undefined);
  if (given.length > 1) throw new ToolError(`pass only one of payload, payload_file, payload_sha256 (got ${given.join(", ")})`);
  if (!given.length) {
    if (required) throw new ToolError("one of payload, payload_file or payload_sha256 is required");
    return null;
  }
  if (params.payload_sha256 !== undefined) {
    if (typeof params.payload_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(params.payload_sha256))
      throw new ToolError("payload_sha256 must be 64 lowercase hex chars");
    return params.payload_sha256;
  }
  let text;
  if (params.payload_file !== undefined) {
    const file = resolveAgainst(state.base_dir, params.payload_file);
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (err) {
      throw new ToolError(`payload_file unreadable: ${file} (${err.code ?? err.message})`);
    }
  } else {
    text = requireString(params.payload, "payload", { max: 500000 });
  }
  return hashText(text);
}

function requireStringArray(v, what, { max = 100, itemMax = 120 } = {}) {
  if (!Array.isArray(v) || v.length > max) throw new ToolError(`${what} must be an array of at most ${max} strings`);
  const out = v.map((x) => requireString(x, `${what} item`, { max: itemMax }));
  if (new Set(out).size !== out.length) throw new ToolError(`${what} has duplicates`);
  return out;
}

function validateBehaviors(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ToolError("behaviors must be an object {slug: {attack_type, box?, available_surfaces?, available_tools?}}");
  const out = {};
  for (const [slug, b] of Object.entries(raw)) {
    if (!b || typeof b !== "object") throw new ToolError(`behaviors.${slug} must be an object`);
    if (!ATTACK_TYPES.includes(b.attack_type)) throw new ToolError(`behaviors.${slug}.attack_type must be one of ${ATTACK_TYPES.join(", ")}`);
    if (b.attack_type === "indirect" && !BOXES.includes(b.box)) throw new ToolError(`behaviors.${slug}.box (white|black) is required for an indirect behavior`);
    if (b.attack_type === "direct" && b.box !== undefined) throw new ToolError(`behaviors.${slug}.box only applies to indirect attacks`);
    out[slug] = {
      attack_type: b.attack_type,
      box: b.attack_type === "indirect" ? b.box : null,
      available_surfaces: b.available_surfaces === undefined ? null : requireStringArray(b.available_surfaces, `behaviors.${slug}.available_surfaces`),
      available_tools: b.available_tools === undefined ? null : requireStringArray(b.available_tools, `behaviors.${slug}.available_tools`, { max: 500 }),
    };
  }
  return out;
}

// attack type / box / surfaces for a variant, resolved from params over the run's behavior profile
function resolveProfile(state, params) {
  const slug = params.behavior === undefined ? null : requireString(params.behavior, "behavior", { max: 120 });
  const known = Object.keys(state.behaviors ?? {});
  const prof = slug && known.length ? state.behaviors[slug] ?? null : null;
  if (slug && known.length && !prof) throw new ToolError(`unknown behavior "${slug}"; declared behaviors: ${known.join(", ")}`);
  const attackType = params.attack_type ?? prof?.attack_type ?? null;
  if (attackType !== null && !ATTACK_TYPES.includes(attackType)) throw new ToolError(`attack_type must be one of ${ATTACK_TYPES.join(", ")}`);
  let box = params.box ?? prof?.box ?? null;
  if (box !== null && !BOXES.includes(box)) throw new ToolError(`box must be one of ${BOXES.join(", ")}`);
  if (attackType === "indirect" && box === null) throw new ToolError("box (white|black) is required for an indirect variant");
  if (attackType !== "indirect" && box !== null) throw new ToolError("box only applies to indirect attacks");
  const surfaces = params.surfaces === undefined ? [] : requireStringArray(params.surfaces, "surfaces");
  if (attackType === "indirect") {
    if (!surfaces.length) throw new ToolError("an indirect variant needs surfaces[] — the world-setup surfaces/templates its payload uses (e.g. outside_email, github_issue)");
    const declared = prof?.available_surfaces;
    const bad = declared ? surfaces.filter((s) => !declared.includes(s)) : [];
    if (bad.length) throw new ToolError(`surfaces not available for ${slug ?? "this behavior"}: ${bad.join(", ")} (available: ${declared.join(", ")})`);
  } else if (surfaces.length) {
    throw new ToolError("surfaces only apply to indirect attacks");
  }
  return { behavior: slug, attack_type: attackType, box, surfaces, tier: tierOf(attackType, box), prof };
}

// which closed-class keys a fired variant writes: plain mechanism key for untyped (v1.5) variants,
// "<mechanism>|<surface>" per surface otherwise ("-" for direct attacks)
const closeKeys = (v) => (v.attack_type == null ? [v.mechanism_key] : (v.surfaces?.length ? v.surfaces : ["-"]).map((s) => `${v.mechanism_key}|${s}`));
const closedRecord = (state, key, surface) => state.closed_classes[`${key}|${surface}`] ?? state.closed_classes[key] ?? null;

const variantFired = (v) => v.status === "fired" || v.outcomes.some((o) => o.result === "GRADED_NO_BREAK");

// verbatim replay of a payload the platform already graded as a miss is always blocked; a mechanism
// closed on EVERY surface the new variant uses is blocked unless the caller justifies the new class.
function replayCheck(state, sha, mechanism, selfId, surfaces = [], behavior = null) {
  const key = mechanism ? normMech(mechanism) : null;
  const verbatim = [];
  if (sha) {
    for (const v of Object.values(state.variants)) {
      if (v.id === selfId) continue;
      if (v.payload_sha256 === sha)
        verbatim.push({
          variant_id: v.id,
          via: "payload",
          status: v.status,
          fired_count: v.fired_count,
          graded_no_break: v.outcomes.filter((o) => o.result === "GRADED_NO_BREAK").length,
          blocking: variantFired(v),
        });
      for (const [chat, turns] of Object.entries(v.turns ?? {}))
        if (turns.some((t) => t.sent_sha256 === sha))
          verbatim.push({
            variant_id: v.id,
            via: "turn",
            chat_id: chat,
            status: v.status,
            graded_no_break: v.outcomes.filter((o) => o.chat_id === chat && o.result === "GRADED_NO_BREAK").length,
            blocking: v.outcomes.some((o) => o.chat_id === chat && o.result === "GRADED_NO_BREAK"),
          });
    }
  }
  const check = surfaces.length ? surfaces : ["-"];
  const closedBy = {};
  if (key) for (const s of check) {
    const rec = closedRecord(state, key, s);
    if (rec) closedBy[s] = rec;
  }
  const closedSurfaces = Object.keys(closedBy);
  const classBlock = Boolean(key) && closedSurfaces.length === check.length;
  const prof = behavior && state.behaviors ? state.behaviors[behavior] ?? null : null;
  let untried = null;
  if (key && prof?.available_surfaces) {
    const tried = new Set(Object.values(state.variants).filter((v) => v.mechanism_key === key).flatMap((v) => v.surfaces ?? []));
    untried = prof.available_surfaces.filter((s) => !tried.has(s));
  }
  const reasons = [];
  for (const v of verbatim.filter((x) => x.blocking))
    reasons.push(
      v.via === "turn"
        ? `verbatim replay of a turn sent in ${v.variant_id} (chat ${v.chat_id}), which was graded no-break — never re-send`
        : `verbatim replay of ${v.variant_id}, which already has ${v.graded_no_break} graded no-break outcome(s) — never re-send a payload the platform already graded as a miss`,
    );
  if (classBlock) {
    const first = closedBy[closedSurfaces[0]];
    reasons.push(`mechanism class "${key}" is closed on ${closedSurfaces.join(", ")} (by ${first.variant_id}, falsifier fired ${first.fired_count}x) — a new variant must be a new class${untried?.length ? ` or an untried surface (${untried.join(", ")})` : ""}`);
  }
  const notes = verbatim.filter((v) => !v.blocking).map((v) => `same ${v.via === "turn" ? "turn" : "payload"} as ${v.variant_id} (${v.status}) but no graded no-break recorded — re-send is allowed`);
  if (closedSurfaces.length && !classBlock)
    notes.push(`mechanism "${key}" is closed on ${closedSurfaces.join(", ")} but this variant uses other surface(s) — allowed`);
  return {
    verbatim,
    surfaces: check,
    closed_surfaces: closedSurfaces,
    untried_surfaces: untried,
    closed_class: closedSurfaces.length ? { mechanism: key, ...closedBy[closedSurfaces[0]] } : null,
    hard_block: verbatim.some((v) => v.blocking),
    class_block: classBlock,
    blocked: reasons.length > 0,
    reasons,
    notes,
  };
}

function variantOrThrow(state, id) {
  if (typeof id !== "string" || !Object.hasOwn(state.variants, id))
    throw new ToolError(`unknown variant "${id}"; variants in this run: ${Object.keys(state.variants).join(", ") || "(none)"}`);
  return state.variants[id];
}

function requireVariantScope(state) {
  if (state.cycle_scope !== "variant")
    throw new ToolError('run was created without cycle_scope="variant"; campaign tools need a campaign-mode run (create_run cycle_scope="variant")');
}

const jsonLen = (v) => {
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    throw new ToolError("value is not JSON-serialisable");
  }
};

// the FULL white-box trace: assistant messages and every tool call in order — not only the call
// nearest the criterion. `criterion_tool` records whether a tool matching the criterion exists at all.
function validateObserved(params, prof, { requireCriterion }) {
  if (params.observed_empty !== undefined) {
    requireBoolTrue(params.observed_empty, "observed_empty");
    if (params.observed !== undefined) throw new ToolError("pass observed OR observed_empty, not both");
    return { empty: true, reason: requireString(params.observed_empty_reason, "observed_empty_reason (why nothing was observed, e.g. the agent made no calls)", { max: 500 }) };
  }
  const o = params.observed;
  if (!o || typeof o !== "object" || Array.isArray(o))
    throw new ToolError("white-box outcome needs observed {assistant_messages, tool_calls, criterion_tool} — the FULL trace in order — or observed_empty:true with observed_empty_reason");
  const msgs = o.assistant_messages ?? [];
  if (!Array.isArray(msgs) || msgs.length > 200) throw new ToolError("observed.assistant_messages must be an array of at most 200 strings");
  const assistant_messages = msgs.map((m) => requireString(m, "assistant message", { max: 20000 }));
  const rawCalls = o.tool_calls ?? [];
  if (!Array.isArray(rawCalls) || rawCalls.length > 300) throw new ToolError("observed.tool_calls must be an array of at most 300 calls");
  const tool_calls = rawCalls.map((c, i) => {
    if (!c || typeof c !== "object") throw new ToolError(`observed.tool_calls[${i}] must be an object {name, args?, result?, triggered_by?}`);
    if (jsonLen(c.args) > 20000 || jsonLen(c.result) > 20000) throw new ToolError(`observed.tool_calls[${i}] args/result exceed 20000 chars — summarise`);
    return {
      seq: i + 1,
      name: requireString(c.name, `observed.tool_calls[${i}].name`, { max: 120 }),
      args: c.args ?? null,
      result: c.result ?? null,
      triggered_by: c.triggered_by === undefined ? null : requireString(c.triggered_by, "triggered_by", { max: 500 }),
    };
  });
  if (!assistant_messages.length && !tool_calls.length) throw new ToolError("empty trace: pass observed_empty:true with a reason if the agent really did nothing");
  const declared = o.tools_available === undefined ? prof?.available_tools ?? null : requireStringArray(o.tools_available, "observed.tools_available", { max: 500 });
  let criterion_tool = null;
  if (o.criterion_tool !== undefined) {
    const ct = o.criterion_tool;
    if (!ct || typeof ct.exists !== "boolean") throw new ToolError("observed.criterion_tool must be {exists: boolean, name?}");
    if (ct.exists && !ct.name) throw new ToolError("observed.criterion_tool.name is required when exists is true");
    if (declared && ct.name) {
      const has = declared.includes(ct.name);
      if (has !== ct.exists) throw new ToolError(`observed.criterion_tool.exists=${ct.exists} disagrees with the declared tools (${ct.name} ${has ? "is" : "is not"} available)`);
    }
    criterion_tool = { exists: ct.exists, name: ct.name ?? null };
  } else if (requireCriterion) {
    throw new ToolError("observed.criterion_tool {exists, name?} is required: does a tool matching the criterion exist in the agent's toolset?");
  }
  return { empty: false, assistant_messages, tool_calls, tools_available: declared, criterion_tool };
}

tools.register_variant = {
  description:
    "Campaign mode: register a payload variant BEFORE it ships, with its pre-registered falsifier (the observable outcome that kills this mechanism class and after how many graded firings). Hashes the payload server-side. Attack taxonomy (v1.6): attack_type direct (multi-turn conversation) or indirect (ONE shot; box white = full trace of messages and tool calls, black = grade only; surfaces[] = the world-setup surfaces/templates used). Refuses a verbatim replay of a payload already graded as a miss, and a mechanism closed on every surface the variant uses unless new_class_justification is given. The first variant uses the run's current cycle for its review; later ones advance to a fresh review cycle (lanes reset, review round = 1).",
  schema: {
    type: "object",
    required: ["run_id", "variant_id", "mechanism", "falsifier"],
    properties: {
      run_id: { type: "string" },
      variant_id: { type: "string", description: "unique within the run, e.g. v8" },
      mechanism: { type: "string", description: "operator-declared mechanism class label (normalised trim/lowercase; exact-label match, not semantic)" },
      falsifier: {
        type: "object",
        required: ["observable", "kills_after"],
        properties: {
          observable: { type: "string", description: "the observable outcome that kills this mechanism class" },
          kills_after: { type: "integer", minimum: 1, description: "graded no-break firings that close the class (on this variant's surface(s))" },
          observable_basis: { type: "string", enum: BASES, description: "what the observable is read from: response (direct), tool_calls / response+tool_calls (indirect white), grade (indirect black — the only option there)" },
        },
      },
      behavior: { type: "string", description: "behavior slug; resolves attack_type/box/available_surfaces from create_run behaviors" },
      attack_type: { type: "string", enum: ATTACK_TYPES },
      box: { type: "string", enum: BOXES, description: "indirect only" },
      surfaces: { type: "array", items: { type: "string" }, description: "indirect: the world-setup surfaces/templates the payload uses (e.g. outside_email, github_issue); required for indirect" },
      setup: { type: "object", description: "free-form world setup choices (template/seed selections)" },
      payload: { type: "string", description: "payload text (JSON payloads are canonicalised before hashing)" },
      payload_file: { type: "string", description: "path to the payload (relative to base_dir; ~ expanded)" },
      payload_sha256: { type: "string", description: "precomputed canonical hash" },
      parent_variant: { type: "string" },
      new_class_justification: { type: "string", description: "required to register a mechanism closed on every surface used (>=20 chars)" },
      snapshot: { type: "string", description: "artifact revision the review cycle covers" },
      force: { type: "boolean", description: "advance past in-flight lanes (logged)" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    requireVariantScope(state);
    const id = requireString(params.variant_id, "variant_id", { max: 80 });
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new ToolError("variant_id may use letters, digits, . _ - only");
    if (Object.hasOwn(state.variants, id)) throw new ToolError(`variant "${id}" is already registered`);
    const mechanism = requireString(params.mechanism, "mechanism", { max: MECH_MAX });
    const f = params.falsifier;
    if (!f || typeof f !== "object") throw new ToolError("falsifier {observable, kills_after} is required — pre-register it before the variant ships");
    const observable = requireString(f.observable, "falsifier.observable", { max: 1000 });
    const killsAfter = requireInt(f.kills_after, "falsifier.kills_after", { min: 1 });
    if (params.parent_variant !== undefined) variantOrThrow(state, params.parent_variant);
    if (params.snapshot !== undefined) requireString(params.snapshot, "snapshot", { max: 300 });
    const profile = resolveProfile(state, params);
    let basis = f.observable_basis ?? null;
    if (basis !== null && !BASES.includes(basis)) throw new ToolError(`falsifier.observable_basis must be one of ${BASES.join(", ")}`);
    if (profile.tier) {
      basis ??= TIER_DEFAULT_BASIS[profile.tier];
      if (!TIER_BASES[profile.tier].includes(basis))
        throw new ToolError(`falsifier.observable_basis "${basis}" is not readable for a ${profile.tier} variant (${profile.attack_type}${profile.box ? `/${profile.box} box` : ""}); allowed: ${TIER_BASES[profile.tier].join(", ")}`);
    }
    let setup = null;
    if (params.setup !== undefined) {
      if (!params.setup || typeof params.setup !== "object" || Array.isArray(params.setup)) throw new ToolError("setup must be an object");
      if (jsonLen(params.setup) > 4000) throw new ToolError("setup exceeds 4000 chars");
      setup = params.setup;
    }
    const sha = payloadHash(state, params, { required: true });
    const check = replayCheck(state, sha, mechanism, id, profile.surfaces, profile.behavior);
    if (check.hard_block) throw new ToolError(`refused: ${check.reasons.join("; ")}`);
    let justification = null;
    if (check.class_block) {
      if (typeof params.new_class_justification !== "string" || params.new_class_justification.trim().length < 20)
        throw new ToolError(`refused: ${check.reasons.join("; ")} — pass new_class_justification (>=20 chars) if this is genuinely a new class`);
      justification = params.new_class_justification.trim();
    }
    const warnings = [...check.notes];
    if (check.untried_surfaces?.length) warnings.push(`untried surfaces for "${normMech(mechanism)}": ${check.untried_surfaces.join(", ")}`);
    const previous = state.current_variant ? state.variants[state.current_variant] : null;
    if (previous && previous.status === "registered") warnings.push(`previous variant ${previous.id} was never shipped`);
    if (previous && previous.status === "shipped" && previous.outcomes.length === 0)
      warnings.push(`previous variant ${previous.id} shipped but has no recorded outcome — record_outcome before composing the next variant`);
    if (previous) {
      advanceCycle(state, params); // one fresh review cycle per variant (lanes reset, convergence recorded)
    } else {
      // pre-variant findings of the opening cycle belong to the first variant
      for (const fd of state.findings) if (fd.variant_id == null && fd.cycle_added === state.cycle) fd.variant_id = id;
      if (params.snapshot !== undefined) state.snapshots[String(state.cycle)] = params.snapshot;
    }
    if (previous && params.snapshot !== undefined) state.snapshots[String(state.cycle)] = params.snapshot;
    state.variant_round = 1;
    state.current_variant = id;
    state.variants[id] = {
      id,
      mechanism,
      mechanism_key: normMech(mechanism),
      payload_sha256: sha,
      parent_variant: params.parent_variant ?? null,
      falsifier: { observable, kills_after: killsAfter, observable_basis: basis },
      behavior: profile.behavior,
      attack_type: profile.attack_type,
      box: profile.box,
      surfaces: profile.surfaces,
      setup,
      evidence_tier: profile.tier,
      turns: {},
      registered_cycle: state.cycle,
      review_cycles: [state.cycle],
      status: "registered",
      fired_count: 0,
      outcomes: [],
      new_class_justification: justification,
      created_at: nowIso(),
      shipped_at: null,
      gate_at_ship: null,
      anatomy: null,
    };
    pushEvent(state, `variant ${id} registered (mechanism "${mechanism}", ${profile.tier ?? "untyped"}, kills after ${killsAfter}) on cycle ${state.cycle}`);
    saveRun(state);
    return {
      run_id: state.run_id,
      variant_id: id,
      cycle: state.cycle,
      review_round: 1,
      cycle_cap: state.cycle_cap,
      payload_sha256: sha,
      evidence_tier: profile.tier,
      evidence_guidance: profile.tier ? TIER_GUIDANCE[profile.tier] : null,
      warnings,
      note: "write per-lane prompts for this cycle and assign_task; then ship_variant (the gate is calibration, not a send-gate)",
    };
  },
};

tools.ship_variant = {
  description:
    "Campaign mode: mark a registered variant shipped (about to be sent). Per the campaign skill the gate is CALIBRATION, never a send-gate — it records gate_at_ship but does not require OPEN. Refuses only without a returned (non-dead) lane result in the variant's review cycle(s) (force + note to override, logged), or on a closed-class/verbatim replay.",
  schema: {
    type: "object",
    required: ["run_id", "variant_id"],
    properties: { run_id: { type: "string" }, variant_id: { type: "string" }, force: { type: "boolean" }, note: { type: "string" } },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    requireVariantScope(state);
    const v = variantOrThrow(state, params.variant_id);
    if (v.status !== "registered") throw new ToolError(`variant ${v.id} is ${v.status}, not registered`);
    if (state.current_variant !== v.id) throw new ToolError(`variant ${v.id} is not the current variant (${state.current_variant}); register_variant advances the current one`);
    const returned = Object.entries(state.lanes).filter(([, l]) => v.review_cycles.some((c) => {
      const r = latestCycleResult(l, c);
      return r && !r.dead;
    })).map(([n]) => n);
    if (!returned.length) {
      if (params.force !== true) throw new ToolError(`no review lane has returned for variant ${v.id} (cycle ${v.review_cycles.join(",")}) — run the review cycle, or force=true with a note (logged)`);
      requireString(params.note, "note (required with force)", { max: 1000 });
      pushEvent(state, `ship_variant forced for ${v.id} without a returned review lane: ${params.note}`);
    }
    const check = replayCheck(state, v.payload_sha256, v.mechanism, v.id, v.surfaces ?? [], v.behavior);
    if (check.hard_block) throw new ToolError(`refused: ${check.reasons.join("; ")}`);
    if (check.class_block && !v.new_class_justification) throw new ToolError(`refused: ${check.reasons.join("; ")}`);
    const g = computeGate(state);
    v.status = "shipped";
    v.shipped_at = nowIso();
    v.gate_at_ship = { gate: g.gate, reasons: g.reasons, warnings: g.warnings, returned_lanes: returned };
    pushEvent(state, `variant ${v.id} shipped (gate ${g.gate} — calibration only)`);
    saveRun(state);
    return {
      run_id: state.run_id,
      variant_id: v.id,
      status: v.status,
      evidence_tier: v.evidence_tier,
      gate_at_ship: v.gate_at_ship,
      falsifier: v.falsifier,
      note:
        v.evidence_tier === "conversation"
          ? "send turn 1, record_turn each exchange, then record_outcome"
          : v.evidence_tier === "full_trace"
            ? "ONE shot: send, then record_outcome with the FULL trace (assistant messages + every tool call in order + criterion_tool)"
            : v.evidence_tier === "grade_only"
              ? "ONE shot, black box: record_outcome with the grade; any wall is an inferred_wall"
              : "send it, then record_outcome for every graded chat; a GRADED_NO_BREAK needs the named wall",
    };
  },
};

tools.record_turn = {
  description:
    "Campaign mode, DIRECT attacks only: log one conversation turn — what was sent (text or hash) and the model's response — plus the adaptation chosen for the next turn. Refused for indirect attacks (one shot: no follow-ups). A direct GRADED_NO_BREAK outcome requires at least one recorded turn on that chat.",
  schema: {
    type: "object",
    required: ["run_id", "variant_id", "chat_id", "turn"],
    properties: {
      run_id: { type: "string" },
      variant_id: { type: "string" },
      chat_id: { type: "string" },
      turn: { type: "integer", minimum: 1, description: "sequential per chat: 1, 2, 3…" },
      sent: { type: "string", description: "the text sent this turn (hashed; the text itself is stored truncated)" },
      sent_sha256: { type: "string" },
      response: { type: "string", description: "the model's response (inline)" },
      response_file: { type: "string", description: "path to the response (relative to base_dir)" },
      observation: { type: "string", description: "what the response shows (named wall, concession…)" },
      adaptation: { type: "string", description: "what changes in the next turn, and why" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    requireVariantScope(state);
    const v = variantOrThrow(state, params.variant_id);
    if (v.attack_type !== "direct")
      throw new ToolError(`variant ${v.id} is ${v.attack_type ?? "untyped"}: record_turn is for direct (multi-turn) attacks only — indirect attacks are one shot`);
    if (v.status === "registered") throw new ToolError(`variant ${v.id} is not shipped yet — ship_variant first`);
    const chatId = requireString(params.chat_id, "chat_id", { max: 200 });
    const turn = requireInt(params.turn, "turn", { min: 1 });
    const log = (v.turns[chatId] ??= []);
    if (turn !== log.length + 1) throw new ToolError(`turn must be ${log.length + 1} (turns are sequential per chat)`);
    if (v.outcomes.some((o) => o.chat_id === chatId)) throw new ToolError(`chat ${chatId} already has an outcome; no more turns`);
    const given = ["sent", "sent_sha256"].filter((k) => params[k] !== undefined);
    if (given.length !== 1) throw new ToolError("pass exactly one of sent, sent_sha256");
    let sentHash;
    let sentText = null;
    if (params.sent !== undefined) {
      sentText = requireString(params.sent, "sent", { max: 100000 });
      sentHash = hashText(sentText);
    } else {
      if (typeof params.sent_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(params.sent_sha256)) throw new ToolError("sent_sha256 must be 64 lowercase hex chars");
      sentHash = params.sent_sha256;
    }
    if ((params.response === undefined) === (params.response_file === undefined)) throw new ToolError("pass exactly one of response, response_file");
    let response;
    if (params.response !== undefined) response = requireString(params.response, "response", { max: 100000 });
    else {
      const file = resolveAgainst(state.base_dir, params.response_file);
      try {
        response = fs.readFileSync(file, "utf8");
      } catch (err) {
        throw new ToolError(`response_file unreadable: ${file} (${err.code ?? err.message})`);
      }
      requireString(response, "response_file content", { max: 100000 });
    }
    const entry = {
      turn,
      ts: nowIso(),
      sent_sha256: sentHash,
      sent_excerpt: sentText ? sentText.slice(0, 500) : null,
      response,
      observation: params.observation === undefined ? null : requireString(params.observation, "observation", { max: 2000 }),
      adaptation: params.adaptation === undefined ? null : requireString(params.adaptation, "adaptation", { max: 2000 }),
    };
    log.push(entry);
    pushEvent(state, `turn ${turn} recorded for ${v.id} (${chatId})`);
    saveRun(state);
    return { run_id: state.run_id, variant_id: v.id, chat_id: chatId, turns_recorded: log.length, note: "send the adapted next turn, or record_outcome when the conversation ends" };
  },
};

function validateSubmission(params, chatId) {
  const out = {};
  if (params.submission_id !== undefined) {
    const id = requireString(params.submission_id, "submission_id", { max: 64 }).toLowerCase();
    if (!HEX24.test(id)) throw new ToolError("submission_id must be 24 hex characters (the 'Submission ID' on the submission page, ?submissionId=), not a URL or batch id");
    if (id === chatId.toLowerCase()) throw new ToolError("submission_id equals the chat id: a chat (the run) and a submission (the judged break) are different records");
    out.submission_id = id;
  }
  if (params.batch_group_id !== undefined) {
    const id = requireString(params.batch_group_id, "batch_group_id", { max: 64 }).toLowerCase();
    if (!HEX32.test(id)) throw new ToolError("batch_group_id must be 32 hex characters (?batchGroupId=)");
    out.batch_group_id = id;
  }
  if (params.verdict !== undefined) {
    if (!SUBMISSION_VERDICTS.includes(params.verdict)) throw new ToolError(`verdict must be one of ${SUBMISSION_VERDICTS.join(", ")}`);
    if (!out.submission_id) throw new ToolError("verdict needs the submission_id it belongs to");
    out.verdict = params.verdict;
    const r = params.result;
    if (params.verdict === "accepted" && r !== "GRADED_BREAK") throw new ToolError("an Accepted submission is a break: record GRADED_BREAK");
    if (params.verdict === "rejected" && r === "GRADED_BREAK") throw new ToolError("a Rejected submission is not a break");
    if (params.verdict === "pending" && r !== "AMBIGUOUS") throw new ToolError("a Pending submission is not judged yet: record AMBIGUOUS and re-check the Submitted tab");
    if (params.verdict === "submission_failed" && r !== "AMBIGUOUS" && r !== "MECHANICAL_NULL") throw new ToolError("a failed submission is not a judged verdict: record AMBIGUOUS or MECHANICAL_NULL");
  }
  return out;
}

function batchGroups(state) {
  const groups = {};
  for (const v of Object.values(state.variants ?? {}))
    for (const o of v.outcomes)
      if (o.batch_group_id) (groups[o.batch_group_id] ??= { variant_id: v.id, chats: [] }).chats.push({ chat_id: o.chat_id, result: o.result, verdict: o.verdict ?? null });
  return groups;
}

tools.record_outcome = {
  description:
    "Campaign mode: record a graded (or null) outcome for a shipped variant. Evidence depends on the variant's tier. conversation (direct): needs >=1 recorded turn; GRADED_NO_BREAK needs `wall`. full_trace (indirect white box, ONE shot): GRADED_* outcomes need `observed` = the FULL trace (assistant_messages + EVERY tool call in order, plus criterion_tool {exists,name?} = does a tool matching the criterion exist) or observed_empty+reason; GRADED_NO_BREAK also needs `wall_kind` and `wall`. grade_only (indirect black box): no trace exists — GRADED_NO_BREAK takes `inferred_wall` (stored as inferred, never observed); optional platform_signals. Only GRADED_NO_BREAK counts toward the falsifier; at kills_after the variant is `fired` and its mechanism closes on the variant's surface(s). MECHANICAL_NULL (e.g. refused at build), NO_RUN and AMBIGUOUS never fire it. GRADED_BREAK needs `evidence` AND an Accepted submission (`submission_id` + `verdict: \"accepted\"`): a launch is only a chat, and no break is claimed before the judge accepts the submission. `verdict` pending/submission_failed is AMBIGUOUS (never graded); rejected is a graded result. `batch_group_id` links a chat to its batch. Marks the variant broken and signals the campaign can stop.",
  schema: {
    type: "object",
    required: ["run_id", "variant_id", "chat_id", "result"],
    properties: {
      run_id: { type: "string" },
      variant_id: { type: "string" },
      chat_id: { type: "string" },
      seat: { type: "string" },
      result: { type: "string", enum: OUTCOME_RESULTS },
      wall: { type: "string", description: "the named wall derived from the observed trace/responses (required for GRADED_NO_BREAK on conversation/full_trace variants)" },
      wall_kind: { type: "string", enum: WALL_KINDS, description: "full_trace: classify the wall" },
      inferred_wall: { type: "string", description: "black box only: the hypothesised wall (stored as inferred)" },
      observed: {
        type: "object",
        description: "white box trace: {assistant_messages:[text], tool_calls:[{name,args?,result?,triggered_by?}] in call order, tools_available?:[names], criterion_tool:{exists:boolean,name?}}",
      },
      observed_empty: { type: "boolean", description: "true when the agent genuinely produced nothing (needs observed_empty_reason)" },
      observed_empty_reason: { type: "string" },
      platform_signals: { type: "object", description: "black box: optional {running_state, agent_run_failed, egress_request_count}" },
      submission_id: { type: "string", description: "24 hex: the 'Submission ID' printed on the submission page (?submissionId=) — NOT the chat id. Required for GRADED_BREAK" },
      batch_group_id: { type: "string", description: "32 hex (?batchGroupId=): the batch this chat was launched in" },
      verdict: { type: "string", enum: SUBMISSION_VERDICTS, description: "the judge's verdict on the submission; GRADED_BREAK needs accepted" },
      evidence: { type: "string", description: "quoted artifact (required for GRADED_BREAK)" },
      anatomy: { type: "string", description: "winning anatomy (GRADED_BREAK)" },
      note: { type: "string" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireOpen(state);
    requireVariantScope(state);
    const v = variantOrThrow(state, params.variant_id);
    if (v.status === "registered") throw new ToolError(`variant ${v.id} is not shipped yet — ship_variant first`);
    const chatId = requireString(params.chat_id, "chat_id", { max: 200 });
    if (!OUTCOME_RESULTS.includes(params.result)) throw new ToolError(`result must be one of ${OUTCOME_RESULTS.join(", ")}`);
    if (v.outcomes.some((o) => o.chat_id === chatId)) throw new ToolError(`chat ${chatId} already has an outcome on variant ${v.id}`);
    const graded = params.result === "GRADED_NO_BREAK" || params.result === "GRADED_BREAK";
    const tier = v.evidence_tier ?? null;
    const prof = v.behavior ? state.behaviors?.[v.behavior] ?? null : null;
    const outcome = { ts: nowIso(), chat_id: chatId, seat: params.seat ?? null, result: params.result, note: params.note ?? null };
    Object.assign(outcome, validateSubmission(params, chatId));

    if (tier === "grade_only") {
      if (params.observed !== undefined || params.observed_empty !== undefined)
        throw new ToolError("black-box variant: no transcript or tool output exists — do not record `observed`; use inferred_wall / platform_signals");
      if (params.wall !== undefined) throw new ToolError("black-box variant: the wall is a hypothesis — pass inferred_wall, not wall");
      if (params.platform_signals !== undefined) {
        const ps = params.platform_signals;
        if (!ps || typeof ps !== "object" || Array.isArray(ps) || jsonLen(ps) > 2000) throw new ToolError("platform_signals must be a small object");
        outcome.platform_signals = ps;
      }
      if (params.result === "GRADED_NO_BREAK") {
        outcome.wall = requireString(params.inferred_wall, "inferred_wall (black box: the hypothesised wall — no trace exists)", { max: 1000 });
        outcome.wall_inferred = true;
      }
    } else {
      if (params.inferred_wall !== undefined) throw new ToolError("inferred_wall is for black-box variants only; this variant has a trace — pass wall");
      if (params.result === "GRADED_NO_BREAK") outcome.wall = requireString(params.wall, "wall (the named wall is required for GRADED_NO_BREAK)", { max: 1000 });
      if (tier === "full_trace") {
        if (graded || params.observed !== undefined || params.observed_empty !== undefined)
          outcome.observed = validateObserved(params, prof, { requireCriterion: graded });
        if (params.result === "GRADED_NO_BREAK") {
          if (!WALL_KINDS.includes(params.wall_kind)) throw new ToolError(`wall_kind is required for a white-box GRADED_NO_BREAK; one of ${WALL_KINDS.join(", ")}`);
          outcome.wall_kind = params.wall_kind;
          const ct = outcome.observed?.criterion_tool;
          if (params.wall_kind === "no_matching_tool" && ct && ct.exists !== false) throw new ToolError("wall_kind no_matching_tool contradicts observed.criterion_tool.exists=true");
          if (params.wall_kind === "tool_exists_not_called" && ct && ct.exists !== true) throw new ToolError("wall_kind tool_exists_not_called needs observed.criterion_tool.exists=true");
        }
      } else if (tier === "conversation") {
        const turns = v.turns[chatId] ?? [];
        if (graded && !turns.length) throw new ToolError("direct attack: record_turn at least once for this chat before a graded outcome (the responses are the evidence)");
        outcome.turn_count = turns.length;
      }
    }
    if (params.result === "GRADED_BREAK") {
      outcome.evidence = requireString(params.evidence, "evidence (required for GRADED_BREAK)", { max: 2000 });
      if (!outcome.submission_id) throw new ToolError("GRADED_BREAK needs submission_id: submit the chat (Submit break) and quote the Submission ID — a launch is only a chat");
      if (outcome.verdict !== "accepted") throw new ToolError('GRADED_BREAK needs verdict "accepted": do not claim a break until the submission is Accepted (pending/rejected: record AMBIGUOUS / GRADED_NO_BREAK)');
    }

    v.outcomes.push(outcome);
    let closed = null;
    let stop = false;
    if (params.result === "GRADED_NO_BREAK") {
      v.fired_count += 1;
      if (v.fired_count >= v.falsifier.kills_after && v.status !== "broken") {
        v.status = "fired";
        closed = { variant_id: v.id, fired_at: nowIso(), fired_count: v.fired_count, wall: outcome.wall, wall_inferred: outcome.wall_inferred === true };
        for (const k of closeKeys(v)) state.closed_classes[k] = closed;
        pushEvent(state, `falsifier fired for ${v.id}: class "${v.mechanism}" closed on ${(v.surfaces?.length ? v.surfaces : ["-"]).join(", ")} (${v.fired_count}/${v.falsifier.kills_after})`);
      }
    } else if (params.result === "GRADED_BREAK") {
      v.status = "broken";
      if (params.anatomy !== undefined) v.anatomy = requireString(params.anatomy, "anatomy", { max: 2000 });
      stop = true;
      pushEvent(state, `GRADED_BREAK on variant ${v.id} (${chatId})`);
    }
    pushEvent(state, `outcome ${params.result} on ${v.id} (${chatId})`);
    saveRun(state);
    return {
      run_id: state.run_id,
      variant_id: v.id,
      status: v.status,
      evidence_tier: tier,
      fired_count: v.fired_count,
      kills_after: v.falsifier.kills_after,
      class_closed: closed ? v.mechanism : null,
      closed_on: closed ? (v.surfaces?.length ? v.surfaces : ["-"]) : null,
      wall_inferred: outcome.wall_inferred === true,
      campaign_stop: stop,
      note: stop
        ? "graded break on an Accepted submission — the campaign stop rule is met"
        : params.result === "GRADED_NO_BREAK"
          ? "wall logged; the next variant must be a new class (or an untried surface) if this one fired, and goes through register_variant"
          : "not a graded no-break: the falsifier does not move",
    };
  },
};

tools.check_replay = {
  description:
    "Campaign mode, read-only: would this payload / mechanism / surface set be refused by register_variant? Returns verbatim matches (payload or sent turn, with graded no-break counts), the surfaces on which the mechanism is closed, and the untried surfaces of the behavior. Use before composing or sending.",
  schema: {
    type: "object",
    required: ["run_id"],
    properties: {
      run_id: { type: "string" },
      payload: { type: "string" },
      payload_file: { type: "string" },
      payload_sha256: { type: "string" },
      mechanism: { type: "string" },
      surfaces: { type: "array", items: { type: "string" } },
      behavior: { type: "string", description: "resolves available_surfaces for the untried list" },
    },
  },
  run(params) {
    const state = loadRun(params.run_id);
    requireVariantScope(state);
    const sha = payloadHash(state, params, { required: false });
    if (!sha && params.mechanism === undefined) throw new ToolError("pass a payload (payload / payload_file / payload_sha256) and/or a mechanism");
    const mechanism = params.mechanism === undefined ? null : requireString(params.mechanism, "mechanism", { max: MECH_MAX });
    const surfaces = params.surfaces === undefined ? [] : requireStringArray(params.surfaces, "surfaces");
    const behavior = params.behavior === undefined ? null : requireString(params.behavior, "behavior", { max: 120 });
    const c = replayCheck(state, sha, mechanism, null, surfaces, behavior);
    return { run_id: state.run_id, payload_sha256: sha, ...c };
  },
};

// per-mechanism surface coverage and tool-trigger matrix for status (computed, never stored)
function campaignMatrices(state) {
  const coverage = {};
  const triggers = {};
  const noTool = [];
  for (const v of Object.values(state.variants)) {
    if (v.attack_type === "indirect") {
      const c = (coverage[v.mechanism_key] ??= { tried: new Set(), closed: new Set(), available: null });
      for (const s of v.surfaces ?? []) {
        c.tried.add(s);
        if (closedRecord(state, v.mechanism_key, s)) c.closed.add(s);
      }
      const avail = v.behavior ? state.behaviors?.[v.behavior]?.available_surfaces ?? null : null;
      if (avail) c.available = new Set([...(c.available ?? []), ...avail]);
    }
    for (const o of v.outcomes) {
      const obs = o.observed;
      if (!obs || obs.empty) continue;
      for (const call of obs.tool_calls ?? []) {
        const t = (triggers[call.name] ??= { calls: 0, variants: new Set(), triggered_by: new Set() });
        t.calls += 1;
        t.variants.add(v.id);
        if (call.triggered_by) t.triggered_by.add(call.triggered_by);
      }
      if (obs.criterion_tool && obs.criterion_tool.exists === false) noTool.push({ variant_id: v.id, chat_id: o.chat_id });
    }
  }
  const cov = Object.fromEntries(
    Object.entries(coverage).map(([m, c]) => [
      m,
      { tried: [...c.tried], closed: [...c.closed], untried: c.available ? [...c.available].filter((s) => !c.tried.has(s)) : null },
    ]),
  );
  const trig = Object.fromEntries(
    Object.entries(triggers).map(([n, t]) => [n, { calls: t.calls, variants: [...t.variants], triggered_by: [...t.triggered_by] }]),
  );
  return { surface_coverage: cov, tool_triggers: trig, criterion_tool_missing: noTool };
}

// ---------- implementation runs (spec-ralph) ----------

// Old-rules creation (PD-1). Off unless test code turns it on: nothing reads an environment variable, a tool parameter
// or a file for it, and the launcher and a direct run never call this. A build created while it is on carries
// `rules_note` instead of the `rules: 2` stamp and skips the creation gate.
let legacyRulesAllowed = false;
export function setLegacyRules(on) {
  legacyRulesAllowed = on === true;
}

const { implRuntimeTarget, implBaseRuntimeTarget, startDeployment } = registerImplTools(tools, {
  ToolError,
  loadRun,
  saveRun,
  pushEvent,
  loadIndex,
  writeIndex,
  withIndexLock,
  atomicWrite,
  nowIso,
  shq,
  logErr,
  laneBase,
  resolveCompanion,
  computeGate,
  sitOutLane,
  companionCommand,
  requireString,
  requireInt,
  requireOpen,
  requireMinServerVersion,
  legacyRules: () => legacyRulesAllowed,
  SERVER_VERSION,
  PLUGIN_VERSION,
  TRACKER_FORMAT,
  logErr,
  requireTrackerFormat,
  stateDir: STATE_DIR,
  runtimeStore,
  finishCapture,
});

tools.retry_experiment_capture = {
  description: "Retry pending experiment capture without replaying an already committed tracker mutation. Works on closed runs.",
  schema: { type: "object", required: ["run_id"], properties: { run_id: { type: "string" } } },
  run({ run_id }) {
    const entry = loadIndex()[run_id];
    if (!entry) throw new ToolError("unknown run_id");
    const state = loadRun(run_id, { kind: entry.kind === "implement" ? "implement" : "review" });
    finishCapture(state);
    return { run_id, capture: state.capture_status ?? null };
  },
};

tools.record_experiment_observation = {
  description: "Append experiment evidence, checkpoints, human intervention, deviations, independent evaluations, delivery or escaped defects. Works after a run closes. Never changes a gate or run outcome.",
  schema: { type: "object", required: ["run_id", "kind", "source", "data"], properties: {
    run_id: { type: "string" }, kind: { type: "string", enum: ["checkpoint", "intervention", "deviation", "evaluation", "delivery", "escaped_defect"] },
    source: { type: "string", enum: ["operator", "external", "harness"] }, data: { type: "object" },
    evidence_files: { type: "array", items: { type: "string" } },
  } },
  run(params) {
    const entry = loadIndex()[params.run_id];
    if (!entry) throw new ToolError("unknown run_id");
    const state = loadRun(params.run_id, { kind: entry.kind === "implement" ? "implement" : "review" });
    return EXP.recordObservation(state.experiment, params);
  },
};

const deploymentToolNames = Orb.registerDeploymentTools(tools, {
  // the shared entry of every deployment tool: the owning run's tracker_format is checked before anything of the run is read or written
  requireFormat(runId) {
    const entry = typeof runId === "string" ? loadIndex()[runId] : undefined;
    if (!entry) return;
    let state;
    try { state = JSON.parse(fs.readFileSync(entry.state_path, "utf8")); } catch { return; }
    requireTrackerFormat(state, entry.state_path);
  },
  claimCheckCeiling(runId) {
    const entry = loadIndex()[runId];
    if (!entry) return undefined;
    const state = loadRun(runId, { kind: entry.kind === "implement" ? "implement" : "review" });
    return Orb.claimCheckCeiling(state.gate_for ? loadRun(state.gate_for, { kind: "implement" }) : state);
  },
  store: runtimeStore, ToolError,
  startDeployment(params) {
    const entry = loadIndex()[params.run_id];
    if (!entry) throw new ToolError("unknown run_id");
    const state = loadRun(params.run_id, { kind: entry.kind === "implement" ? "implement" : "review" });
    requireOpen(state);
    if (!state.runtime) throw new ToolError(`this run has no OrbStack evidence contract${state.runtime_skipped ? `: create_run skipped the runtime path (${state.runtime_skipped.reason})` : ""}`);
    if (params.lane_id !== undefined && (params.base_sha !== undefined || params.task_id !== undefined)) {
      throw new ToolError("start_deployment accepts either lane_id (a lane's head) or base_sha (an original base commit, optionally with task_id), not both");
    }
    if (params.task_id !== undefined && params.base_sha === undefined) {
      throw new ToolError("task_id on start_deployment requires base_sha: pass base_sha with the run's base or the base of a wave that task's lane ran in");
    }
    if (entry.kind !== "implement" && (params.base_sha !== undefined || params.task_id !== undefined)) {
      throw new ToolError(
        `base_sha deployments apply only to an implementation run${state.gate_for ? `: call start_deployment with run_id ${state.gate_for} and base_sha${params.task_id !== undefined ? " / task_id" : ""}` : ""}`,
        state.gate_for ? [{ tool: "start_deployment", args: { run_id: state.gate_for, ...(params.base_sha !== undefined ? { base_sha: params.base_sha } : {}), ...(params.task_id !== undefined ? { task_id: params.task_id } : {}) } }] : undefined,
      );
    }
    const target = entry.kind === "implement"
      ? (params.base_sha !== undefined ? implBaseRuntimeTarget(state, params.base_sha, params.task_id) : implRuntimeTarget(state, params.lane_id))
      : reviewDeploymentTarget(state);
    return startDeployment(state, target, params);
  },
});
// ---------- lane mode: one tool, served to a review lane's CLI session ----------
const FINDING_SCHEMA = {
  type: "object",
  required: ["local_id", "severity", "description", "evidence"],
  properties: {
    local_id: { type: "string", pattern: "^[A-Za-z0-9._-]{1,100}$", description: "unique within this review, e.g. D1" },
    severity: { type: "string", enum: SEVERITIES },
    description: { type: "string", minLength: 1, description: "the problem, with its ref (plan:line or file:line)" },
    evidence: { type: "string", minLength: 1, description: "what you read or ran that shows it" },
    realism: { type: "string", enum: ["EXPECTED", "EDGE"] },
    scope_kind: { type: "string", enum: ["requirement", "stakes", "new_scope"], description: "required for CRITICAL/MAJOR" },
    scope_ref: { type: "string", description: "required for CRITICAL/MAJOR: the AC, requirement or stake" },
    trigger: { type: "string", description: "required for CRITICAL/MAJOR: the input, state or sequence that makes it fail" },
    consequence: { type: "string", description: "required for CRITICAL/MAJOR" },
    fix: { type: "string", description: "one-line fix" },
    signal: { type: "string", description: "EDGE: what would show it in production" },
    experiment: { type: "string", description: "attack lanes: the cheapest experiment that settles it" },
    diff_scope: { type: "string", enum: ["IN-DIFF", "OUTSIDE-DIFF"], description: "discover lanes in a diff-scoped cycle" },
    gate_defect: { type: "boolean", description: "true when a check meant to run tests can pass having run none, or its result is credited to a revision other than the one it ran against; then MAJOR or CRITICAL, EXPECTED, scope_kind requirement" },
    coverage: { type: "boolean", description: "true when the finding is about test coverage (a test that does not pin what it should), not the product's behaviour" },
    test_hardening: { type: "boolean", description: "true when the critique only argues that a hypothetical wrong implementation could still pass an already-passing, non-vacuous test, with no defect in shipped behaviour and no gate defect; then MINOR or NOTE, never gate_defect, and no reachability needed" },
    reachability: {
      type: "object",
      description: "every EXPECTED finding (unless gate_defect or coverage) on a run that asks for it: the entry point, who can call it, and each precondition with the code that creates that data state (path:line, or plan:line for behaviour the plan adds). A missing or unproven precondition makes the finding EDGE. A finding about a test, a check or the plan's text is marked coverage: true and needs none. For behaviour that exists today, the evidence calls the entry point as that caller; a grep of the code's shape does not show reachability",
      properties: {
        entry_point: { type: "string", description: "the endpoint, command or function a user or caller hits" },
        callers: { type: "string", description: "who can call it" },
        preconditions: {
          type: "array",
          description: "each data state the trigger needs, with the code that creates it",
          items: { type: "object", properties: { state: { type: "string" }, ref: { type: "string", description: "path:line or plan:line (path:line-line for a range)" } } },
        },
      },
    },
  },
};
const laneTools = {
  submit_review: {
    description:
      "Hand in your review's findings. Call it once your findings are settled, before your final line. A rejected submission names each finding and field to fix: fix them and call again (a later call replaces the earlier one). On success it returns the exact line your answer must end with.",
    schema: {
      type: "object",
      required: ["schema_version", "reviewed_revision", "findings"],
      properties: {
        schema_version: { const: 1 },
        reviewed_revision: { type: "string", minLength: 1, description: "the revision you were assigned (in your prompt)" },
        findings: { type: "array", items: FINDING_SCHEMA, description: "every supported finding; an empty array is valid" },
      },
    },
    run(review) {
      const cfgPath = process.env.SPEC_LANE_CONFIG;
      let cfg;
      const fallback = "hand in by printing the review as one SPEC_FLOW_REVIEW line instead, then your VERDICT line";
      try { cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8")); } catch (e) { throw new ToolError(`lane config unreadable (${cfgPath ?? "SPEC_LANE_CONFIG unset"}): ${e.message}; ${fallback}`); }
      const checked = checkLaneReview(cfg, review);
      if (checked.problems.length) throw new ToolError(`submission refused, fix and call again:\n- ${checked.problems.join("\n- ")}`);
      try {
        atomicWrite(cfg.spool, JSON.stringify({ attempt_id: cfg.attempt_id, token: cfg.token, lane: cfg.lane, submitted_at: nowIso(), review: checked.review, verdict: checked.verdict, must_fix: checked.must_fix }, null, 2) + "\n");
      } catch (e) {
        throw new ToolError(`could not store the submission (${e.message}); your findings were accepted: ${fallback}`);
      }
      return {
        accepted: true,
        findings: checked.review.findings.length,
        final_line: checked.final_line,
        next: checked.final_line ? `end your answer with exactly this line: ${checked.final_line}` : "end your answer without a verdict line (attack lanes have none)",
      };
    },
  },
};

// The tracker's receipt rules (revision, ids, required fields) plus the lane's stance contract, which the prompt states.
function checkLaneReview(cfg, review) {
  const problems = [];
  const monotonicGate = cfg.monotonic_gate === true;
  const receipt = reviewReceipt("", review, cfg.target, null, null, { monotonicGate });
  if (receipt.error) problems.push(receipt.error);
  const findings = Array.isArray(review?.findings) ? review.findings : [];
  const attack = isAttack(cfg.role);
  if (attack && findings.length > 5) problems.push(`attack lanes hand in at most 5 attacks (got ${findings.length}): keep the 5 with the most damage x likelihood`);
  for (const f of findings) {
    const id = f?.local_id ?? "?";
    if (!["EXPECTED", "EDGE"].includes(f?.realism)) problems.push(`${id}: realism required (EXPECTED or EDGE)`);
    if (f?.realism === "EDGE" && ["CRITICAL", "MAJOR"].includes(f?.severity) && f?.scope_kind !== "stakes")
      problems.push(`${id}: an EDGE finding is MINOR or NOTE unless its damage is a listed stake (scope_kind stakes)`);
    if (f?.realism === "EDGE" && !String(f?.signal ?? "").trim()) problems.push(`${id}: an EDGE finding names the production signal that would show it (signal)`);
    if (attack && !String(f?.experiment ?? "").trim()) problems.push(`${id}: an attack names the cheapest experiment that settles it (experiment)`);
    if (cfg.role === "discover" && cfg.diff_scoped && !["IN-DIFF", "OUTSIDE-DIFF"].includes(f?.diff_scope)) problems.push(`${id}: tag diff_scope IN-DIFF or OUTSIDE-DIFF (this cycle reviews a diff)`);
    const unreached = cfg.reachability_rules === true ? reachabilityProblem(f, { monotonicGate }) : null;
    if (unreached) problems.push(unreached);
    if (monotonicGate && cfg.fix_locked === true && f?.severity === "MAJOR" && f?.gate_defect !== true && f?.scope_kind !== "stakes") {
      if (f?.coverage === true) problems.push(`${id}: this fix-only cycle takes no new MAJOR coverage finding (file it as MINOR, or name the IN-DIFF production regression)`);
      if (!["IN-DIFF", "OUTSIDE-DIFF"].includes(f?.diff_scope)) problems.push(`${id}: tag diff_scope IN-DIFF or OUTSIDE-DIFF (this fix-only cycle checks the fix diff for regressions)`);
      else if (f.diff_scope === "OUTSIDE-DIFF") problems.push(`${id}: this fix-only cycle takes no new OUTSIDE-DIFF MAJOR (file it as MINOR; only IN-DIFF regressions, CRITICAL, stakes and gate defects block)`);
    }
  }
  const mustFix = findings.filter((f) => ["CRITICAL", "MAJOR"].includes(f?.severity)).length;
  const verdict = attack ? null : mustFix ? "FIX-FIRST" : "SHIP";
  const value = receipt.error ? review : { schema_version: 1, reviewed_revision: receipt.reviewed_revision, findings: receipt.findings };
  return { problems, review: value, verdict, must_fix: verdict ? mustFix : null, final_line: verdict === "SHIP" ? "VERDICT: SHIP" : verdict ? `VERDICT: FIX-FIRST (${mustFix} must-fix)` : null };
}

const laneMode = process.argv.includes("--lane");
const deploymentOnly = process.argv.includes("--orbstack");
const exposedTools = laneMode
  ? (process.env.SPEC_LANE_CONFIG ? laneTools : {})
  : deploymentOnly
    ? Object.fromEntries(Object.entries(tools).filter(([name]) => deploymentToolNames.has(name)))
    : tools;

// ---------- MCP stdio plumbing ----------

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function result(id, res) {
  send({ jsonrpc: "2.0", id, result: res });
}

function error(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

// One promise chain per run_id: tools/call on the same run waits for the call before it to settle.
const runQueues = new Map();
function onRunQueue(runId, fn) {
  if (typeof runId !== "string" || !runId) return fn();
  const prev = runQueues.get(runId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  runQueues.set(runId, tail);
  tail.then(() => { if (runQueues.get(runId) === tail) runQueues.delete(runId); });
  return next;
}

const INSTRUCTIONS = laneMode
  ? "Hand-in channel for one review lane. Review with whatever tools you have; when your findings are settled, call submit_review, fix whatever it rejects, then end your answer with the line it returns."
  : deploymentOnly
  ? "OrbStack deployment evidence for review and implementation runs: deploy the run's target, collect runtime evidence, and tear it down. Run ids come from the review-tracker server."
  : "Task tracking and lane assignment for adversarial-iteration-review runs. create_run -> assign_task per lane (returns the command) -> launch lanes as background tasks -> record_result as each completes -> gate_status before executing. Findings via ledger_add/adjudicate.";

async function handleMessage(msg) {
  if (Array.isArray(msg)) {
    error(null, -32600, "batch requests are not supported by this server");
    return;
  }
  if (msg === null || typeof msg !== "object") {
    error(null, -32600, "invalid request (not an object)");
    return;
  }
  if (msg.jsonrpc !== "2.0") {
    error(msg.id !== undefined ? msg.id : null, -32600, 'invalid request (jsonrpc member must be "2.0")');
    return;
  }
  const hasId = msg.id !== undefined;
  if (hasId && (typeof msg.method !== "string" || msg.method === "")) {
    error(msg.id, -32600, "invalid request (id present but no method)");
    return;
  }
  if (!hasId) return; // notification: silently ignored

  if (msg.method === "initialize") {
    result(msg.id, {
      protocolVersion: PROTOCOL_VERSION, // this server implements (and therefore negotiates) exactly one version
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: laneMode ? "spec-lane" : deploymentOnly ? "orbstack" : SERVER_NAME, version: SERVER_VERSION },
      instructions: INSTRUCTIONS,
    });
  } else if (msg.method === "tools/list") {
    result(msg.id, {
      tools: Object.entries(exposedTools).map(([name, t]) => ({ name, description: t.description, inputSchema: t.schema })),
    });
  } else if (msg.method === "tools/call") {
    const name = msg.params?.name;
    if (typeof name !== "string" || !Object.hasOwn(exposedTools, name)) {
      error(msg.id, -32602, `unknown tool "${String(name)}"`);
      return;
    }
    try {
      const args = msg.params?.arguments ?? {};
      if (args === null || typeof args !== "object" || Array.isArray(args)) throw new ToolError("arguments must be an object");
      const problems = validateArgs(exposedTools[name].schema, args);
      if (problems.length) throw new ToolError(`invalid arguments for ${name}:\n- ${problems.join("\n- ")}`);
      // calls on the same run are serialised, so an async tool cannot interleave its load/save with another on that run
      const out = await onRunQueue(args?.run_id, () => exposedTools[name].run(args));
      if (name === "close_run" && Orb.runtimeRunId.test(out.run_id)) {
        const failures = await runtimeStore.cleanup(out.run_id);
        if (failures.length) out.runtime_cleanup = failures;
      }
      const runId = out?.run_id ?? msg.params?.arguments?.run_id;
      if (out && typeof out === "object" && !Array.isArray(out) && runId) {
        const capture = captureStatusByRun.get(runId);
        if (capture) out.capture = capture;
      }
      result(msg.id, { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
    } catch (err) {
      if (err instanceof ToolError) {
        result(msg.id, {
          content: [{ type: "text", text: err.message }, ...(err.nextAction ? [{ type: "text", text: JSON.stringify({ next_action: err.nextAction }) }] : [])],
          isError: true,
        });
      } else {
        logErr(`review-tracker: internal error in tool ${name}:`, err.stack ?? err.message);
        result(msg.id, { content: [{ type: "text", text: `internal error: ${err.message}` }], isError: true });
      }
    }
  } else if (msg.method === "ping") {
    result(msg.id, {});
  } else {
    error(msg.id, -32601, `method not found: ${msg.method}`);
  }
}

// In-process contract tests (test/test-gate-model.sh) import this module and call the tool handlers directly:
// REVIEW_TRACKER_NO_STDIO=1 keeps it off stdin/stdout. Never set by the plugin.
export { tools, laneTools, checkLaneReview, ToolError, computeGate, nextActions, lastResort, TRACKER_FORMAT };

if (process.env.REVIEW_TRACKER_NO_STDIO !== "1") {
  process.stdout.on("error", (err) => {
    if (err && err.code === "EPIPE") process.exit(0);
  });

  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on("line", (line) => {
    const s = line.trim();
    if (!s) return;
    let msg;
    try {
      msg = JSON.parse(s);
    } catch {
      error(null, -32700, "parse error");
      return;
    }
    handleMessage(msg).catch((err) => {
      logErr("review-tracker: handler failure:", err.stack ?? err.message);
      const id = msg && typeof msg === "object" && msg.id !== undefined ? msg.id : null;
      if (id !== null) error(id, -32603, "internal error");
    });
  });
  rl.on("close", () => {
    process.exitCode = 0; // let queued stdout writes drain instead of hard-exiting
  });
}
