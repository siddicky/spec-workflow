import fs from "node:fs"; import path from "node:path"; import os from "node:os";
import { judge, readModel, shape, closure } from "./trace.mjs";
const G = "../monotonic-gate-convergence.guards/";
const L = (a, inputs, state, refused) => ({ action: a, inputs, state, refused });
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
// the view also names the definition Gate; its value after each step, first as the real code gives it, then as the code without the guard gives it
const v2 = ["findings", "reports", "seq", "cycle", "gated", "Gate"];
const withGate = (from, held) => from.map((l, i) => ({ ...l, state: { ...l.state, Gate: held(i) ? "HELD" : "OPEN" } }));
const good = withGate(run, (i) => i >= 6), noGuard = withGate(run, (i) => i === 6);
console.log("lines", run.map((l, i) => `${i + 1} ${l.action}${l.refused ? " refused" : ""}`).join(", "));
console.log("KI-2 with Gate: real code, code without the guard", JSON.stringify(judge(G + "KI-2", [good, noGuard], v2)));
console.log("the same two logs without Gate in the view", JSON.stringify(judge(G + "KI-2", [run, structuredClone(run)], v2.slice(0, 5))));
// the other direction: a settled finding linked into a later production finding
const l1 = { ...f1s, into: 2 };
const back = [...run.slice(0, 7), L("Link", { f: 1, g: 2 }, st([l1, f2], [r1, r2], 2, 2, false)), L("WaveGate", {}, st([l1, f2], [r1, r2], 2, 2, true))];
console.log("other direction: real, without the guard", JSON.stringify(judge(G + "KI-2", [withGate(back, (i) => i >= 6), withGate(back, (i) => i === 6)], v2)));
