// Trial 2 for the pdd-mutation plan, not production code. For every change of a guard's model and rules:
// 1. the logs of the real code (bounded: a model that would run forever is still judged), 2. the guard's own check,
// 3. the exact comparison: labelled Next, TLC state graph per configuration, then the sets of states that the same
//    visible run can end in are compared step by step (subset construction).
// IDEAL=<max runs> writes the logs itself from the original model: every step, and every refusal in every state.
// Usage: G=<guard dir> [LOGS=a.jsonl,b.jsonl | IDEAL=700] VIEW=iter,... W=<scratch> [ALWAYS=1 for KI-20] node compare-trial.mjs
import fs from "node:fs"; import path from "node:path"; import { spawn } from "node:child_process";
import { readModel, shape, blank, traceModule } from "../pdd-trace-replay.evidence/trace.mjs";
const G = process.env.G, W = process.env.W, VIEW = process.env.VIEW.split(","), J = process.env.HOME + "/.cache/tlc/tla2tools-1.7.4.jar";
const files = fs.readdirSync(G).filter((f) => f.endsWith(".tla"));
const cfgs = Object.fromEntries(fs.readdirSync(G).filter((f) => /^(Normal|Broken(\..+)?)\.cfg$/.test(f)).map((f) => [f, fs.readFileSync(path.join(G, f), "utf8")]));
if (process.env.ALWAYS) cfgs["Normal.cfg"] = cfgs["Normal.cfg"].replace('"review_rule"', '"always"');
const src = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(G, f), "utf8")]));
const runs = []; let cur = null;
for (const f of (process.env.LOGS ?? "").split(",").filter(Boolean)) for (const l of fs.readFileSync(f, "utf8").split("\n").filter(Boolean)) { const o = JSON.parse(l); if (o.action === "Init") { cur = []; runs.push(cur); } if (o.action) cur.push(o); }
const ops = [["rel", /(=<|<=(?!>)|>=|(?<![=<>\\#/~[:])=(?![=<>])|#|(?<![=<\\-])<(?![=<>-])|(?<![=<>~|-])>(?![=>]))/g, { "=<": ["<"], "<=": ["<"], ">=": [">"], "=": ["#"], "#": ["="], "<": ["<="], ">": [">="] }],
  ["arith", /(?<![+\-*\\/%=<>!&|^:])([+*%]|-(?![->-]))(?![+\-*/%=>&|\\])/g, { "+": ["-"], "-": ["+"], "*": ["+"] }], ["logic", /(\/\\|\\\/)/g, { "/\\": ["\\/"], "\\/": ["/\\"] }], ["bool", /\b(TRUE|FALSE)\b/g, { TRUE: ["FALSE"], FALSE: ["TRUE"] }], ["neg", /(~)(?=[\s(A-Za-z])/g, { "~": [""] }]];
const muts = [];
for (const f of files) {
  const s = src[f], code = blank(s), L = s.split("\n");
  const at = (i) => s.slice(0, i).split("\n").length;
  // first bullets: a /\ or \/ that nothing precedes in its list
  const firstBullet = (i) => { const ls = s.lastIndexOf("\n", i - 1) + 1, col = i - ls, before = code.slice(ls, i); if (/(==|\bIN|\bTHEN|\bELSE|=>|:|\()\s*$/.test(before)) return true; if (before.trim()) return false; for (let k = at(i) - 2; k >= 0; k--) { const c = code.split("\n")[k]; if (!c.trim()) continue; const op = s.slice(i, i + 2); if (c.slice(col, col + 2) === op) return false; if (/^\s*/.exec(c)[0].length < col || /==/.test(c)) return true; } return true; };
  let done = [0, 0]; const m0 = /^Done\s*==.*$/m.exec(code); if (m0) done = [m0.index, m0.index + m0[0].length];
  const skip = (i) => i >= done[0] && i < done[1];
  const add = (op, i, o, r, text = null) => { if (!text && code.slice(i, i + o.length) !== o) return; if (skip(i)) return; if (op === "logic" && firstBullet(i)) return; const ls = s.lastIndexOf("\n", i - 1) + 1; muts.push({ f, id: `${f}:${op}@${at(i)}:${i - ls}${op === "const" ? "=" + r : ""}`, t: text ?? s.slice(0, i) + r + s.slice(i + o.length), txt: L[at(i) - 1].trim().slice(0, 80) }); };
  for (const [n, re, t] of ops) for (const m of code.matchAll(re)) for (const r of t[m[1]] ?? []) add(n, m.index, m[1], r);
  for (const m of code.matchAll(/(?<![\w$'])(\d+)(?!\w)/g)) { const v = +m[1]; for (const r of v ? [v + 1, v - 1] : [1]) add("const", m.index, m[1], String(r)); }
  let off = 0; const C = code.split("\n"); L.forEach((l, k) => { const m = /^(\s*)\/\\/.exec(C[k]); if (m && k && !firstBullet(off + m[1].length)) add("drop", off + m[1].length, l, "", s.slice(0, off) + s.slice(off + l.length + 1)); off += l.length + 1; });
}
let tlcRuns = 0;
const tlc = (dir, root, cfg, { extra = [], ms = 30000 } = {}) => new Promise((res) => { tlcRuns++; const tag = root + "_" + cfg.replace(/\W/g, "_"); fs.mkdirSync(`${dir}/tmp_${tag}`, { recursive: true }); const p = spawn("java", ["-Djava.io.tmpdir=" + `${dir}/tmp_${tag}`, "-XX:+UseSerialGC", "-XX:TieredStopAtLevel=1", "-cp", J, "tlc2.TLC", "-workers", "1", "-metadir", "st_" + tag, ...extra, "-config", cfg, root], { cwd: dir }); let o = "", to = false; const k = setTimeout(() => { to = true; p.kill("SIGKILL"); }, ms); p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (o += d)); p.on("close", (rc) => { clearTimeout(k); res({ rc, o, to }); }); });
const kind = (x) => x.to ? "timeout" : x.rc === 0 ? "holds" : x.rc === 12 ? "violated" : x.rc === 11 ? "deadlock" : x.rc === 75 ? "eval error" : "unreadable";
const words = (t) => t.match(/[A-Za-z_]\w*/g) ?? [];
function readers(model, names) { const seen = new Set(), todo = [...names]; while (todo.length) { const n = todo.pop(); if (seen.has(n)) continue; seen.add(n); const d = model.defs.get(n); if (d) todo.push(...words(d.code.join("\n"))); } return seen; }
function labelled(model, sh) {
  // the same renaming trick as the trace checker, without a log: every step's action and inputs go to GL_last
  const text = traceModule(model, sh, VIEW, [[{ action: "Init", inputs: {}, state: Object.fromEntries(VIEW.map((v) => [v, 0])) }]]);
  const L = text.split("\n"); const a = L.findIndex((l) => /^Z\w* ?.*== GR_e\.a = /.test(l) || /== GR_e\.a = /.test(l)), z = L.findIndex((l) => l.startsWith("GR_Init =="));
  const body = L.slice(a, z).join("\n").replace(/GR_e\.a = "(\w+)" \/\\ GR_e\.in = (<<.*?>>) \/\\/g, "GL_last' = <<\"$1\", $2>> /\\");
  const nx = /^(Z\w*)\s*==/m.exec(L.slice(a, z).filter((l) => !/GR_e\.a/.test(l)).join("\n").trim())[1];
  return `---- MODULE GL ----\nEXTENDS Rules, Integers, Sequences, TLC\nVARIABLE GL_last\n${body}\nGL_Init == ${sh.init} /\\ GL_last = <<"Init", <<>>>>\nGL_Spec == GL_Init /\\ [][${nx}]_<<GL_last, ${model.variables.join(", ")}>>\n====\n`;
}
function graph(file, visible) {
  const st = new Map(), init = [], out = new Map();
  for (const l of fs.readFileSync(file, "utf8").split("\n")) { let m;
    if ((m = /^(-?\d+) -> (-?\d+)/.exec(l))) { (out.get(m[1]) ?? out.set(m[1], new Set()).get(m[1])).add(m[2]); continue; }
    if ((m = /^(-?\d+) \[label="(.*)"(,style = filled)?\];?\s*$/.exec(l))) { const o = {}; for (const p of m[2].replace(/\\\\/g, "\\").split("\\n")) { const q = /^\/\\ (\w+) = (.*)$/.exec(p) ?? /^(\w+) = (.*)$/.exec(p); if (q) o[q[1]] = q[2]; else throw new Error("label " + l); } st.set(m[1], { last: o.GL_last, all: Object.entries(o).filter(([k]) => k !== "GL_last").map(([k, v]) => k + v).join("|"), obs: visible.map((v) => { if (!(v in o)) throw new Error("no " + v); return o[v]; }).join("|") }); if (m[3]) init.push(m[1]); } }
  return { st, init, out, edges: [...out.values()].reduce((a, b) => a + b.size, 0) };
}
function same(a, b) {
  const group = (g, ids) => { const r = new Map(); for (const i of ids) { const s = g.st.get(i), k = s.last + " ~ " + s.obs; (r.get(k) ?? r.set(k, new Set()).get(k)).add(i); } return r; };
  const seen = new Set(), todo = [[group(a, a.init), group(b, b.init), []]]; let n = 0;
  while (todo.length) { const [x, y, tr] = todo.pop();
    for (const k of new Set([...x.keys(), ...y.keys()])) { if (!x.has(k) || !y.has(k)) return { same: false, more: !x.has(k), trace: [...tr, k], pairs: n };
      const A = [...x.get(k)].sort(), B = [...y.get(k)].sort(), id = A.join() + "/" + B.join(); if (seen.has(id)) continue; seen.add(id); n++;
      const nx = (g, S) => group(g, S.flatMap((i) => [...(g.out.get(i) ?? [])])); todo.push([nx(a, A), nx(b, B), [...tr, k]]); } }
  return { same: true, pairs: n };
}
const val = (t) => { t = t.replace(/\\"/g, '"'); return t === "TRUE" ? true : t === "FALSE" ? false : /^-?\d+$/.test(t) ? +t : /^"(.*)"$/.exec(t) ? /^"(.*)"$/.exec(t)[1] : (() => { throw new Error("value " + t); })(); };
function ideal(g, model, cap) { // the logs a driver would write that reaches every step of the model and logs every refusal
  const cat = new Set([...g.st.values()].map((s) => s.last).filter((l) => !/Init|Done/.test(l))), obsOf = (o) => Object.fromEntries(o.split("|").map((v, i) => [visible[i], val(v)]).filter(([k]) => VIEW.includes(k)));
  const step = (k) => { const m = /^<<\\?"(\w+)\\?", <<(.*?)>>>>$/.exec(k); const ps = m[1] === "Init" ? [] : model.defs.get(m[1]).params; const vs = m[2] ? m[2].split(", ") : []; return { action: m[1], inputs: Object.fromEntries(ps.map((p, i) => [p, val(vs[i])])) }; };
  const grp = (ids) => { const r = new Map(); for (const i of ids) { const s = g.st.get(i); if (/Done/.test(s.last)) continue; const k = s.last + " ~ " + s.obs; (r.get(k) ?? r.set(k, new Set()).get(k)).add(i); } return r; };
  const line = (k) => { const [l, o] = k.split(" ~ "); return { ...step(l), state: obsOf(o) }; };
  const out = [], seen = new Set(), todo = []; for (const [k, S] of grp(g.init)) todo.push([S, [line(k)]]);
  while (todo.length && out.length < cap) { const [S, path] = todo.shift(); const id = [...new Set([...S].map((i) => g.st.get(i).all))].sort().join(); const first = !seen.has(id); seen.add(id); if (!first) { out.push(path); continue; }
    const nx = grp([...S].flatMap((i) => [...(g.out.get(i) ?? [])])); const can = new Set([...nx.keys()].map((k) => k.split(" ~ ")[0]));
    const no = [...cat].filter((c) => !can.has(c)).map((c) => ({ ...step(c), refused: true, state: path.at(-1).state })); out.push([...path, ...no]);
    for (const [k, T] of nx) todo.push([T, [...path, line(k)]]); }
  return out; }
const base = readModel(G); const visible = [...readers(base, words(Object.values(cfgs).join("\n").replace(/SPECIFICATION\s+\w+/g, "")).concat("Witness"))].filter((v) => base.variables.includes(v)); for (const v of VIEW) if (!visible.includes(v)) visible.push(v);
const known = new Set(readers(base, words(Object.values(cfgs).join("\n").replace(/SPECIFICATION\s+\w+/g, "")).concat("Witness")));
const ruleLines = new Set(); // lines of definitions a rule or the witness reads
for (const f of files) { let c = null; blank(src[f]).split("\n").forEach((l, i) => { const m = /^([A-Za-z_]\w*).*==/.exec(l); if (m) c = m[1]; if (c && known.has(c)) ruleLines.add(f + ":" + (i + 1)); }); }
async function prepare(m, n) { const d = path.join(W, "m" + n); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); for (const f of files) fs.writeFileSync(path.join(d, f), m && m.f === f ? m.t : src[f]); for (const [c, t] of Object.entries(cfgs)) fs.writeFileSync(path.join(d, c), t); return d; }
async function graphs(d) { const out = {}; for (const x of ["GR_Trace.tla", "GW.tla"]) fs.rmSync(path.join(d, x), { force: true }); const model = readModel(d), sh = shape(model, cfgs["Normal.cfg"]); fs.writeFileSync(`${d}/GL.tla`, labelled(model, sh));
  for (const [c, t] of Object.entries(cfgs)) { const root = "GL", cf = "GL_" + c; fs.writeFileSync(`${d}/${cf}`, t.replace(/SPECIFICATION \w+/, "SPECIFICATION GL_Spec").split("\n").filter((l) => !/^\s*INVARIANTS?\b/.test(l)).join("\n")); const r = await tlc(d, root, cf, { extra: ["-deadlock", "-dump", "dot", "g_" + c + ".dot"] }); if (r.rc !== 0 || r.to) return { why: `${c}: ${kind(r)}`, o: r.o.slice(-900) }; const g = graph(`${d}/g_${c}.dot`, visible); if (!g.edges || !g.init.length) return { why: c + ": no step" }; out[c] = g; }
  return { g: out }; }
async function judge(m, n, B) {
  const d = await prepare(m, n), r = { by: {} };
  try {
    if (runs.length) { let model, sh; try { model = readModel(d); sh = shape(model, cfgs["Normal.cfg"]); if (model.problems.length) throw new Error(model.problems.join()); } catch (e) { model = null; r.logErr = e.message; }
      if (model) { fs.writeFileSync(`${d}/GR_Trace.tla`, traceModule(model, sh, VIEW, runs)); fs.writeFileSync(`${d}/GR_Trace.cfg`, `SPECIFICATION GR_Spec\n${cfgs["Normal.cfg"].split("\n").filter((l) => !/^\s*(SPECIFICATION|INVARIANTS?|INIT|NEXT)\b/.test(l)).join("\n")}\n`);
        const x = await tlc(d, "GR_Trace", "GR_Trace.cfg", { extra: ["-deadlock"] }); const ok = x.rc === 0 && !x.to && /, 0 states left on queue\./.test(x.o);
        if (!ok) { r.logs = kind(x) === "holds" ? "unfinished" : kind(x); r.logOut = x.o.split("\n").filter((l) => /rror|line \d+/.test(l)).slice(0, 2).join(" | ").slice(0, 200); }
        else { const at = new Array(runs.length).fill(-1); for (const q of x.o.matchAll(/^<<"GR", (\d+), (\d+)>>$/gm)) at[q[1] - 1] = Math.max(at[q[1] - 1], +q[2]); r.logs = at.every((v, i) => v === runs[i].length) ? "accepted" : "rejected"; } } }
    const N = kind(await tlc(d, "Rules", "Normal.cfg")); r.N = N;
    if (N === "unreadable" || N === "eval error") return { ...r, out: r.logs === "rejected" ? "caught: logs (Normal " + N + ")" : "not judged: " + N };
    if (r.logs === "rejected") return { ...r, out: "caught: logs" };
    if (N === "violated" || N === "deadlock") return { ...r, out: "caught: own check, " + N };
    if (N === "timeout") return { ...r, out: "open: timeout, logs " + r.logs };
    fs.writeFileSync(`${d}/GW.tla`, "---- MODULE GW ----\nEXTENDS Rules\nGW_No == ~Witness\n====\n"); fs.writeFileSync(`${d}/GW.cfg`, cfgs["Normal.cfg"].split("\n").filter((l) => !/^\s*INVARIANTS?\b/.test(l)).join("\n") + "\nINVARIANT GW_No\n");
    const w = kind(await tlc(d, "GW", "GW.cfg")); if (w === "holds") return { ...r, out: "caught: witness" }; if (w !== "violated") return { ...r, out: "open: witness " + w };
    for (const c of Object.keys(cfgs)) if (c !== "Normal.cfg") { const b = kind(await tlc(d, "Rules", c)); if (b === "holds") return { ...r, out: "caught: " + c }; if (b !== "violated") return { ...r, out: `open: ${c} ${b}` }; }
    if (!B) { const g = await graphs(d); return { ...r, out: "base", g }; }
    if (ruleLines.has(m.f + ":" + /@(\d+)/.exec(m.id)[1])) return { ...r, out: "open: a rule or the witness changed" };
    const g = await graphs(d); if (!g.g) return { ...r, out: "open: comparison " + g.why };
    for (const c of Object.keys(cfgs)) { const s = same(B[c], g.g[c]); if (!s.same) return { ...r, out: "open: differs, " + (s.more ? "allows more" : "hides"), where: c + " " + s.trace.slice(-2).join("  ->  ") }; }
    return { ...r, out: "equivalent" };
  } finally { if (!process.env.KEEP) fs.rmSync(d, { recursive: true, force: true }); }
}
const t0 = Date.now(); const b = await judge(null, "base", null); console.log("visible", visible.join(" "));
if (b.out !== "base" || !b.g.g) { console.log("BASE", JSON.stringify({ ...b, g: b.g && { ...b.g, g: null } })); process.exit(1); }
console.log("base", JSON.stringify({ N: b.N, logs: b.logs, logErr: b.logErr }), Object.entries(b.g.g).map(([c, g]) => `${c}: ${g.st.size} states ${g.edges} edges, self ${same(g, g).same}`).join("; "));
{ const g = b.g.g["Normal.cfg"]; let cut = 0, diff = 0; for (const a of new Set([...g.st.values()].map((s) => /"(\w+)"/.exec(s.last.replace(/\\/g, ""))?.[1]))) { if (a === "Init") continue; const h = { ...g, out: new Map([...g.out].map(([k, v]) => [k, new Set([...v].filter((i) => !g.st.get(i).last.replace(/\\/g, "").includes(`"${a}"`)))])) }; cut++; if (!same(g, h).same) diff++; } console.log(`one action removed: ${diff} of ${cut} are different`);
  if (process.env.IDEAL) { runs.push(...ideal(g, base, +process.env.IDEAL)); const c = await judge(null, "ideal", null); console.log("ideal logs", runs.length, "lines", runs.reduce((a, r) => a + r.length, 0), "the original", c.logs); if (c.logs !== "accepted") { console.log(c.logOut); process.exit(1); } } }
const list = process.env.ONLY ? muts.filter((m) => m.id.includes(process.env.ONLY)) : muts; const out = []; let k = 0;
await Promise.all(Array.from({ length: 6 }, async () => { while (k < list.length) { const i = k++; const m = list[i]; try { out.push({ ...m, t: undefined, ...(await judge(m, i, b.g.g)) }); } catch (e) { out.push({ ...m, t: undefined, out: "TOOL " + e.message.slice(0, 120) }); } } }));
const T = {}; for (const m of out) (T[m.out] ??= []).push(m); console.log("changes", list.length, "tlc runs", tlcRuns, "seconds", Math.round((Date.now() - t0) / 1000));
for (const [n, v] of Object.entries(T).sort()) console.log(String(v.length).padStart(4), n);
for (const [n, v] of Object.entries(T).sort()) if (!/^caught: (logs$|own)|^not judged/.test(n)) for (const m of v) console.log(`  ${n} | logs ${m.logs ?? m.logErr} | ${m.id} | ${m.txt}${m.where ? "\n      " + m.where.slice(0, 330) : ""}`);
if (process.env.JSON_OUT) fs.writeFileSync(process.env.JSON_OUT, JSON.stringify(out, null, 1));
