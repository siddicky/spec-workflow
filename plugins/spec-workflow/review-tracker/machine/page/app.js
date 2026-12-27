import * as M from "./model.js";
import { PROGRESS } from "./progress.js";
const $ = (id) => document.getElementById(id);
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let name = "tiny", acts = [], s, cfg;
const makeCfg = () => M.config({ ...M.configs[name], ...($("fix").checked ? { fix: [] } : {}) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const id = (i) => s.tasks[i]?.id ?? `task ${i + 1}`;
const ids = (xs) => xs.map(id).join(" and ");

// ---------- words
const PLAIN = {
  route_wave: (a) => (a.tasks.length ? `Start a wave with ${ids(a.tasks)}` : "Start a wave that only merges and verifies"),
  propose_task: () => "Propose a new task to fix what is left",
  assign_lane_iteration: (a) => `Give ${id(a.t)} to an executor`,
  record_lane_iteration: (a) => `Record what the executor did on ${id(a.t)}`,
  reset_lane: (a) => `Reset the lane of ${id(a.t)}`,
  assign_lane_attest: (a) => `Send ${id(a.t)} to an attester`,
  record_lane_attest: (a) => `Record the attester's answer on ${id(a.t)}`,
  answer_plan_hold: (a) => `Plan hold on ${id(a.t)}: ${a.answer.replace(/_/g, " ")}`,
  resolve_task: (a) => `Close ${id(a.t)} by hand: ${a.kind.replace(/_/g, " ")}${a.by === undefined ? "" : ` ${id(a.by)}`}`,
  assign_wave_merge: () => "Start the merge",
  record_wave_merge: () => "Record the merge result",
  retry_wave_verification: () => "Verify the same merge again",
  open_wave_gate: () => "Open the gate review",
  record_wave_gate: () => "Record the gate",
  set_wave_cap: () => "Allow one more wave",
  pause_impl_run: () => "Pause the build", unpause_impl_run: () => "Unpause the build",
  approve_contract_change: () => "Approve the contract change",
  resolve_remote_hold: () => "Settle the remote change",
  close_impl_run: (a) => ({ complete: "Close the build as complete", wave_cap: "Close the build: out of waves", aborted: "Abort the build" })[a.outcome],
  lane_finishes: (a) => `${id(a.t)}: ${({ pass: "executor finishes, checks pass", fail: "executor finishes, a check fails", empty: "executor changes nothing", crash: "executor crashes" })[a.out]}`,
  attester_answers: (a) => `${id(a.t)}: ${({ fixed: "attester says FIXED", partial: "attester says PARTIAL", junk: "attester's answer is unreadable", deviates: "attester says it departs from the plan", noplan: "attester forgets the PLAN line" })[a.out]}`,
  merge_finishes: (a) => `Merge ends: ${[a.confs?.length ? `${ids(a.confs)} conflicts` : "", a.errs?.length ? `${ids(a.errs)} fails to merge` : "", ({ ok: a.bad === 2 ? "commands pass" : "all checks pass", flake: "a check fails", same: "the same check fails again" })[a.checks], a.bad === 2 ? "a container check fails on the merged code" : a.bad === 1 ? "the merged code has a defect" : ""].filter(Boolean).join(", ")}`,
  merge_crashes: () => "The merge runner crashes",
  gate_lane_starts: () => "The gate reviewer starts",
  gate_reviewed: (a) => `Gate review: ${({ ship: "ship it", finding: "must-fix finding", notfixed: "earlier finding is not fixed", none: "reviewer dies" })[a.out]}`,
  head_moves: () => "Someone moves the integration branch", remote_moves: () => "Someone pushes to the remote",
  branch_moves: (a) => `Someone moves ${id(a.t)}'s branch`, branch_restored: (a) => `${id(a.t)}'s branch is put back`,
  docker_stops: () => "Docker stops", docker_starts: () => "Docker starts again",
  spec_edited: (a) => ["The spec is restored", "Someone weakens the spec", "The spec becomes unreadable"][a.to],
};
const words = (a) => (PLAIN[a.do] ? PLAIN[a.do](a) : M.describe(s, a));
const GROUPS = [["tool", "Tracker calls it accepts now"], ["work", "Workers finish"], ["env", "The world interferes"], ["op", "Your decisions"]];

// ---------- the board
const LANE = { running: [1, "at work"], interrupted: [1, "interrupted", 1], checking: [1, "needs another go"], attesting: [2, "being checked"], held: [2, "held for you", 1], returned: [0, "back in the queue"], superseded: [0, "replaced"], done: [3, "ready to merge"] };
function taskAt(t) {
  if (t.st === "skipped") return [4, "closed by hand"];
  if (t.lane?.merged) return [4, "landed"];
  if (t.st === "done") return [3, "ready to merge"];
  if (t.lane && LANE[t.lane.st] && t.st !== "pending") { const r = LANE[t.lane.st]; return t.lane.st === "running" && t.lane.res ? [1, t.lane.res === "crash" ? "crashed" : "result is in", t.lane.res === "crash"] : r; }
  return [0, t.deps.some((d) => !["skipped"].includes(s.tasks[d].st) && !s.tasks[d].lane?.merged) ? `waits on ${ids(t.deps)}` : t.st === "returned" ? "back in the queue" : "waiting"];
}
const line = (label, names, at, note, bad) => `<div class="line"><b>${esc(label)}</b>${names.map((n, i) => `<div class="st ${i < at ? "past" : i === at ? (bad ? "bad" : "at") : ""}">${i === at ? esc(note) : esc(n)}</div>`).join("")}</div>`;
function waveAt() {
  const w = s.w;
  if (s.run !== "open") return [4, { complete: "complete", aborted: "aborted", wave_cap: "out of waves" }[s.run], s.run !== "complete"];
  if (s.hold) return [1, "held: remote changed", 1];
  if (!w) return [0, "no wave yet"];
  if (w.gate) return [3, w.gate === "OPEN" ? "gate open" : "gate held", w.gate !== "OPEN"];
  if (w.sc) return [2, s.review === "busy" ? "review running" : ["ship", "finding", "notfixed"].includes(s.review) ? "review is in" : "gate review"];
  if (w.mg) return [1, w.retry ? "verify again" : w.mg.ok ? "merged, checks pass" : "merged, checks fail", !w.mg.ok];
  if (w.asg) return [1, w.asg.out ? (w.asg.out === "crash" ? "merge crashed" : "result to record") : "merging", w.asg.out === "crash"];
  return [0, "lanes at work"];
}
function board() {
  $("board").innerHTML = s.tasks.map((t) => line(t.id, ["Waiting", "Executor", "Attester", "Ready", "Landed"], ...taskAt(t))).join("")
    + `<div class="wave">${line("Build", ["Wave", "Merge", "Review", "Gate", "Closed"], ...waveAt())}</div>`;
}

// ---------- can it still finish? Search from this state with nobody outside putting things right by luck
const luck = (a) => ["branch_restored", "docker_starts", "spec_edited"].includes(a.do) || (a.checks === "flake" && a.bad !== 1);
const GOOD = (a) => a.out === "pass" || a.out === "fixed" || a.out === "ship" || (a.do === "merge_finishes" && a.checks === "ok" && !a.bad && !a.confs?.length && !a.errs?.length);
function wayOut(from, limit = 25000) {
  if (from.run !== "open") return { path: [] };
  const seen = new Set([M.canon(from, cfg)]), nodes = [{ s: from, p: -1, a: null }], buckets = [[0]];
  let count = 0;
  for (;;) {
    let b = 0; while (b < buckets.length && !buckets[b]?.length) b++;
    if (b >= buckets.length) return { path: null, proven: true, count };
    const i = buckets[b].shift(), n = nodes[i];
    if (++count > limit) return { path: null, proven: false, count };
    const hints = M.hints(n.s, cfg);
    const next = [...M.enabled(n.s, cfg).filter((a) => !luck(a) && a.outcome !== "aborted" && a.outcome !== "wave_cap")];
    for (const a of next) {
      const r = M.step(n.s, a, cfg); if (!r.ok) continue;
      const k = M.canon(r.state, cfg); if (seen.has(k)) continue; seen.add(k);
      nodes.push({ s: r.state, p: i, a });
      if (r.state.run === "complete") { const path = []; for (let q = nodes.length - 1; nodes[q].p >= 0; q = nodes[q].p) path.unshift(nodes[q].a); return { path }; }
      const cost = b + (hints.some((h) => h.do === a.do) || GOOD(a) ? 0 : a.who === "op" ? 3 : a.who === "env" ? 6 : 2);
      (buckets[cost] ??= []).push(nodes.length - 1);
    }
    for (let q = 0; q < buckets.length; q++) buckets[q] ??= [];
  }
}
let out = null;
function verdict() {
  const v = $("verdict"), t = $("vtext"), b = $("way");
  v.className = ""; b.hidden = true;
  if (s.run === "complete") { t.textContent = "Complete: merged, checked and through its gate."; return; }
  if (s.run !== "open") { t.textContent = s.run === "aborted" ? "Aborted." : "Closed because the waves ran out."; v.className = "stuck"; return; }
  out = wayOut(s);
  if (out.path) { t.textContent = `Yes: it can still complete, ${out.path.length} step${out.path.length === 1 ? "" : "s"} from here.`; b.hidden = false; }
  else if (out.proven) { t.textContent = `No: this build is stuck. All ${out.count.toLocaleString("en")} states reachable from here were searched and none completes; only abort is left.`; v.className = "stuck"; }
  else t.textContent = `Not settled: no way to complete in the first ${out.count.toLocaleString("en")} states searched from here.`;
}

// ---------- moves
let shown = [];
function moves() {
  const hints = M.hints(s, cfg), en = M.enabled(s, cfg);
  shown = en;
  const isHint = (a) => hints.some((h) => h.do === a.do && (h.t === undefined || h.t === a.t) && (!h.tasks || same(h.tasks, a.tasks)) && (!h.outcome || h.outcome === a.outcome) && (!h.kind || h.kind === a.kind) && (!h.answer || h.answer === a.answer));
  const wait = hints.find((h) => h.wait), say = hints.find((h) => h.say);
  $("moves").innerHTML = (wait || say ? `<p style="margin-top:12px">The tracker says: ${esc(wait ? M.describe(s, wait) : say.say)}.</p>` : "")
    + GROUPS.map(([who, title]) => { const list = en.map((a, i) => [a, i]).filter(([a]) => a.who === who); return list.length ? `<div class="grp"><h3>${title}</h3><div class="row">${list.map(([a, i]) => `<button data-i="${i}" class="${isHint(a) ? "hint" : ""}">${esc(words(a))}${who === "tool" || who === "op" ? `<small>${esc(a.do)}</small>` : ""}</button>`).join("")}</div></div>` : ""; }).join("");
}
function render() {
  cfg = makeCfg(); s = M.initial(cfg);
  const items = [];
  for (const a of acts) { const w = words(a), r = M.step(s, a, cfg); items.push(`<li class="${r.ok ? "" : "no"}">${esc(w)}${r.ok ? "" : `. Refused: ${esc(r.why)}`}</li>`); s = r.state; }
  $("log").innerHTML = items.join("") || "<li>Build created, plan approved</li>";
  $("log").scrollTop = 1e6;
  board(); moves(); verdict();
  $("undo").disabled = !acts.length;
  $("follow").disabled = s.run !== "open";
}
const act = (a) => { acts.push(a); render(); };

// The tracker's own advice; where it says wait, the worker finishes well
function nextByHint(state, lucky = () => true) {
  const hs = M.hints(state, cfg), h = hs.find((x) => x.do);
  if (h) return h;
  const work = M.enabled(state, cfg).filter((a) => a.who === "work");
  return work.find((a) => GOOD(a) && lucky()) ?? work.find((a) => a.do === "gate_lane_starts") ?? work.find((a) => a.do !== "merge_crashes") ?? work[0];
}
$("follow").onclick = () => { const a = nextByHint(s); if (a) act(a); };
$("undo").onclick = () => { acts.pop(); render(); };
$("restart").onclick = () => { acts = []; render(); };
$("way").onclick = () => { if (out?.path) { acts.push(...out.path); render(); } };
$("moves").onclick = (e) => { const b = e.target.closest("button"); if (b) act(shown[+b.dataset.i]); };
$("cfg").onchange = () => { name = $("cfg").value; acts = []; render(); };
$("fix").onchange = render;
$("random").onclick = () => {
  acts = []; cfg = makeCfg(); let x = M.initial(cfg);
  for (let i = 0; i < 60 && x.run === "open"; i++) {
    const h = M.hints(x, cfg).find((y) => y.do && M.step(x, y, cfg).ok), work = M.enabled(x, cfg).filter((a) => a.who === "work" || (a.who === "env" && Math.random() < 0.15));
    let a = h && Math.random() < 0.93 ? h : null;
    if (!a && work.length) { const good = work.filter(GOOD); a = good.length && Math.random() < 0.72 ? good[0] : work[Math.floor(Math.random() * work.length)]; }
    a ??= h; if (!a) break;
    acts.push(a); x = M.step(x, a, cfg).state;
  }
  render();
};

// ---------- example builds: a script of choices; the tracker's advice fills the rest
const pick = (f) => (en) => en.find(f);
const PRESETS = [
  ["Clean build", "tiny", false, []],
  ["Stuck after merge, before the fix", "tiny", true, [pick((a) => a.do === "merge_finishes" && a.bad === 2 && a.checks === "ok" && !a.confs.length && !a.errs.length)], (a) => a.do === "record_wave_merge"],
  ["The same build now", "tiny", false, [pick((a) => a.do === "merge_finishes" && a.bad === 2 && a.checks === "ok" && !a.confs.length && !a.errs.length)], (a) => a.do === "record_wave_merge"],
  ["Failed check, repaired", "tiny", false, [pick((a) => a.do === "lane_finishes" && a.out === "fail"), pick((a) => a.do === "attester_answers" && a.out === "partial")]],
  ["Merge conflict", "medium", false, [pick((a) => a.do === "merge_finishes" && a.confs.length === 1 && a.checks === "ok" && !a.bad && !a.errs.length)]],
  ["Reviewer finds a must-fix", "tiny", false, [pick((a) => a.do === "gate_reviewed" && a.out === "finding")]],
];
function play([, conf, fix, script, stop]) {
  name = conf; $("cfg").value = conf; $("fix").checked = fix; cfg = makeCfg();
  let x = M.initial(cfg), k = 0; acts = [];
  for (let i = 0; i < 70 && x.run === "open"; i++) {
    const h = M.hints(x, cfg).find((y) => y.do), en = M.enabled(x, cfg).filter((a) => a.who === "work");
    const special = script[k]?.(en); let a = special ?? h ?? nextByHint(x);
    if (!a) break; if (special) k++;
    acts.push(a); const r = M.step(x, a, cfg); x = r.state;
    if (!r.ok || (script.length && k === script.length && !stop && special)) break;
  }
  render();
}
$("presets").innerHTML = PRESETS.map((p, i) => `<button data-p="${i}">${esc(p[0])}</button>`).join("");
$("presets").onclick = (e) => { const b = e.target.closest("button"); if (b) play(PRESETS[+b.dataset.p]); };

document.querySelector("#prog tbody").innerHTML = PROGRESS.map(([a, b, c]) => `<tr><td><b>${esc(a)}</b></td><td class="tag">${esc(b)}</td><td>${esc(c)}</td></tr>`).join("");

document.querySelectorAll(".copy").forEach((b) => { b.onclick = async () => { try { await navigator.clipboard.writeText($(b.dataset.c).textContent); b.textContent = "Copied"; } catch { b.textContent = "Select the text and copy it"; } }; });

const start = (d) => {
  if (d?.name && M.configs[d.name] && Array.isArray(d.acts)) { name = d.name; $("cfg").value = name; $("fix").checked = Boolean(d.fix); acts = d.acts; try { render(); return; } catch { acts = []; } }
  play(PRESETS[1]);
};
const hot = window.claude?.hot;
hot?.snapshot?.(() => ({ name, fix: $("fix").checked, acts }));
hot?.ready ? hot.ready(start) : start(hot?.data ?? {});
