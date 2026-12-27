// Abstract model of a whole build (one implement run of server/impl.mjs). Pure ESM, no imports: a browser page can load it.
//
//   config(name | {...}) -> cfg     initial(cfg) -> state                step(state, action, cfg) -> { state, ok, why? }
//   enabled(state, cfg) -> [action] calls(state, cfg) -> [tracker calls, accepted or not]   events(state, cfg) -> [worker and world events]
//   hints(state, cfg) -> [hint]     blockers(state) -> [why complete is refused]            describe(state, action) -> words
//   encode / canon -> the identity of a state                            props, checkProps(state) -> violated properties
//
// An action is { who, do, t?, ... }: `do` names the call or the event, `t` is a task index. `who` says who takes it:
//   tool  a tracker call of the orchestrator     op   a tracker call only the operator may make
//   work  a worker finishes (executor, attester, merge runner, gate reviewer): the outcome is free
//   env   the world outside the build changes (a ref moves, a container stops, somebody edits the spec)
// A refused action gives ok:false and the reason; the state stays the same, except where the real tool saves something before
// it refuses (a contract change found on the way in; the first half of retry_wave_verification).
//
// What the state keeps and what it leaves out is in ABSTRACTION below. The guards follow impl.mjs, one entry of CALLS per tool.

export const ABSTRACTION = {
  kept: "tasks, their dependencies and hand-overs, the last lane of each task (iterations, result, attestation, plan hold), the current wave (merge assignment, merge record, retry budget, gate), the last cycle of the gate run, contract change, remote hold, pause, changes no merge has run with, waves left",
  dropped: [
    "file contents and check commands: a check outcome is a free choice, except that a defect on the integration head stays until a landing lane removes it (state.bad)",
    "lanes older than a task's last one",
    "reproductions, reference oracles, property pins, routing, and the hold policies that answer a hold by rule: each only adds reasons to fail an iteration, or picks one of the answers the operator has",
    "test-integrity flags: an unanswered flag asks for a second attestation the way a missing PLAN line does",
    "workspace (multi-repo) builds: one repository",
    "more than one live gate finding, and more than cfg.extra repair, finding and operator tasks at a time (a worker outcome that would need one more is not offered, and a defect with no place left for its repair turns out to be gone)",
    "wave numbers, unless cfg.cap is set: without a cap every state must be able to complete, which asks more",
  ],
};

const OPEN = new Set(["pending", "active", "returned"]);
const ACTIVE = new Set(["running", "interrupted", "checking", "attesting"]);
const TERMINAL = new Set(["done", "returned", "superseded"]);
const RECORDABLE = new Set(["pass", "fail", "empty"]);

// `fix` lists changes of the tracker the model assumes are in (`fix: []` is the tracker before them); `drop` lists guards a broken variant leaves out (to show that
// the checks can fail).
export const DEFAULTS = {
  tasks: [[]], extra: 2, iters: 2, cap: null, capRaises: 0, maxLanes: 2, clash: [],
  lane: ["pass", "fail", "empty", "crash"], attest: ["fixed", "partial"], merge: ["clean", "conflict", "error"], checks: ["ok", "flake", "bad", "badc"],
  gate: ["ship", "finding", "notfixed", "none"], mergeCrash: true,
  resolve: ["waived", "on_base", "superseded_by", "accepted"],
  pause: false, remote: false, contract: false, docker: false, move: false, drift: false, propose: true, planAdherence: false,
  races: false, // reset_lane and close_impl_run aborted wait for the killed workers, and other calls are served meanwhile
  stragglers: false, // offer an iteration for a lane while the merge of its wave already runs (the tracker accepts it)
 
  fix: ["merge-container", "retry-first", "retry-due", "gate-current", "accept-landed", "reset-race", "abort-race", "hint-reassign", "hint-reviewer"], drop: [],
};
// One guard taken out each: what the checks must then reject.
export const DROPS = {
  "attest-verdict": "record_lane_attest closes the task whatever the verdict",
  "gate-verdict": "record_wave_gate opens the gate whatever the review said",
  "gate-finding": "record_wave_gate asks only for the shipping review, not whether a finding is still open",
  "close-unverified": "close_impl_run complete ignores changes no merge ran with",
  "close-stale": "close_impl_run complete ignores that the merged head moved",
  "route-unfinished": "route_wave opens a wave before the last one is merged and gated",
};
// Changes of the tracker made because of this model or beside it. All are in; config({ ..., fix: [...] }) without one shows the
// tracker before it (and is how the checks are shown to be able to fail).
export const FIXES = {
  "merge-container": "record_wave_merge records a container check that ran and failed on the merged head as a failing check, instead of refusing for ever",
  "retry-first": "open_wave_gate and record_wave_gate refuse while the wave's verification retry is due",
  "retry-due": "retry_wave_verification refuses a passed, current merge, and verifying a passed merge again after the head moved spends no retry",
  "gate-current": "a wave found to have nothing to review is reviewed after all when that no longer holds",
  "accept-landed": "resolve_task accepted refuses a lane that already landed",
  "reset-race": "reset_lane reads the lane again after it waited for the killed workers",
  "hint-reassign": "impl_status.next names assign_wave_merge when a lane of the unrecorded merge assignment was closed",
  "hint-reviewer": "impl_status.next names the gate run's next_action while a reviewer of an earlier wave is out, before open_wave_gate",
  "abort-race": "close_impl_run aborted reads the run again after it waited for the killed workers",
};
const CORE = { tasks: [[]], extra: 1, lane: ["pass", "fail", "crash"], resolve: ["waived", "on_base"], mergeCrash: false };
export const configs = {
  tiny: CORE, // the configuration TLC checks too
  small: { ...CORE, lane: ["pass", "fail", "empty", "crash"], resolve: ["waived", "on_base", "superseded_by", "accepted"], mergeCrash: true },
  holds: { ...CORE, planAdherence: true, attest: ["fixed", "partial", "junk", "deviates", "noplan"], propose: false },
  faults: { ...CORE, docker: true, move: true, drift: true, propose: false },
  outside: { ...CORE, lane: ["pass", "fail"], checks: ["ok", "bad"], pause: true, remote: true, contract: true, propose: false },
  stragglers: { ...CORE, stragglers: true, checks: ["ok", "bad"], propose: false },
  capped: { ...CORE, tasks: [[], [0]], lane: ["pass", "fail"], attest: ["fixed"], checks: ["ok", "bad"], resolve: ["waived"], cap: 3, capRaises: 1, propose: false },
  medium: { ...CORE, tasks: [[], []], lane: ["pass", "fail"], attest: ["fixed"], checks: ["ok", "bad"], propose: false },
  races: { ...CORE, races: true, lane: ["pass", "fail"], checks: ["ok"], propose: false },
  large: { ...CORE, tasks: [[], [], [0]], iters: 1, maxLanes: 3, lane: ["pass"], checks: ["ok", "bad"], merge: ["clean", "conflict"], resolve: ["waived"], propose: false },
};
export function config(c) {
  if (typeof c === "string" && !configs[c]) throw new Error(`unknown configuration ${c} (${Object.keys(configs).join(", ")})`);
  return { ...DEFAULTS, ...(typeof c === "string" ? configs[c] : c) };
}

// ---------- state

const newLane = (id) => ({ id, st: "running", it: 0, res: null, green: 0, att: null, miss: 0, would: null, by: null, cur: 1, merged: 0, inHead: 0, moved: 0, acc: 0 });
export function initial(cfg) {
  return {
    run: "open", wait: 0, pause: 0, hold: 0, remote: 0, change: 0, spec: 0, docker: 1,
    wave: 0, cap: cfg.cap ?? 0, raises: cfg.cap ? cfg.capRaises : 0,
    tasks: cfg.tasks.map((deps, i) => ({ id: `T-${i + 1}`, st: "pending", src: "plan", deps: [...deps], conf: null, ac: 1, fo: 0, lane: null })),
    bad: 0, dirty: 0, runChecks: 0, unowned: 0, review: null, w: null,
    seq: { task: cfg.tasks.length, lane: 0 }, // names only: not part of the state's identity
  };
}
const clone = (s) => ({ ...s, seq: { ...s.seq }, tasks: s.tasks.map((t) => ({ ...t, deps: [...t.deps], lane: t.lane && { ...t.lane } })), w: s.w && { ...s.w, picks: [...s.w.picks], asg: s.w.asg && { ...s.w.asg, lanes: [...s.w.asg.lanes], confs: [...s.w.asg.confs] }, mg: s.w.mg && { ...s.w.mg } } });

// The encoding: every value is one character, so two states are the same exactly when their strings are.
const V = {
  run: ["open", "complete", "wave_cap", "aborted"], bit: [0, 1, 2, 3], review: [null, "open", "busy", "none", "ship", "finding", "notfixed"],
  tst: ["pending", "active", "returned", "done", "skipped"], src: ["plan", "conflict", "verification", "finding", "operator"],
  lst: ["running", "interrupted", "checking", "attesting", "held", "returned", "done", "superseded"], res: [null, "pass", "fail", "empty", "crash", "dead"],
  att: [null, "assigned", "again", "fixed", "partial", "junk", "deviates", "noplan"], would: [null, "done", "checking", "returned"], by: [null, "attester", "operator"],
  out: [null, "crash", "ok", "flake", "same"], sc: [null, "none", "cycle"], gate: [null, "OPEN", "HELD"], unowned: [0, "waived", "on_base"],
};
const T = "0123456789abcdefghijklmnopqrstuvwxyz";
const put = (k, v) => { const i = V[k].indexOf(v); if (i < 0) throw new Error(`model state: ${k} = ${JSON.stringify(v)}`); return T[i]; };
const encLane = (l) => (l ? put("lst", l.st) + T[l.it] + put("res", l.res) + l.green + put("att", l.att) + l.miss + put("would", l.would) + put("by", l.by) + l.cur + l.merged + l.inHead + l.moved + l.acc : "-");
const names = (list, at) => list.map((i) => T[at[i]]).sort().join("");
const encTask = (t, at) => put("tst", t.st) + put("src", t.src) + t.ac + t.fo + (t.conf === null ? "-" : T[at[t.conf]]) + names(t.deps, at) + ":" + encLane(t.lane);
const encWave = (w, at) => (w ? `${names(w.picks, at)}/${w.asg ? names(w.asg.lanes, at) + "=" + put("out", w.asg.out) + names(w.asg.confs, at) + "!" + w.asg.err + w.asg.def + w.asg.gone : "-"}/${w.mg ? `${w.mg.ok}${w.mg.conf}${w.mg.err}${w.mg.def}${w.mg.same}` : "-"}/${w.retry}${w.att}${put("sc", w.sc)}${put("gate", w.gate)}${w.stale}${w.landed}${w.last}` : "-");
const encTop = (s) => put("run", s.run) + s.pause + s.hold + s.remote + s.change + s.spec + s.docker + T[s.wave] + T[s.cap] + s.raises + s.bad + s.dirty + s.runChecks + put("unowned", s.unowned) + put("review", s.review);
function encWith(s, order) {
  const at = []; order.forEach((i, k) => { at[i] = k; });
  return `${s.wait ? `~${s.wait === "close" ? s.wait : T[at[s.tasks.findIndex((t) => t.lane?.id === s.wait)]] ?? "gone"}` : ""}${encTop(s)}|${order.map((i) => encTask(s.tasks[i], at)).join(",")}|${encWave(s.w, at)}`;
}
export const encode = (s) => s.run === "aborted" || s.run === "wave_cap" ? s.run : encWith(s, s.tasks.map((_, i) => i));

const perms = (xs) => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));
const isSame = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const orderCache = new WeakMap();
// Orders that name the same build: plan tasks the configuration cannot tell apart are interchangeable, and so are the later
// tasks among themselves.
function orders(cfg, n) {
  if (!orderCache.has(cfg)) orderCache.set(cfg, new Map());
  const cache = orderCache.get(cfg);
  if (cache.has(n)) return cache.get(n);
  const plan = cfg.tasks.map((_, i) => i);
  const keeps = (p) => cfg.tasks.every((deps, i) => isSame(cfg.tasks[p[i]], deps.map((d) => p[d]))) && cfg.clash.every(([a, b]) => cfg.clash.some((c) => isSame([p[a], p[b]], c)));
  const out = perms(plan).filter(keeps).flatMap((p) => perms(Array.from({ length: n - plan.length }, (_, i) => plan.length + i)).map((q) => [...p, ...q]));
  cache.set(n, out);
  return out;
}
// The identity of a state up to renaming tasks: the least encoding over those orders.
export function canon(s, cfg) {
  if (s.run === "aborted" || s.run === "wave_cap") return s.run; // closed without a claim: nothing more to tell apart
  let best = null;
  for (const o of orders(cfg, s.tasks.length)) { const e = encWith(s, o); if (best === null || e < best) best = e; }
  return best;
}

// ---------- readers (names follow impl.mjs)

const isOpen = (t) => OPEN.has(t.st);
const landed = (t) => t.st === "skipped" || (t.st === "done" && (!t.lane || t.lane.merged === 1)); // unlanded()
export const blockersOf = (s, i) => s.tasks[i].deps.filter((d) => !landed(s.tasks[d]));
const openTasks = (s) => s.tasks.filter(isOpen);
// heldBranches(): the repair of the branch is not done, or its own branch is held back
const heldBack = (s, i) => s.tasks.some((r, j) => r.conf === i && r.st !== "skipped" && (r.st !== "done" || (r.lane && !r.lane.merged && heldBack(s, j))));
export const mergeable = (s) => s.tasks.flatMap((t, i) => (t.lane?.st === "done" && !t.lane.merged && !heldBack(s, i) ? [i] : []));
// routeCall(): repair tasks first
const ready = (s) => s.tasks.flatMap((t, i) => ((t.st === "pending" || t.st === "returned") && !blockersOf(s, i).length ? [i] : [])).sort((a, b) => (s.tasks[a].src === "plan") - (s.tasks[b].src === "plan") || a - b);
const unverified = (s) => (!s.w && !openTasks(s).length) || s.dirty === 1; // unverifiedWhy()
export const emptyWave = (s) => { const retry = mergeable(s).length > 0, verify = !openTasks(s).length && unverified(s); return retry || verify ? { retry, verify } : null; };
const inFlight = (s) => s.tasks.some((t) => t.lane && ["running", "checking", "attesting", "held"].includes(t.lane.st));
const capped = (s) => s.cap > 0 && s.wave >= s.cap;
const carried = (s) => s.unowned === "on_base" || s.tasks.some((t) => t.fo && t.st === "done"); // carriedFindings()
// gateOutdated(): the wave was found to have nothing to review, and that no longer holds
const outdated = (s, cfg) => cfg.fix.includes("gate-current") && s.w?.sc === "none" && (s.w.landed === 1 || carried(s));
const findingOpen = (s) => s.unowned !== 0 || s.tasks.some((t) => t.fo);
// mergeRuntimeProof(): the merge needs container receipts when an acceptance check it ran is due
const claimsDue = (s) => s.runChecks === 1 || s.tasks.some((t, i) => t.ac && t.st === "done" && !heldBack(s, i));

// completeBlockers(), most pressing first; empty: close complete is accepted
export function blockers(s) {
  const w = s.w, out = [];
  if (s.change & 2) out.push("a contract change blocks the build");
  if (s.change & 1) out.push("a contract change waits for the operator");
  if (s.hold) out.push("publication evidence held");
  if (!w || !w.mg || !w.gate) return [...out, "the latest wave has no recorded merge and gate"];
  if (unverified(s)) out.push("the run has not been verified in its current state");
  if (w.stale) out.push("the verification receipt is stale");
  if (!w.mg.ok) out.push("the latest merge has failing checks");
  if (w.mg.conf || w.mg.err) out.push("the latest merge had conflicts or errors");
  if (w.gate !== "OPEN") out.push("the latest gate cycle is HELD");
  if (w.mg.def) out.push("the latest merge skipped checks of steps that have not landed");
  if (inFlight(s)) out.push("lanes still in flight");
  if (openTasks(s).length) out.push("tasks are still open");
  return out;
}

// ---------- the calls

class Refusal { constructor(why) { this.message = why; } } // no Error: a stack trace per refused call is most of the run time
const need = (cond, why) => { if (!cond) throw new Refusal(why); };

const noAbort = (s) => need(!s.hold, "publication evidence is held: resolve_remote_hold first");
const noPause = (s) => need(!s.pause, "the run is paused");
// syncContractDrift(): what the spec says now against what the build was approved with. A held change stays held even when the
// spec is put back; a blocked one is restored.
const sync = (s) => { if (s.spec === 2) s.change |= 2; else { s.change &= ~2; if (s.spec === 1) s.change |= 1; } };
const noChange = (s) => { sync(s); need(!s.change, s.change & 2 ? "a contract change blocks the build: restore the spec" : "a contract change is held: approve_contract_change"); };

// places left for repair, finding and operator tasks; a finding without a task holds one for the task it will get
const room = (s, cfg) => cfg.extra - (s.tasks.length - cfg.tasks.length) - (s.unowned || (s.review === "finding" && !findingOpen(s)) ? 1 : 0);
const addTask = (s, src, more = {}) => { s.tasks.push({ id: `T-${++s.seq.task}`, st: "pending", src, deps: [], conf: null, ac: 0, fo: 0, lane: null, ...more }); return s.tasks.length - 1; };

// Forget what nothing reads any more, so that builds that differ only in their past are one state. A task outside the plan that
// is finished for good is dropped; plan tasks stay.
export function tidy(s, cfg) {
  for (const t of s.tasks) if (t.deps.length) t.deps = t.deps.filter((d) => !landed(s.tasks[d]));
  for (let i = s.tasks.length - 1; i >= cfg.tasks.length; i--) {
    const t = s.tasks[i];
    if (!landed(t) || t.fo) continue;
    if (t.ac) s.runChecks = 1; // the checks it took over still run at every merge
    s.tasks.splice(i, 1);
    const at = (j) => (j > i ? j - 1 : j), out = (list) => list.filter((j) => j !== i).map(at);
    for (const x of s.tasks) { x.deps = x.deps.map(at); if (x.conf !== null) x.conf = x.conf === i ? null : at(x.conf); }
    if (s.w) { s.w.picks = out(s.w.picks); if (s.w.asg) { s.w.asg.lanes = out(s.w.asg.lanes); s.w.asg.confs = out(s.w.asg.confs); } }
  }
  for (const t of s.tasks) {
    const l = t.lane;
    if (!l) continue;
    if (t.st === "skipped") { t.lane = null; continue; }
    if (TERMINAL.has(l.st)) Object.assign(l, { it: 0, res: null, att: null, miss: 0, would: null });
    if (l.merged) Object.assign(l, { green: 0, moved: 0, acc: 0, inHead: 1 });
    if (l.st === "checking") Object.assign(l, { att: null, miss: 0 });
    // whether the last iteration passed is read by resolve_task (accepted), and by a merge as "it has a diff"
    if (l.green === 1 && l.st !== "done" && l.st !== "attesting" && l.st !== "held" && !cfg.resolve.includes("accepted")) l.green = 0;
  }
  const w = s.w;
  if (w) {
    if (!w.asg && !w.mg) s.dirty = 0; // read only after the merge assignment that clears it
    if (w.mg) { w.asg = null; w.picks = w.picks.filter((i) => s.tasks[i].st !== "skipped" && (s.tasks[i].st !== "done" || s.tasks[i].fo)); }
    s.tasks.forEach((t, i) => { if (t.lane && !w.picks.includes(i)) t.lane.cur = 0; });
  }
  return s;
}

function openWave(s, picks) {
  for (const t of s.tasks) if (t.lane) t.lane.cur = 0;
  if (s.cap) s.wave++;
  s.w = { picks, asg: null, mg: null, retry: 0, att: 0, sc: null, gate: null, stale: 0, landed: 0, last: 0 };
}

// assign_wave_merge, also the second half of retry_wave_verification
function assignMerge(s) {
  const w = s.w;
  need(!w.mg, "the wave's merge is already recorded");
  need(!w.picks.some((i) => s.tasks[i].lane?.cur && !TERMINAL.has(s.tasks[i].lane.st)), "lanes of the wave are still active");
  need(!w.picks.some((i) => !s.tasks[i].lane?.cur && !["done", "skipped"].includes(s.tasks[i].st)), "picked tasks without a lane");
  const lanes = mergeable(s);
  need(!lanes.some((i) => s.tasks[i].lane.moved), "a lane branch moved since its recorded head");
  const def = s.tasks.some((t, i) => t.ac && (isOpen(t) || (t.st === "done" && heldBack(s, i)))) ? 1 : 0;
  w.asg = { lanes, out: null, confs: [], err: 0, def, gone: 0 };
  s.dirty = 0;
}

// closeTask(): everything the task held goes to `by`, to the run (on_base) or away (waived). Closing a repair closes the task
// whose branch it stood for.
function closeTask(s, i, kind, by) {
  const group = [i], T = s.tasks;
  for (const g of group) {
    const o = T[g].conf;
    if (o !== null && T[o].lane?.st === "done" && !T[o].lane.merged && T[o].st === "done") group.push(o);
  }
  need(by === undefined || !group.includes(by), "the named task is the one this repair stands for");
  if (by !== undefined) {
    const next = (x) => (x === by ? T[x].deps.filter((d) => !group.includes(d)) : T[x].deps.map((d) => (group.includes(d) ? by : d)));
    const seen = new Set();
    const loops = (x) => next(x).some((d) => d === by || (!seen.has(d) && (seen.add(d), loops(d))));
    need(!loops(by), "the hand-over would make the tasks wait on each other");
    const deps = T.map((_, x) => [...new Set(next(x))]);
    T.forEach((t, x) => { if (!group.includes(x)) t.deps = deps[x]; });
  } else for (const t of T) t.deps = t.deps.filter((d) => !group.includes(d));
  for (const g of group) {
    const t = T[g];
    if (by !== undefined) { T[by].ac |= t.ac; T[by].fo |= t.fo; } else {
      if (kind === "on_base" && t.ac) s.runChecks = 1;
      if (t.fo) s.unowned = kind;
    }
    const a = s.w?.asg;
    if (a?.lanes.includes(g)) { a.gone = 1; a.lanes = a.lanes.filter((x) => x !== g); a.confs = a.confs.filter((x) => x !== g); }
    Object.assign(t, { st: "skipped", ac: 0, fo: 0, conf: null, deps: [], lane: null });
  }
  s.dirty = 1;
}

// Each entry changes the state in place or refuses. `cfg.drop` names the guards a broken variant leaves out.
const CALLS = {
  route_wave(s, { tasks: ids }, cfg) {
    noAbort(s); noPause(s); noChange(s);
    need(cfg.drop.includes("route-unfinished") || !s.w || (s.w.mg && s.w.gate), "the wave is not finished");
    need(!capped(s), "the wave cap is reached");
    if (!ids.length) { need(emptyWave(s), "a wave without lanes has nothing to do"); openWave(s, []); return; }
    for (const i of ids) need(["pending", "returned"].includes(s.tasks[i].st), `the task is ${s.tasks[i].st}`);
    const picks = [];
    for (const i of ids) if (!blockersOf(s, i).length && picks.length < cfg.maxLanes && !picks.some((j) => cfg.clash.some((c) => c.includes(i) && c.includes(j)))) picks.push(i);
    if (picks.length) openWave(s, picks); // else { routed: false }: accepted, no wave opened
  },
  propose_task(s) { // route_wave with an operator_decision proposal
    noAbort(s); noPause(s); noChange(s);
    need(!s.w || (s.w.mg && s.w.gate), "the wave is not finished");
    need(!capped(s), "the wave cap is reached");
    openWave(s, [addTask(s, "operator")]);
  },
  assign_lane_iteration(s, { t: i }, cfg) {
    noAbort(s); noPause(s);
    const t = s.tasks[i], w = s.w;
    need(t.lane?.st !== "held", "the lane is held for the operator: answer_plan_hold");
    need(w, "no wave yet");
    need(w.picks.includes(i), "the task was not picked in this wave");
    need(!w.mg, "the wave is already merged");
    if (t.lane && ACTIVE.has(t.lane.st)) {
      need(t.lane.st !== "running", "an iteration is in flight");
      need(t.lane.st !== "attesting", "the lane awaits attestation");
      need(t.lane.it < cfg.iters, "the iteration cap is reached");
    } else {
      need(t.st === "pending" || t.st === "returned", `the task is ${t.st}`);
      t.lane = newLane(`L-${++s.seq.lane}`);
    }
    Object.assign(t.lane, { st: "running", res: null, att: null, miss: 0, by: null });
    t.st = "active";
  },
  record_lane_iteration(s, { t: i }, cfg) {
    const t = s.tasks[i], l = t.lane;
    need(l && (l.st === "running" || l.st === "interrupted"), "the lane awaits no iteration result");
    need(RECORDABLE.has(l.res), l.res === "crash" ? "the iteration failed in the runner: reset_lane" : "there is no result yet");
    need(l.res === "fail" || s.docker || !t.ac, "the container checks could not run");
    const res = l.res;
    l.it++; l.res = null;
    l.green = res === "fail" ? 0 : res === "empty" ? 2 : 1;
    if (res === "pass" || (res === "empty" && t.conf !== null)) l.st = "attesting";
    else if (res === "empty" || l.it >= cfg.iters) { l.st = "returned"; t.st = "returned"; }
    else l.st = "checking";
  },
  reset_lane(s, { t: i }) {
    const t = s.tasks[i], l = t.lane;
    need(l, "the task has no lane");
    need(l.st !== "held", "the lane is held for the operator: answer_plan_hold");
    if (l.st === "checking" || l.st === "attesting") { l.st = "returned"; t.st = "returned"; return; }
    need(l.st === "running" || l.st === "interrupted", `the lane is ${l.st}`);
    need(!RECORDABLE.has(l.res), "the iteration already finished: record_lane_iteration");
    l.st = "interrupted"; l.res = null;
  },
  assign_lane_attest(s, { t: i }) {
    noAbort(s); noPause(s);
    const l = s.tasks[i].lane;
    need(l?.st !== "held", "the lane is held for the operator: answer_plan_hold");
    need(l?.st === "attesting", "the lane is not attesting");
    l.miss = l.att === "again" ? 1 : 0;
    l.att = "assigned";
  },
  record_lane_attest(s, { t: i }, cfg) {
    const t = s.tasks[i], l = t.lane;
    need(l?.st === "attesting" && l.att, "no attestation is in flight");
    need(l.att !== "again", "the last attestation was not recorded: assign_lane_attest again");
    need(l.att !== "assigned", "the attester has not answered");
    need(l.att !== "junk", "the answer has no verdict line: assign_lane_attest again");
    if (l.att === "noplan" && !l.miss) { l.att = "again"; l.miss = 0; return; }
    if (l.att === "noplan" || l.att === "deviates") { Object.assign(l, { st: "held", would: "done", by: "attester", att: null, miss: 0 }); return; }
    if (l.att === "fixed" || cfg.drop.includes("attest-verdict")) { l.by = l.att === "fixed" ? "attester" : null; l.st = "done"; t.st = "done"; return; }
    if (l.it >= cfg.iters) { l.st = "returned"; t.st = "returned"; } else l.st = "checking";
  },
  answer_plan_hold(s, { t: i, answer }, cfg) {
    const t = s.tasks[i], l = t.lane;
    need(l?.st === "held", "the lane is not held");
    l.would = null;
    if (answer === "accept_deviation") { l.st = "done"; t.st = "done"; return; }
    l.by = null;
    if (answer === "return_task" || l.it >= cfg.iters) { l.st = "returned"; t.st = "returned"; } else l.st = "checking";
  },
  resolve_task(s, { t: i, kind, by }, cfg) {
    const t = s.tasks[i], l = t.lane;
    need(l?.st !== "held", "the lane is held for the operator: answer_plan_hold");
    need(isOpen(t), `the task is already ${t.st}`);
    if (kind === "accepted") {
      need(!l || !["running", "checking", "attesting"].includes(l.st), "a lane is in flight: reset_lane first");
      // acceptedLane() takes the task's last lane whatever its status, so a task the gate reopened can be accepted on a lane
      // that already landed (table edge lane.accepted_again)
      need(l && (l.st === "interrupted" || t.st === "returned") && (l.green || l.merged), "there is no passing iteration to accept");
      if (cfg.fix.includes("accept-landed")) need(!l.merged, "the lane already landed");
      need(!l.moved, "the lane branch moved");
      Object.assign(l, { st: "done", acc: 1, by: "operator" }); t.st = "done"; s.dirty = 1;
      return;
    }
    if (by !== undefined) need(isOpen(s.tasks[by]) || s.tasks[by].st === "done", "the named task is closed itself");
    need(!l || !ACTIVE.has(l.st) || l.st === "interrupted", "a lane is in flight: reset_lane first");
    closeTask(s, i, kind, by);
  },
  assign_wave_merge(s) {
    noAbort(s); noPause(s); noChange(s);
    need(s.w, "no wave yet");
    assignMerge(s);
  },
  record_wave_merge(s, _a, cfg) {
    const w = s.w, a = w?.asg;
    need(w, "no wave yet");
    need(!w.mg, "the wave's merge is already recorded");
    need(a, "assign_wave_merge first");
    need(a.out, "there is no result yet");
    need(a.out !== "crash", "the merge runner failed: assign_wave_merge again");
    need(!a.gone, "the assignment includes a lane that was closed since: assign_wave_merge again");
    const partial = a.confs.length || a.err;
    let failing = a.out !== "ok";
    if (!failing && !partial && claimsDue(s)) {
      need(s.docker, "the container checks could not run");
      if (s.bad === 2) { need(cfg.fix.includes("merge-container"), "a container check failed on the merged head, so there is no receipt"); failing = true; }
    }
    for (const i of a.lanes) if (s.tasks[i].lane.inHead) s.tasks[i].lane.merged = 1;
    for (const i of a.confs) if (!s.tasks.some((r) => r.conf === i && r.st !== "skipped")) addTask(s, "conflict", { conf: i });
    const same = a.out === "same" ? 1 : 0;
    w.retry = failing && !partial && w.att < 2 && !same ? 1 : 0;
    if (failing && !w.retry && !s.tasks.some((t) => t.src === "verification" && isOpen(t))) addTask(s, "verification");
    w.mg = { ok: failing ? 0 : 1, conf: a.confs.length ? 1 : 0, err: a.err, def: a.def || s.tasks.some((t) => t.ac && t.st === "done" && !landed(t)) ? 1 : 0, same };
    if (s.remote) { s.hold = 1; s.remote = 0; }
  },
  retry_wave_verification(s, _a, cfg) {
    noAbort(s); noPause(s);
    const w = s.w;
    need(w, "no wave yet"); need(w.mg, "record the current merge first");
    const due = cfg.fix.includes("retry-due");
    if (due) need(!w.mg.ok || w.stale, "the merge passed and its receipts are current");
    need(w.att < 2 || (due && w.mg.ok), "the verification retry budget is exhausted");
    need(!w.mg.same, "the last retry failed with the same failure lines");
    need(!(w.sc === "cycle" && s.review === "busy"), "gate reviews are in flight");
    if (w.stale) w.landed = 1;
    // last: the attempt before failed on this same head, so failing the same way again would settle it
    Object.assign(w, { att: due && w.mg.ok ? w.att : w.att + 1, last: !w.mg.ok && !w.stale ? 1 : 0, mg: null, asg: null, gate: null, sc: null, retry: 0, stale: 0 });
    noChange(s);
    assignMerge(s);
  },
  open_wave_gate(s, _a, cfg) {
    noAbort(s); noPause(s);
    const w = s.w;
    need(w, "no wave yet"); need(w.mg, "record_wave_merge first");
    if (cfg.fix.includes("retry-first")) need(!w.retry, "the wave's failed checks are due for a verification retry: retry_wave_verification first");
    if (outdated(s, cfg)) { w.sc = null; w.gate = null; }
    if (w.sc) return;
    if (!w.landed && !carried(s)) { w.sc = "none"; return; }
    need(s.review !== "busy", "a gate review of the last cycle is in flight");
    w.sc = "cycle"; s.review = "open";
  },
  record_wave_gate(s, _a, cfg) {
    const w = s.w;
    need(w, "no wave yet");
    if (cfg.fix.includes("retry-first")) need(!w.retry, "the wave's failed checks are due for a verification retry: retry_wave_verification first");
    need(w.sc, "open_wave_gate first");
    need(!(w.stale && w.mg.ok && claimsDue(s)), "the receipts are not for the current head");
    need(!outdated(s, cfg), "there is something to review now: open_wave_gate opens a cycle");
    if (w.sc === "none" && s.review === null) { w.gate = "OPEN"; return; } // nothing was ever reviewed: nothing to hold it
    if (s.review === "ship") { for (const t of s.tasks) if (t.st === "done") t.fo = 0; if (s.unowned === "on_base") s.unowned = 0; }
    w.gate = cfg.drop.includes("gate-verdict") || (s.review === "ship" && (!findingOpen(s) || cfg.drop.includes("gate-finding"))) ? "OPEN" : "HELD";
    // a finding nobody answers for gets a task; the done owner of one that is not fixed gets its work back
    const orphan = s.unowned === "waived" || (s.review === "notfixed" && s.unowned === "on_base") || (s.review === "finding" && !findingOpen(s));
    if (s.review === "notfixed") { for (const t of s.tasks) if (t.fo && t.st === "done") t.st = "returned"; s.review = "finding"; }
    if (orphan) { s.unowned = 0; addTask(s, "finding", { fo: 1 }); }
  },
  pause_impl_run(s) { s.pause = 1; },
  unpause_impl_run(s) { s.pause = 0; },
  approve_contract_change(s) { need(s.change & 1, "no contract change is held"); s.change &= ~1; if (s.spec === 1) s.spec = 0; },
  resolve_remote_hold(s) { need(s.hold, "no publication evidence is held"); s.hold = 0; },
  set_wave_cap(s) { need(s.cap > 0 && s.raises > 0, "the cap is at its maximum"); s.cap++; s.raises--; },
  close_impl_run(s, { outcome }, cfg) {
    sync(s);
    if (outcome === "complete") { const b = blockers(s).filter((x) => !(cfg.drop.includes("close-stale") && /stale/.test(x)) && !(cfg.drop.includes("close-unverified") && /not been verified/.test(x))); need(!b.length, `complete refused: ${b[0]}`); }
    if (outcome === "wave_cap") { need(capped(s), "the wave cap is not reached"); need(!inFlight(s), "lanes are still in flight"); }
    s.run = outcome;
  },
};

const EVENTS = {
  lane_finishes(s, { t: i, out }) { const l = s.tasks[i].lane; need(l?.st === "running" && !l.res, "no iteration runs"); l.res = out; },
  attester_answers(s, { t: i, out }) { const l = s.tasks[i].lane; need(l?.att === "assigned", "no attester runs"); l.att = out; },
  // the branches that merged are on the integration head from now on, recorded or not
  merge_finishes(s, { confs, errs, checks, bad }) {
    const w = s.w, a = w?.asg; need(a && !a.out && !w.mg, "no merge runs");
    for (const i of a.lanes) if (!confs.includes(i) && !errs.includes(i) && !s.tasks[i].lane.inHead) { s.tasks[i].lane.inHead = 1; if (s.tasks[i].lane.green !== 2) w.landed = 1; }
    Object.assign(a, { out: checks, confs: [...confs], err: errs.length ? 1 : 0 });
    s.bad = bad;
  },
  merge_crashes(s) { const a = s.w?.asg; need(a && !a.out && !s.w.mg, "no merge runs"); a.out = "crash"; },
  gate_lane_starts(s) { need(s.w?.sc && ["open", "none"].includes(s.review), "there is no gate lane to start"); s.review = "busy"; },
  gate_reviewed(s, { out }) { need(s.review === "busy", "no gate lane runs"); s.review = out; },
  head_moves(s) { need(s.w?.mg && !s.w.stale, "there is no receipt to make stale"); s.w.stale = 1; },
  branch_moves(s, { t: i }) { s.tasks[i].lane.moved = 1; },
  branch_restored(s, { t: i }) { s.tasks[i].lane.moved = 0; },
  remote_moves(s) { s.remote = 1; },
  spec_edited(s, { to }) { s.spec = to; },
  docker_stops(s) { s.docker = 0; },
  docker_starts(s) { s.docker = 1; },
};
// The two calls that wait in the middle (cfg.races): the first half ends at the wait, the second reloads the run and writes.
const RACES = {
  reset_waits(s, { t: i }) { const l = s.tasks[i].lane; need(l && ["running", "interrupted"].includes(l.st) && !RECORDABLE.has(l.res), "no kill to wait for"); need(!s.wait, "one wait at a time"); s.wait = l.id; },
  reset_writes(s, _a, cfg) {
    const t = s.tasks.find((x) => x.lane?.id === s.wait);
    s.wait = 0;
    need(t, "the lane is gone");
    if (cfg.fix.includes("reset-race")) need(["running", "interrupted"].includes(t.lane.st) && !RECORDABLE.has(t.lane.res), `the lane is ${t.lane.st} now`);
    t.lane.st = "interrupted"; t.lane.res = null;
  },
  close_waits(s) { need(!s.wait, "one wait at a time"); s.wait = "close"; },
  close_writes(s, _a, cfg) { s.wait = 0; if (cfg.fix.includes("abort-race")) need(s.run === "open", "the run was closed meanwhile"); s.run = "aborted"; },
};
export const TOOLS = Object.keys(CALLS);
const SAVES_FIRST = new Set(["route_wave", "propose_task", "assign_wave_merge", "retry_wave_verification", "close_impl_run"]);

// raw: leave out tidy() (machine/edges.mjs reads which entities a step moves)
export function step(s, a, cfg, { raw = false } = {}) {
  if (s.run !== "open" && a.do !== "close_writes") return { state: s, ok: false, why: "the run is closed" };
  const fn = CALLS[a.do] ?? EVENTS[a.do] ?? RACES[a.do];
  if (!fn) throw new Error(`unknown action ${a.do}`);
  const next = clone(s);
  try { fn(next, a, cfg); } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    if (!SAVES_FIRST.has(a.do)) return { state: s, ok: false, why: e.message };
    // the old merge is archived before the assignment of a retry refuses; elsewhere only a contract change is saved
    if (a.do === "retry_wave_verification" && s.w?.mg && !next.w.mg) return { state: tidy(next, cfg), ok: false, why: e.message };
    return { state: next.change === s.change ? s : { ...clone(s), change: next.change }, ok: false, why: e.message };
  }
  return { state: raw ? next : tidy(next, cfg), ok: true };
}

// ---------- actions on offer

const subsets = (xs, max) => { let out = [[]]; for (const x of xs) out = [...out, ...out.filter((y) => y.length < max).map((y) => [...y, x])]; return out.filter((x) => x.length); };
// The tracker calls worth trying in a state: every tool, with each argument that names something. Some are refused; the
// conformance driver sends those too.
export function calls(s, cfg) {
  const out = [], tool = (d, x = {}) => out.push({ who: "tool", do: d, ...x }), op = (d, x = {}) => out.push({ who: "op", do: d, ...x });
  const rd = ready(s);
  for (const ids of subsets(rd, cfg.maxLanes)) if (!cfg.clash.some((c) => c.every((x) => ids.includes(x)))) tool("route_wave", { tasks: ids });
  const taken = s.tasks.findIndex((t) => t.st === "done" || t.st === "active");
  if (taken >= 0) tool("route_wave", { tasks: [taken] });
  tool("route_wave", { tasks: [] });
  // new work is proposed only when nothing else is left to route (the tracker takes a proposal between any two waves)
  if (cfg.propose && room(s, cfg) > 0 && !openTasks(s).length && !emptyWave(s) && s.w?.gate) op("propose_task");
  for (const [i, t] of s.tasks.entries()) {
    if (t.st === "skipped") continue;
    if (cfg.stragglers || !s.w?.asg) tool("assign_lane_iteration", { t: i });
    if (t.lane) for (const d of ["record_lane_iteration", "reset_lane", "assign_lane_attest", "record_lane_attest"]) tool(d, { t: i });
    if (t.lane?.st === "held") for (const answer of ["back_to_plan", "accept_deviation", "return_task"]) op("answer_plan_hold", { t: i, answer });
    for (const kind of cfg.resolve) {
      if (kind !== "superseded_by") op("resolve_task", { t: i, kind });
      else for (const j of s.tasks.keys()) if (j !== i && s.tasks[j].st !== "skipped") op("resolve_task", { t: i, kind, by: j });
    }
  }
  for (const d of ["assign_wave_merge", "record_wave_merge", "retry_wave_verification", "open_wave_gate", "record_wave_gate"]) tool(d);
  if (cfg.races) {
    if (!s.wait) { for (const [i, t] of s.tasks.entries()) if (t.lane && t.st === "active") tool("reset_waits", { t: i }); tool("close_waits"); }
    else tool(s.wait === "close" ? "close_writes" : "reset_writes");
  }
  if (cfg.pause) op(s.pause ? "unpause_impl_run" : "pause_impl_run");
  if (cfg.contract) op("approve_contract_change");
  if (cfg.remote) op("resolve_remote_hold");
  if (cfg.cap) op("set_wave_cap");
  for (const outcome of ["complete", ...(cfg.cap ? ["wave_cap"] : []), "aborted"]) tool("close_impl_run", { outcome });
  return out;
}
// What workers and the world may do now
export function events(s, cfg) {
  if (s.run !== "open") return [];
  const out = [], work = (d, x = {}) => out.push({ who: "work", do: d, ...x }), env = (d, x = {}) => out.push({ who: "env", do: d, ...x });
  const w = s.w;
  for (const [i, t] of s.tasks.entries()) {
    const l = t.lane;
    if (l?.st === "running" && !l.res) for (const o of cfg.lane) work("lane_finishes", { t: i, out: o });
    if (l?.st === "attesting" && l.att === "assigned") for (const o of cfg.attest) if (cfg.planAdherence || !["deviates", "noplan"].includes(o)) work("attester_answers", { t: i, out: o });
    if (cfg.drift && l?.st === "done" && !l.inHead && !w?.asg) env(l.moved ? "branch_restored" : "branch_moves", { t: i });
  }
  if (w?.asg && !w.asg.out && !w.mg) {
    for (const m of mergeOutcomes(s, cfg)) work("merge_finishes", m);
    if (cfg.mergeCrash) work("merge_crashes");
  }
  if (w?.sc && ["open", "none"].includes(s.review)) work("gate_lane_starts");
  if (s.review === "busy") for (const o of cfg.gate) {
    if (o === "finding" && (findingOpen(s) || room(s, cfg) < 1)) continue; // one live finding
    if (o === "notfixed" && !carried(s)) continue;
    work("gate_reviewed", { out: o });
  }
  if (cfg.move && w?.mg && !w.stale) env("head_moves");
  if (cfg.remote && w?.asg && !s.remote) env("remote_moves");
  if (cfg.contract) for (const to of [0, 1, 2]) if (to !== s.spec) env("spec_edited", { to });
  if (cfg.docker) env(s.docker ? "docker_stops" : "docker_starts");
  return out;
}
function mergeOutcomes(s, cfg) {
  const lanes = s.w.asg.lanes, out = [];
  // a repair's branch merges before the branch it repairs: once it is in, so is the other; if it is not, the other conflicts again
  const repairOf = (i) => lanes.find((j) => s.tasks[j].conf === i);
  const depth = (i) => { let n = 0; for (let r = repairOf(i); r !== undefined; r = repairOf(r)) n++; return n; };
  let opts = [{ confs: [], errs: [] }];
  for (const i of [...lanes].sort((a, b) => depth(a) - depth(b) || a - b)) opts = opts.flatMap((o) => {
    if (s.tasks[i].lane.inHead) return [o];
    const r = repairOf(i), conflict = { ...o, confs: [...o.confs, i] };
    if (r !== undefined) return o.confs.includes(r) || o.errs.includes(r) ? [conflict] : [o];
    return cfg.merge.map((m) => (m === "clean" ? o : m === "conflict" ? conflict : { ...o, errs: [...o.errs, i] }));
  });
  for (const o of opts) {
    const repairs = o.confs.filter((i) => !s.tasks.some((r) => r.conf === i && r.st !== "skipped")).length;
    const lands = lanes.some((i) => !s.tasks[i].lane.inHead && s.tasks[i].lane.green !== 2 && !o.confs.includes(i) && !o.errs.includes(i));
    const bads = lands ? [0, ...(cfg.checks.includes("bad") ? [1] : []), ...(cfg.checks.includes("badc") ? [2] : [])] : [s.bad];
    for (const bad of bads) for (const checks of [...(bad === 1 ? ["flake"] : cfg.checks.includes("flake") ? ["ok", "flake"] : ["ok"]), ...(s.w.last && bad === 1 ? ["same"] : [])]) {
      const failing = checks !== "ok" || bad === 2, retry = failing && !o.confs.length && !o.errs.length && s.w.att < 2 && checks !== "same";
      const fresh = repairs + (failing && !retry && !s.tasks.some((t) => t.src === "verification" && isOpen(t)) ? 1 : 0);
      if (fresh <= room(s, cfg)) out.push({ ...o, checks, bad });
    }
  }
  // No place left for the repair of a defect that stays: it turns out to be gone. Without this the bound on tasks, not the
  // tracker, would hold the build.
  return out.length ? out : [{ ...opts.find((o) => o.confs.every((i) => s.tasks.some((r) => r.conf === i && r.st !== "skipped"))), checks: "ok", bad: 0 }];
}
export const enabled = (s, cfg) => (s.run !== "open" ? [] : [...calls(s, cfg).filter((a) => step(s, a, cfg).ok), ...events(s, cfg)]);

// ---------- impl_status.next (nextHintsOf, nextHints, nextWithPause)

// Each hint is an action, { wait } for a worker that is still to run, or { say } for words that name no call.
const DROPPED_BY_CHANGE = new Set(["route_wave", "assign_wave_merge", "close_impl_run", "propose_task"]);
const DROPPED_BY_PAUSE = new Set(["assign_lane_iteration", "assign_lane_attest", "assign_wave_merge", "retry_wave_verification", "open_wave_gate", "route_wave", "propose_task"]);
export function hints(s, cfg) {
  if (s.run !== "open") return [];
  let hs = baseHints(s, cfg);
  if (s.change) hs = [...(s.change & 2 ? [{ say: "a contract change blocks the build: restore the spec" }] : []), ...(s.change & 1 ? [{ who: "op", do: "approve_contract_change" }] : []), ...hs.filter((h) => !DROPPED_BY_CHANGE.has(h.do))];
  if (s.pause) hs = [{ who: "op", do: "unpause_impl_run" }, ...hs.filter((h) => !DROPPED_BY_PAUSE.has(h.do))];
  return hs;
}
function baseHints(s, cfg) {
  const w = s.w, tool = (d, x = {}) => ({ who: "tool", do: d, ...x });
  if (s.hold) return [{ who: "op", do: "resolve_remote_hold" }];
  if (w?.retry && cfg.fix.includes("retry-first") && w.sc === "cycle" && s.review === "busy") return [{ wait: "the gate reviews" }];
  if (w?.retry) return [tool("retry_wave_verification")];
  const rd = ready(s), route = rd.length ? tool("route_wave", { tasks: rd }) : null, merge = tool("route_wave", { tasks: [] });
  const noStart = () => { const i = s.tasks.findIndex((t) => t.st === "pending" || t.st === "returned"); return i < 0 ? { say: "no open task can start" } : { who: "op", do: "resolve_task", t: i, kind: "waived" }; };
  if (!w) return [openTasks(s).length ? route ?? noStart() : merge];
  const out = [];
  for (const i of w.picks) {
    const t = s.tasks[i], l = t.lane?.cur ? t.lane : null;
    if (!l) { if (t.st !== "done" && t.st !== "skipped") out.push(tool("assign_lane_iteration", { t: i })); continue; }
    if (l.st === "checking") out.push(tool("assign_lane_iteration", { t: i }));
    else if (l.st === "held") out.push({ who: "op", do: "answer_plan_hold", t: i, answer: "back_to_plan" });
    else if (l.st === "attesting") out.push(l.att === "assigned" ? { wait: "the attester", t: i } : tool(l.att && l.att !== "again" ? "record_lane_attest" : "assign_lane_attest", { t: i }));
    else if (l.st === "interrupted") out.push(tool(RECORDABLE.has(l.res) ? "record_lane_iteration" : "assign_lane_iteration", { t: i }));
    else if (l.st === "running") out.push(!l.res ? { wait: "the iteration", t: i } : tool(RECORDABLE.has(l.res) ? "record_lane_iteration" : "reset_lane", { t: i }));
  }
  if (out.length) return out;
  if (w.mg && w.gate && w.stale && !unverified(s) && !s.change) {
    if (w.att >= 2 && !cfg.fix.includes("retry-due")) return [tool("close_impl_run", { outcome: "aborted" })];
    if (!w.mg.same && (w.att < 2 || w.mg.ok)) return [tool("retry_wave_verification")];
  }
  if (!w.asg && !w.mg) return [tool("assign_wave_merge")];
  if (!w.mg) return [w.asg.out === "crash" || (w.asg.gone && cfg.fix.includes("hint-reassign")) ? tool("assign_wave_merge") : w.asg.out ? tool("record_wave_merge") : { wait: "the merge runner" }];
  if (!w.sc || (outdated(s, cfg) && (!w.gate || (w.gate === "HELD" && !openTasks(s).length)))) return [s.review === "busy" && cfg.fix.includes("hint-reviewer") ? { wait: "the gate reviews" } : tool("open_wave_gate")];
  if (!w.gate) return [w.sc === "cycle" && ["open", "busy"].includes(s.review) ? { wait: "the gate reviews" } : tool("record_wave_gate")];
  const b = blockers(s), retry = mergeable(s).length > 0;
  if (!b.length && !retry) return [tool("close_impl_run", { outcome: "complete" })];
  if (capped(s)) return [tool("close_impl_run", { outcome: "wave_cap" })];
  if (retry) return [merge, ...(route ? [route] : [])];
  if (emptyWave(s)?.verify) return [merge];
  if (route) return [route];
  if (openTasks(s).length) return [noStart()];
  const clean = w.mg.ok && !w.mg.def && !w.mg.conf && !w.mg.err;
  return [...(w.gate !== "OPEN" ? [["open", "busy", "none"].includes(s.review) ? { wait: "the gate reviews" } : tool("record_wave_gate")] : []), ...(!clean || w.gate === "OPEN" ? [{ who: "op", do: "propose_task" }] : [])];
}

// ---------- what a saved run shows

// The part of a state that the run's own JSON holds: what workers and the world did but nobody recorded is left out. Two builds
// with the same picture are the same to every tool that does not look at the disk. machine/abstract.mjs makes the same picture
// from a real run; conform.mjs compares the two after every step.
export function observe(s) {
  const name = (i) => s.tasks[i].id, w = s.w;
  return {
    run: s.run, pause: s.pause, hold: s.hold, change: s.change, ...(s.cap ? { wave: s.wave, cap: s.cap } : {}), dirty: s.dirty, unowned: s.unowned,
    tasks: Object.fromEntries(s.tasks.filter((t) => t.st !== "skipped").map((t) => {
      const l = t.lane, live = l && !TERMINAL.has(l.st);
      return [t.id, {
        st: t.st, src: t.src, deps: t.deps.map(name).sort(), ac: t.ac, fo: t.fo, ...(t.conf === null ? {} : { conf: name(t.conf) }),
        lane: l && { id: l.id, st: l.st, merged: l.merged, ...(live ? { cur: l.cur, it: l.it } : {}), ...(l.st === "attesting" ? { att: l.att === null || l.att === "again" ? l.att : "assigned" } : {}), ...(l.st === "held" ? { would: l.would } : {}), ...(l.st === "done" ? { by: l.by } : {}) },
      }];
    })),
    w: w && { picks: w.picks.filter((i) => isOpen(s.tasks[i])).map(name).sort(), asg: w.asg && { lanes: [...w.asg.lanes.map(name)].sort(), def: w.asg.def }, mg: w.mg && { ok: w.mg.ok, conf: w.mg.conf, err: w.mg.err, def: w.mg.def, same: w.mg.same }, retry: w.retry, att: w.att, sc: w.sc, gate: w.gate },
  };
}

// ---------- properties of one state (P2). P1 (progress) and P1b (hint truth) need the graph: check.mjs

export const props = [
  { id: "P2-gate", says: "an OPEN gate rests on a review that shipped, or nothing was ever there to review", check: (s) => s.w?.gate !== "OPEN" || s.review === "ship" || s.review === null },
  { id: "P2-finding", says: "no gate is OPEN while a finding has no fix", check: (s) => s.w?.gate !== "OPEN" || (s.unowned !== "waived" && !s.tasks.some((t) => t.fo && isOpen(t))) },
  { id: "P2-done", says: "a done task was attested FIXED, accepted by the operator, or its finding was attested FIXED at the gate", check: (s) => s.tasks.every((t) => t.st !== "done" || Boolean(t.lane?.by || t.byGate)) },
  { id: "P2-complete", says: "a complete build has a passing merge of the current head, an OPEN gate, every task landed or closed, and no defect on its head that a check of the build looks for", check: (s) => s.run !== "complete" || (s.w?.mg?.ok === 1 && !s.w.stale && !s.dirty && s.w.gate === "OPEN" && s.tasks.every(landed) && (s.bad === 0 || (s.bad === 2 && !claimsDue(s)))) },
];
export const checkProps = (s) => props.filter((p) => !p.check(s)).map((p) => ({ prop: p.id, detail: `not true here: ${p.says}` }));
// The label of an open state that only a used-up wave budget holds
export const atCap = (s) => s.run === "open" && capped(s) && s.raises === 0;

export function describe(s, a) {
  const name = (i) => s.tasks[i]?.id ?? `task ${i}`, list = (xs) => xs.map(name).join(", ");
  if (a.wait) return `wait for ${a.wait}${a.t === undefined ? "" : ` of ${name(a.t)}`}`;
  if (a.say) return a.say;
  const bits = [a.t === undefined ? null : name(a.t), a.tasks ? `[${list(a.tasks)}]` : null, a.kind, a.by === undefined ? null : name(a.by), a.answer, a.outcome, a.out, a.to === undefined ? null : ["as approved", "weakened", "unreadable"][a.to],
    a.confs?.length ? `conflict: ${list(a.confs)}` : null, a.errs?.length ? `error: ${list(a.errs)}` : null, a.checks ? `checks ${a.checks}` : null, [null, "(a defect is on the head)", "(a container defect is on the head)"][a.bad ?? 0]];
  return [a.do, ...bits.filter(Boolean)].join(" ");
}
