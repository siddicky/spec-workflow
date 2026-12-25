import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { judge, readModel, shape, closure } from "./trace.mjs";
const G = "../monotonic-gate-convergence.guards/";
for (const [k, rule] of [["KI-2", "NoSilencedBlocker"], ["KI-14", "NoCloseWithoutCredit"], ["KI-20", "NoCloseOnUnanswered"]]) {
  const m = readModel(G + k), s = shape(m, fs.readFileSync(G + k + "/Normal.cfg", "utf8")); const c = closure(m, rule);
  console.log(k, m.problems, s, "vars", m.variables.join(","), "rule reads", m.variables.filter((v) => c.has(v)).join(","));
}
// KI-20
const V = ["iter", "laneStatus", "taskStatus", "flagged", "misses", "lastUnanswered", "reviewRule"];
const O = (it, ls, ts, fl, mi, lu, rr) => ({ iter: it, laneStatus: ls, taskStatus: ts, flagged: fl, misses: mi, lastUnanswered: lu, reviewRule: rr });
const L = (a, inputs, state, refused) => ({ action: a, inputs, state, refused });
const fixed = [L("Init", {}, O(0, "checking", "open", false, 0, false, false)), L("Iterate", {}, O(1, "attesting", "open", true, 0, false, false)),
  L("Iterate", {}, O(1, "attesting", "open", true, 0, false, false), true),
  L("AssignAttest", {}, O(1, "attesting", "open", true, 0, false, false)), L("FirstMiss", { v: "FIXED" }, O(1, "attesting", "open", true, 1, false, false)),
  L("AssignAttest", {}, O(1, "attesting", "open", true, 1, false, false)), L("Record", { v: "FIXED", a: "NONE", converges: false }, O(1, "checking", "open", true, 1, true, false))];
const wrongRefusal = structuredClone(fixed); wrongRefusal[2] = L("AssignAttest", {}, fixed[2].state, true);
const badInput = structuredClone(fixed); badInput[4].inputs.v = "MAYBE";
const badInput2 = structuredClone(fixed); badInput2[6].inputs.converges = true; // allowed: same result
const missing = structuredClone(fixed); missing.splice(3, 1);
const init = structuredClone(fixed); init[0].state.iter = 1;
const set = [fixed, wrongRefusal, badInput, badInput2, missing, init];
const old = judge(G + "KI-20", set, V); console.log("old model", JSON.stringify(old));
const t = fs.mkdtempSync(path.join(os.tmpdir(), "ki20-")); for (const f of fs.readdirSync(G + "KI-20")) fs.copyFileSync(path.join(G + "KI-20", f), path.join(t, f));
fs.writeFileSync(path.join(t, "Normal.cfg"), fs.readFileSync(path.join(t, "Normal.cfg"), "utf8").replace('"review_rule"', '"always"'));
console.log("new model", JSON.stringify(judge(t, set, V)));
console.log("400 runs", JSON.stringify((({ ms, error }) => ({ ms, error }))(judge(t, Array(400).fill(fixed), V))));
// KI-2
const F0 = { ex: false, cyc: 0, cls: "hardening", into: 0, st: { has: false, c: 0, keys: { $set: [] } } };
const st = (fs_, reps, seq, cycle, gated) => ({ findings: [0, 1, 2, 3].map((i) => fs_[i] ?? F0), reports: { $set: reps }, seq, cycle, gated });
const f1 = { ex: true, cyc: 1, cls: "hardening", into: 0, st: F0.st }, r1 = { seq: 1, on: 1, kind: "original", cyc: 1, cls: "hardening" };
const f1s = { ...f1, st: { has: true, c: 1, keys: { $set: [1] } } };
const f2 = { ex: true, cyc: 2, cls: "production", into: 0, st: F0.st }, r2 = { seq: 2, on: 2, kind: "original", cyc: 2, cls: "production" };
const run = [L("Init", {}, st([], [], 0, 1, false)), L("NewFinding", { f: 1, k: "hardening" }, st([f1], [r1], 1, 1, false)), L("Link", { f: 1, g: 1 }, st([f1], [r1], 1, 1, false), true),
  L("WaveGate", {}, st([f1s], [r1], 1, 1, true)), L("NewFinding", { f: 2, k: "production" }, st([f1s], [r1], 1, 1, true), true), L("NextCycle", {}, st([f1s], [r1], 1, 2, false)), L("NewFinding", { f: 2, k: "production" }, st([f1s, f2], [r1, r2], 2, 2, false)),
  L("Link", { f: 2, g: 1 }, st([f1s, { ...f2, into: 1 }], [r1, r2], 2, 2, false)), L("ReReport", { f: 1, k: "production" }, st([f1s, { ...f2, into: 1 }], [r1, r2, { seq: 3, on: 1, kind: "re-report", cyc: 2, cls: "production" }], 3, 2, false)),
  L("WaveGate", {}, st([f1s, { ...f2, into: 1 }], [r1, r2, { seq: 3, on: 1, kind: "re-report", cyc: 2, cls: "production" }], 3, 2, true))];
const bad2 = structuredClone(run); bad2[7].state.findings[1].into = 0;
const v2 = ["findings", "reports", "seq", "cycle", "gated"];
console.log("KI-2", JSON.stringify(judge(G + "KI-2", [run, bad2], v2)));
console.log("KI-2 x150", JSON.stringify((({ ms, error }) => ({ ms, error }))(judge(G + "KI-2", Array(150).fill(run), v2))));
