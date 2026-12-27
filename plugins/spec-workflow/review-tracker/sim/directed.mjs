// Directed scenarios: each puts a build where random ones seldom go, and makes there the calls that reach a named edge or guard.
// Same data as a random scenario (sim/scenario.mjs) plus `acts`: calls made just before the nth call of a tool.
//   { before, nth, call: [tool, args] }    a call of the operator's; "$run" "$gate" "$head" "$rev" "$lane" "$lane:n" "$mergeHead" are filled in
//   { before, nth, create: patch }         create_impl_run again with these parameters changed (undefined removes one)
//   { before, nth, preflight: patch }
//   { before, nth, world: "method" }       something happens to the machine (World's method of that name)
import { scenarioOf } from "./scenario.mjs";

const at = (before, nth, ...what) => what.map((w) => ({ before, nth, ...(Array.isArray(w) ? { call: w } : w) }));
const R = { run_id: "$run" };
const step = (n, o = {}) => ({ n, deps: [], repo: null, kind: "static", claim: "auto", noAc: false, ...o });
const S = (name, patch = {}) => { const { params, ...rest } = patch; const base = scenarioOf(1, "clean"); return { ...base, seed: name, directed: true, profile: "directed", steps: [step(1)], verification: ["suite"], remote: false, params: { ...base.params, ...params }, acts: [], ...rest }; };
const L = (lane = "$lane") => ({ ...R, lane_id: lane });
const T = (id = "T-1") => ({ ...R, task_id: id });
const bad = (tool, base, patches) => patches.map((p) => [tool, { ...base, ...p }]);
const news = (list) => list.map((n) => ["route_wave", { ...R, candidates: [{ new: { title: "Another thing", ac_refs: [], rationale: "because", ...n } }] }]);

export const DIRECTED = [
  S("create-inputs", { acts: at("create_impl_run", 1, ...[
    { bypass_preflight: "yes" }, { bypass_preflight: true }, { bypass_preflight: true, preflight_bypass_reason: " " }, { preflight_bypass_reason: "none needed" },
    { review_policy: "best" }, { review_contract_version: 7 }, { review_boundary_interval: 99 }, { runtime: { checks: "x" } }, { workspace: "/nowhere" }, { repo: undefined }, { repo: undefined, workspace: "/nowhere" }, { repo: undefined, workspace: "$root" },
    { light: "yes" }, { repro_handoff: 1 }, { repro_citations: 1 }, { wave_cap: 9999 }, { replan_after: "x" }, { auto: "x" }, { unattended: "x" }, { reachability_rules: 1 }, { monotonic_gate: 1 }, { plan_adherence: 1 },
    { hold_policy: "maybe" }, { executor: "nobody" }, { attester: "nobody" }, { visual_provider: "nobody" }, { attester_effort: "vast" }, { executor_effort: "vast" }, { executor_model: "a b" }, { executor_advisor_model: "a b" },
    { setup_cmds: [1] }, { setup_cmds: ["exit 0"] }, { qa_mcp_servers: [] }, { qa_mcp_servers: { x: {} } }, { plan_path: "/nowhere.md" }, { plan_path: "$readme" }, { executor_guidance: "maybe" },
    { repo: "/tmp" }, { repo: "$repo/src" }, { path_env: "relative" }, { path_env: "/nowhere" }, { attester_model: "a b" }, { routing_menu: {} }, { routing_menu: { x: 1 } }, { routing_ceiling: "x" }, { routing_policy: "x" },
    { executor_effort_high: "high" }, { executor_effort_high: "high", executor_model_high: "m" }, { executor_effort_high: "vast", executor_model_high: "m" }, { attester_effort_high: "high" }, { gate_lanes: [{}] }, { attester: "claude" },
  ].map((create) => ({ create }))) }),
  S("resume", { acts: [
    ...at("route_wave", 1, ...[
      {}, { gate_lanes: [{ lane: "codex", role: "verify" }] }, { executor_timeout_sec: 77 }, { runtime: { checks: {} } }, { executor_guidance: "v1" }, { review_policy: "adaptive-v1" }, { review_boundary_interval: 9 }, { visual_provider: "codex" }, { visual_model: "other" },
      { routing_ceiling: "low" }, { routing_policy: "bandit" }, { repro_service: "web" }, { routing_menu: { claude: [] } }, { executor_effort_high: "high" }, { plan_path: "$otherPlan" },
    ].map((create) => ({ create }))),
    ...at("assign_wave_merge", 1, { create: {} }, { restart: true }, { create: {} }),
  ] }),
  S("workspace-create", { workspace: true, repos: ["api", "web"], steps: [step(1, { repo: "api" }), step(2, { repo: "web" })], acts: [
    ...at("create_impl_run", 1, { create: { light: true } }, { create: { repro_service: "web" } }, { create: { plan_path: "$singlePlan" } }, { create: { plan_path: "$ghostPlan" } }, { create: { setup_cmds: { api: [1] } } }),
    ...at("route_wave", 1, { create: {} }, { create: { workspace: undefined, repo: "$repo", plan_path: "$singlePlan" } }, { create: { plan_path: "$otherPlan" } },
      ["route_wave", { ...R, candidates: [{ task_id: "T-1", repo: "ghost" }] }], ["route_wave", { ...R, candidates: [{ task_id: "T-1", repo: "web" }] }], ...news([{ repo: "ghost" }, {}]), ["resolve_task", { ...T("T-1"), resolution: "superseded_by", by_task: "T-2", reason: "x" }]),
  ] }),
  S("route-inputs", { steps: [step(1), step(2, { deps: [1] })], acts: [
    ...at("route_wave", 1, ["assign_lane_iteration", T()], ["assign_wave_merge", R], ["record_wave_merge", R], ["open_wave_gate", R], ["record_wave_gate", R], ["retry_wave_verification", R],
      ...bad("route_wave", R, [{ candidates: "T-1" }, { candidates: [7] }, { candidates: [{ task_id: "T-1" }, { task_id: "T-1" }] }, { candidates: [{ task_id: "T-9" }] }, { candidates: [{ task_id: "T-1", repo: "api" }] }, { candidates: [{}] }, { candidates: [] }]),
      ...news([{ repo: "api" }, { ac_refs: "AC-1" }, { ac_refs: ["AC-77"] }, { depends_on: "T-1" }, {}, { covers_findings: [] }, { covers_findings: ["F-001"] }, { failed_check: 1 }, { failed_check: { claim: "AC-1", revision: "0" } }, { operator_decision: 1 }, { operator_decision: { decision_ref: "D-1" } }]),
      ["close_impl_run", { ...R, outcome: "complete" }], ["close_impl_run", { ...R, outcome: "wave_cap" }], ["close_impl_run", { ...R, outcome: "fine" }], ["set_wave_cap", { ...R, wave_cap: 0, reason: "x" }], ["set_wave_cap", { ...R, wave_cap: 9, reason: "more" }],
      ["set_unattended", { ...R, unattended: "x" }], ["set_unattended", { ...R, unattended: true }], ...news([{ operator_decision: { decision_ref: "D-1", reason: "r" } }]), ["set_unattended", { ...R, unattended: false }],
      ["set_hold_policy", { ...R, hold_policy: "x" }], ["impl_status", { run_id: "i-00000000-0000-0000-0000-000000000000" }], ["record_build_known_issue", { ...R, finding_id: "F-001", known_issue_id: "KI-1", reason: "x", expected_revision: -1 }], ["record_build_known_issue", { ...R, finding_id: "F-001", known_issue_id: "KI-1", reason: "x", expected_revision: "$rev" }],
      ["replace_finding_check", { ...R, task_id: "T-1", finding_id: "F-001", command: "true", reason: "x" }], ["resume_remote_held_run", { ...R, attribution_evidence: "x" }], ["resolve_remote_hold", { ...R, incident_id: "I-9", resolution: "external_movement", evidence: "x" }]),
    ...at("record_lane_iteration", 1, ["route_wave", { ...R, candidates: [{ task_id: "T-1" }] }], ["assign_wave_merge", R], ["assign_lane_iteration", T()], ["assign_lane_iteration", T("T-2")], ["assign_lane_attest", L()], ["record_lane_attest", L()], ["reset_lane", { ...L(), reason: "why not" }], ["record_lane_iteration", { ...L(), jev: "x" }], ["record_lane_iteration", { ...L(), jev_reason: "x" }],
      ["resolve_task", { ...T(), resolution: "waived", reason: "x" }], ["rerun_lane_checks", { ...L(), reason: "x" }], ["rerun_lane_checks", { ...L(), reason: "x", accept_unclassified: "x" }], ["close_impl_run", { ...R, outcome: "complete" }], ["answer_plan_hold", { ...L(), answer: "accept_deviation", reason: "x", decision_ref: "D" }], ["set_wave_cap", { ...R, wave_cap: 1, reason: "lower" }], ["set_wave_cap", { ...R, wave_cap: 8, reason: "back" }]),
    ...at("assign_lane_attest", 1, ["record_lane_iteration", L()], ["assign_lane_iteration", T()], ["reset_lane", { ...L(), reason: "again" }], ["assign_lane_attest", { ...L(), attester: "nobody" }], ["assign_lane_attest", { ...L(), attester: "claude" }], ["record_lane_attest", L()]),
    ...at("assign_wave_merge", 1, ["record_wave_merge", R], ["route_wave", { ...R, candidates: [] }], ["reset_lane", { ...L(), reason: "x" }], ["route_wave", { ...R, candidates: [{ task_id: "T-1" }] }], ["resolve_task", { ...T(), resolution: "waived", reason: "x" }]),
    ...at("open_wave_gate", 1, ["assign_wave_merge", R], ["record_wave_merge", R], ["record_wave_gate", R], ["assign_lane_iteration", T()], ["route_wave", { ...R, candidates: [] }], ["start_deployment", { ...R, base: true }], ["start_deployment", { ...R, base: "0000000000000000000000000000000000000000" }], ["start_deployment", { ...R, lane_id: "L-9" }],
      ["get_deployment_status", { ...R }], ["write_impl_resume_note", { ...R }]),
    ...at("close_impl_run", 1, ...news([{ depends_on: ["T-1"], operator_decision: { decision_ref: "D-1", reason: "r" } }, { depends_on: ["T-77"], operator_decision: { decision_ref: "D-1", reason: "r" } }]), ["route_wave", { ...R, candidates: [] }], ["pause_impl_run", { ...R, reason: "lunch" }], ["route_wave", { ...R, candidates: [] }], ["unpause_impl_run", R], ["unpause_impl_run", R]),
  ] }),
  S("resolutions", { steps: [step(1), step(2), step(3, { deps: [2] })], executor: { "T-1": ["partial", "partial", "partial", "partial", "partial"], "T-3": ["none", "none"] }, acts: [
    ...at("route_wave", 1, ...bad("resolve_task", T(), [
      { resolution: "gone", reason: "x" }, { resolution: "landed_by", reason: "x" }, { resolution: "landed_by", by_task: "T-2", reason: "x" }, { resolution: "landed_by", by_task: "T-1", reason: "x" }, { resolution: "waived", by_task: "T-2", reason: "x" }, { resolution: "accepted", reason: "x" }, { resolution: "accepted", reason: " " }, { resolution: "accepted", by_task: "T-2", reason: "x" }, { resolution: "superseded_by", by_task: "T-9", reason: "x" }, { task_id: "T-2", resolution: "superseded_by", by_task: "T-3", reason: "x" }, { resolution: "waived" },
    ])),
    ...at("route_wave", 2, ["resolve_task", { ...T(), resolution: "accepted", reason: "as it is" }], ["resolve_task", { ...T(), resolution: "landed_by", by_task: "T-2", reason: "T-2 has it" }], ["resolve_task", { ...T(), resolution: "waived", reason: "x" }], ["resolve_task", { ...T("T-3"), resolution: "superseded_by", by_task: "T-1", reason: "x" }], ["resolve_task", { ...T("T-3"), resolution: "landed_by", by_task: "T-1", reason: "x" }]),
  ] }),
  S("lane-inputs", { executor: { "T-1": ["partial", "correct"] }, attester: { "T-1": ["flags_unanswered", "no_plan", "no_plan"] }, acts: [
    ...at("assign_lane_iteration", 1, ...bad("assign_lane_iteration", T(), [
      { executor_timeout_sec: 999999 }, { executor_timeout_reason: "x" }, { executor_effort: "vast" }, { review_rule: { command: "a\nb", fails_with: "x", passes_with: "y", text: "t" } }, { review_rule: { command: "true", fails_with: "x", passes_with: "x" } }, { review_rule: { command: "true", fails_with: "x", passes_with: "y" } }, { task_id: "T-9" },
    ]), ["reset_lane", { ...L("L-9"), reason: "x" }], ["approve_protected_edit", { ...T(), path: "../x", base_sha: "$head", reason: "x", decision_ref: "D" }], ["approve_protected_edit", { ...T(), path: "scripts/suite.sh", base_sha: "0", reason: "x", decision_ref: "D" }], ["approve_protected_edit", { ...T(), path: "src/f1.txt", base_sha: "$head", reason: "x", decision_ref: "D" }],
    ...bad("set_run_executor", R, [{ repin_lanes: 1 }, { executor: "nobody" }, { executor_effort: "vast" }, { executor: "codex", executor_advisor_model: "m" }, { attester: "nobody" }, { executor: "codex", attester: "codex" }, { attester_effort: "vast" }, { executor: "claude", executor_effort: "high" }])),
    ...at("assign_lane_iteration", 2, ["approve_protected_edit", { ...T(), path: "src/f1.txt", base_sha: "$head", reason: "x", decision_ref: "D" }], ["set_run_executor", { ...R, executor: "claude", repin_lanes: true, executor_effort: "medium" }]),
  ] }),
  S("holds", { steps: [step(1), step(2), step(3)], attester: { "T-1": ["deviates"], "T-2": ["deviates"], "T-3": ["deviates"] }, params: { hold_policy: "ask_timeout" }, acts: [
    ...at("answer_plan_hold", 1, ["assign_lane_iteration", T()], ["assign_lane_attest", L("L-1")], ["reset_lane", { ...L("L-1"), reason: "x" }], ["resolve_task", { ...T(), resolution: "accepted", reason: "x" }], ["resolve_task", { ...T(), resolution: "waived", reason: "x" }],
      ...bad("answer_plan_hold", L("L-1"), [{ auto: true, answer: "accept_deviation", reason: "x", decision_ref: "D" }, { answer: "perhaps", reason: "x", decision_ref: "D" }, { timed_out: 1 }, { timed_out: true, answer: "return_task" }, { timed_out: true }]),
      ["pause_impl_run", { ...R, reason: "x" }], ["answer_plan_hold", { ...L("L-1"), timed_out: true }], ["unpause_impl_run", R], ["answer_plan_hold", { ...L("L-1"), answer: "accept_deviation", reason: "fine", decision_ref: "D-1" }]),
    ...at("answer_plan_hold", 2, ["answer_plan_hold", { ...L("L-1"), timed_out: true }], ["set_hold_policy", { ...R, hold_policy: "always_back" }]),
  ] }),
  ...["auto_policy", "always_back", "ask"].map((hold_policy) => S(`hold-${hold_policy}`, { steps: [step(1), step(2)], attester: { "T-1": ["deviates", "deviates", "deviates", "deviates", "deviates", "deviates"], "T-2": ["deviates"] }, params: { hold_policy, lane_iter_cap: 2 }, acts: hold_policy === "ask" ? at("answer_plan_hold", 1, ["set_hold_policy", { ...R, hold_policy: "auto_policy" }]) : [] })),
  S("iteration-caps", { steps: [step(1), step(2), step(3)], executor: { "T-1": Array(5).fill("partial"), "T-2": ["none", "none", "none"], "T-3": ["crash", "crash_late", "dirty"] }, attester: { "T-3": ["not_fixed", "not_fixed", "partial_bare"] }, params: { lane_iter_cap: 2 }, acts: at("record_lane_iteration", 3, ["assign_lane_iteration", T("T-1")]) }),
  S("wave-cap", { steps: [step(1), step(2, { deps: [1] }), step(3, { deps: [2] })], params: { wave_cap: 2 }, acts: at("close_impl_run", 1, ["route_wave", { ...R, candidates: [{ task_id: "T-3" }] }]) }),
  S("wave-cap-raised", { steps: [step(1), step(2, { deps: [1] })], params: { wave_cap: 1 }, acts: at("close_impl_run", 1, ["set_wave_cap", { ...R, wave_cap: 4, reason: "one more" }], ["route_wave", { ...R, candidates: [{ task_id: "T-2" }] }]) }),
  S("conflict", { steps: [step(1), step(2)], executor: { "T-1": ["shared"], "T-2": ["shared"] }, acts: [
    ...at("record_lane_iteration", 3, ["rerun_lane_checks", { ...L(), reason: "x" }]), ...at("route_wave", 2, ["resolve_task", { ...T("T-2"), resolution: "waived", reason: "x" }], ["resolve_task", { ...T("T-3"), resolution: "landed_by", by_task: "T-2", reason: "x" }]),
  ] }),
  S("conflict-waived", { steps: [step(1), step(2)], executor: { "T-1": ["shared"], "T-2": ["shared"] }, acts: at("route_wave", 2, ["resolve_task", { ...T("T-3"), resolution: "waived", reason: "drop it" }]) }),
  S("clash", { steps: [step(1), step(2)], executor: { "T-1": ["clash"], "T-2": ["clash"] } }),
  S("clash-no-suite", { steps: [step(1), step(2)], verification: [], executor: { "T-1": ["clash"], "T-2": ["clash"] } }),
  S("suite-broken", { executor: { "T-1": ["breaks_verification"], verification: ["partial"] }, acts: [
    ...at("retry_wave_verification", 1, ...news([{ failed_check: { claim: "AC-1", revision: "$mergeHead" } }]), ["open_wave_gate", R]),
    ...at("route_wave", 2, ["retry_wave_verification", R], ...news([{ failed_check: { claim: "AC-1", revision: "$mergeHead" } }, { failed_check: { claim: "AC-1", revision: "0000000000000000000000000000000000000000" } }])),
  ] }),
  S("merged-check-flake", { faults: [{ kind: "merged_head_check", on: "launch_merge", nth: 1, times: 2 }] }),
  S("merged-check-stubborn", { faults: [{ kind: "merged_head_check", on: "launch_merge", nth: 1, times: 9 }] }),
  S("merge-faults", { faults: [{ kind: "merge_killed", on: "launch_merge", nth: 1, times: 1 }, { kind: "merge_truncated", on: "launch_merge", nth: 2, times: 1 }, { kind: "setup_fails", on: "launch_merge", nth: 3, times: 1 }] }),
  S("stale-gate", { faults: [{ kind: "integration_moved", on: "record_wave_gate", nth: 1, times: 1 }] }),
  S("stale-close", { faults: [{ kind: "integration_moved", on: "close_impl_run", nth: 1, times: 1 }] }),
  S("retry-budget", { faults: [1, 2, 3].map((nth) => ({ kind: "integration_moved", on: "close_impl_run", nth, times: 1 })) }),
  S("environment-close", { faults: [{ kind: "environment_changed", on: "close_impl_run", nth: 1, times: 1 }] }),
  S("environment-gate", { faults: [{ kind: "environment_changed", on: "open_wave_gate", nth: 1, times: 1 }] }),
  S("findings", { steps: [step(1), step(2)], executor: { "T-1": ["flaw"], "T-2": ["flaw"] }, attester: { "T-1": ["blind"], "T-2": ["blind"] }, acts: [
    ...at("record_wave_gate", 1, ["retry_wave_verification", R], ...bad("record_wave_gate", R, [
      { finding_checks: [] }, { finding_repos: [] }, { finding_repos: { "F-001": "api" } }, { finding_repos: { x: "api" } }, { finding_checks: { x: "true" } }, { finding_checks: { "F-001": `true ${"x".repeat(2100)}` } }, { finding_checks: { "F-001": "if" } }, { finding_checks: { "F-001": "no-such-program-here x" } },
      { bundles: 1 }, { bundles: [1] }, { bundles: [{ title: "b", finding_ids: [] }] }, { bundles: [{ title: "b", finding_ids: ["x"] }] }, { bundles: [{ title: "b", finding_ids: ["F-777"] }] }, { bundles: [{ title: "b", finding_ids: ["F-001"], repo: "api" }] }, { bundles: [{ title: "b", finding_ids: ["F-001"] }, { title: "c", finding_ids: ["F-001"] }] }, { bundles: [{ title: "b", finding_ids: ["F-001"], ac_refs: ["AC-99"] }] }, { discovery_findings: [] },
    ])),
    ...at("route_wave", 2, ["record_build_known_issue", { ...R, finding_id: "F-001", known_issue_id: "x", reason: "x", expected_revision: "$rev" }], ["record_build_known_issue", { ...R, finding_id: "F-001", known_issue_id: "KI-1", reason: "x", expected_revision: "$rev" }],
      ...news([{ covers_findings: ["F-777"] }, { covers_findings: ["x"] }]), ["replace_finding_check", { ...R, task_id: "T-1", finding_id: "F-001", command: "true", reason: "x" }],
      ["route_wave", { ...R, candidates: [{ new: { title: "a", ac_refs: [], rationale: "r", covers_findings: ["F-001"] } }, { new: { title: "b", ac_refs: [], rationale: "r", covers_findings: ["F-001"] } }] }], ["route_wave", { ...R, candidates: [{ task_id: "T-3" }, { new: { title: "a", ac_refs: [], rationale: "r", covers_findings: ["F-001"] } }] }],
      ["route_wave", { ...R, candidates: [{ new: { title: "Both at once", ac_refs: [], rationale: "one change", covers_findings: ["F-001", "F-002"] } }] }]),
  ] }),
  S("finding-persists", { executor: { "T-1": ["flaw"], "gate-finding": ["partial", "none"] }, attester: { "T-1": ["blind"] } }),
  S("workspace-findings", { workspace: true, repos: ["api", "web"], steps: [step(1, { repo: "api" }), step(2, { repo: "web" })], executor: { "T-1": ["flaw"], "T-2": ["shared"] }, attester: { "T-1": ["blind"] }, acts: at("record_wave_gate", 1, ...bad("record_wave_gate", R, [{ finding_repos: { x: "api" } }, { finding_repos: { "F-001": "ghost" } }, { finding_checks: { "F-001": "SR_REPO=web true" }, finding_repos: { "F-001": "api" } }, { bundles: [{ title: "b", finding_ids: ["F-001"], repo: "ghost" }] }])) }),
  S("repros", { steps: [step(1), step(2)], executor: { "T-1": ["flaw", "flaw"], "T-2": ["correct"] }, attester: { "T-2": ["partial_repro"] }, acts: at("record_lane_attest", 3, ["disposition_repro", { ...R, repro_id: "N-9", disposition: "retired", reason: "x", decision_ref: "D" }]) }),
  S("remote-hold", { remote: true, faults: [{ kind: "remote_run_owned", on: "assign_wave_merge", nth: 1, times: 1 }], acts: at("resolve_remote_hold", 1, ["assign_wave_merge", R], ["resolve_remote_hold", { ...R, incident_id: "RI-9", resolution: "external_movement", evidence: "x" }], ["resolve_remote_hold", { ...R, incident_id: "$incident", resolution: "gone", evidence: "x" }], ["resolve_remote_hold", { ...R, incident_id: "$incident", resolution: "verification_restored", evidence: "x" }]) }),
  S("remote-down", { remote: true, faults: [{ kind: "remote_down", on: "record_wave_merge", nth: 1, times: 1 }], acts: at("resolve_remote_hold", 1, ["resolve_remote_hold", { ...R, incident_id: "$incident", resolution: "verification_restored", evidence: "x" }]) }),
  S("flaky-lane-checks", { faults: [{ kind: "container_network", on: "record_lane_iteration", nth: 1, times: 1 }, { kind: "container_daemon", on: "record_wave_merge", nth: 1, times: 2 }] }),
  S("spoiled-checks", { steps: [step(1, { kind: "test" })], faults: [{ kind: "lane_check_infra", on: "launch_lane", nth: 1, times: 1 }], acts: at("record_lane_iteration", 1, ["rerun_lane_checks", { ...L(), reason: "the network was down" }], ["rerun_lane_checks", { ...L(), reason: "the network was down", accept_unclassified: true }], ["rerun_lane_checks", { ...L(), reason: "again" }]) }),
  S("lane-moved", { acts: [...at("assign_wave_merge", 1, { world: "moveLaneBranch" }), ...at("assign_wave_merge", 2, { world: "restoreLaneBranch" })] }),
  S("accepted-lane", { attester: { "T-1": Array(6).fill("partial_bare") }, params: { lane_iter_cap: 2 }, acts: at("route_wave", 2, ["resolve_task", { ...T(), resolution: "accepted", reason: "good enough" }]) }),
  S("spec", { spec: true, acts: [...at("route_wave", 1, { world: "changeSpec" }), ...at("approve_contract_change", 1, ["route_wave", { ...R, candidates: [{ task_id: "T-1" }] }], ["approve_contract_change", { ...R, change_id: "CC-9", reason: "x", decision_ref: "D" }], ["approve_contract_change", { ...R, change_id: "$change", auto: true, reason: "x", decision_ref: "D" }], ["approve_contract_change", { ...R, change_id: "$change", reason: "the new words", decision_ref: "D-7" }], ["approve_contract_change", { ...R, change_id: "$change", reason: "again", decision_ref: "D-7" }])] }),
  S("spec-restored", { spec: true, acts: [...at("route_wave", 1, { world: "changeSpec" }), ...at("approve_contract_change", 1, { world: "restoreSpec" }), ...at("close_impl_run", 1, { world: "changeSpec" }, ["close_impl_run", { ...R, outcome: "complete" }], { world: "restoreSpec" })] }),
  S("spec-weakened", { spec: true, steps: [step(1), step(2)], acts: at("assign_wave_merge", 1, { world: "weakenSpec" }) }),
  S("abort", { steps: [step(1), step(2)], acts: at("record_lane_iteration", 1, ["close_impl_run", { ...R, outcome: "aborted", reason: "the operator stops it" }], ["route_wave", { ...R, candidates: [] }], ["close_impl_run", { ...R, outcome: "aborted" }], ["resume_remote_held_run", { ...R, attribution_evidence: "x" }]), expect: "aborted" }),
];
