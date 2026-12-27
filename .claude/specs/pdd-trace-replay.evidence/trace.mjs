// Prototype: judge logged runs against a guard model. judge(modelDir, runs) -> per run {accepted, line}
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawnSync } from "node:child_process";
// text with comments and strings blanked by spaces (same columns)
export function blank(text) {
  let out = "", d = 0, i = 0;
  while (i < text.length) {
    const two = text.slice(i, i + 2), c = text[i];
    if (c === "\n") { out += c; i++; continue; }
    if (d > 0) { if (two === "(*") { d++; out += "  "; i += 2; } else if (two === "*)") { d--; out += "  "; i += 2; } else { out += " "; i++; } continue; }
    if (two === "(*") { d = 1; out += "  "; i += 2; continue; }
    if (two === "\\*") { while (i < text.length && text[i] !== "\n") { out += " "; i++; } continue; }
    if (c === '"') { out += '"'; i++; while (i < text.length && text[i] !== '"') { const n = text[i] === "\\" ? 2 : 1; out += " ".repeat(n); i += n; } out += '"'; i++; continue; }
    out += c; i++;
  }
  return out;
}
const UNIT = /^(?:LOCAL\s+)?([A-Za-z_]\w*)\s*(?:\(([^)]*(?:\([^)]*\)[^)]*)*)\)|\[[^\]]*\])?\s*==/;
const OTHER = /^(-{4,}|={4,}|EXTENDS\b|CONSTANTS?\b|VARIABLES?\b|ASSUME\b|THEOREM\b|INSTANCE\b|RECURSIVE\b)/;
export function readModel(dir) {
  const defs = new Map(), vars = [], problems = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".tla")).sort()) {
    const raw = fs.readFileSync(path.join(dir, f), "utf8").split("\n"), code = blank(raw.join("\n")).split("\n");
    if (code.some((l) => /\bINSTANCE\b/.test(l))) problems.push(`${f} uses INSTANCE`);
    let cur = null;
    code.forEach((l, n) => {
      const m = UNIT.exec(l), o = OTHER.exec(l);
      if (m) { cur = { name: m[1], params: (m[2] ?? "").split(",").map((s) => s.trim().replace(/\(.*$/, "")).filter(Boolean), code: [], raw: [], head: m[0] }; if (defs.has(m[1])) problems.push(`${m[1]} is defined twice`); defs.set(m[1], cur); }
      else if (o) { cur = /^VARIABLE/.test(l) ? { vars: true, code: [] } : null; if (cur) vars.push(cur); }
      else if (/^\S.*==/.test(l)) problems.push(`${f}:${n + 1}: a definition this reader does not know`);
      if (cur) { cur.code.push(l); cur.raw?.push(raw[n]); }
    });
  }
  const variables = vars.flatMap((v) => v.code.join(" ").replace(/^VARIABLES?/, "").split(",").map((s) => s.trim()).filter(Boolean));
  return { defs, variables, problems };
}
const words = (t) => new Set(t.match(/[A-Za-z_]\w*/g) ?? []);
export function closure(model, name) {
  const seen = new Set(), todo = [name];
  while (todo.length) { const n = todo.pop(); if (seen.has(n)) continue; seen.add(n); const d = model.defs.get(n); if (d) todo.push(...words(d.code.join("\n"))); }
  return seen;
}
export function shape(model, cfg) {
  const spec = /^\s*SPECIFICATION\s+(\w+)/m.exec(cfg)?.[1];
  const m = /==\s*(\w+)\s*\/\\\s*\[\]\[\s*(\w+)\s*\]_(\w+|<<[^>]*>>)\s*$/.exec(model.defs.get(spec)?.code.join(" ").trim() ?? "");
  if (!m) throw new Error("the specification is not Init /\\ [][Next]_vars");
  const next = model.defs.get(m[2]); const body = next.code.join("\n");
  const primed = (n) => /'/.test(model.defs.get(n).code.join("\n"));
  const actions = [], idle = [], via = [];
  if (/'/.test(body)) throw new Error("Next has a step with no name");
  for (const w of words(body.slice(body.indexOf("==") + 2))) {
    if (!model.defs.has(w)) continue;
    if (primed(w)) actions.push(w);
    else if ([...closure(model, w)].some((x) => model.defs.has(x) && primed(x))) via.push(w);
    else if (/\bUNCHANGED\b/.test(model.defs.get(w).code.join(" "))) idle.push(w);
  }
  if (via.length) throw new Error(`Next reaches steps through ${via.join(", ")}`);
  return { init: m[1], next: m[2], actions, idle };
}
const tla = (v) => {
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (Number.isSafeInteger(v)) return v < 0 ? `(${v})` : String(v);
  if (typeof v === "string") { if (!/^[ !#-\[\]-~]*$/.test(v)) throw new Error("string"); return `"${v}"`; }
  if (Array.isArray(v)) return `<<${v.map(tla).join(", ")}>>`;
  if (v && typeof v === "object") { const k = Object.keys(v); if (k.length === 1 && k[0] === "$set") return `{${v.$set.map(tla).join(", ")}}`; if (!k.length) throw new Error("empty object"); return `[${k.map((x) => { if (!/^[A-Za-z]\w*$/.test(x)) throw new Error("field"); return `${x} |-> ${tla(v[x])}`; }).join(", ")}]`; }
  throw new Error("value");
};
export function traceModule(model, sh, view, runs) {
  const all = new Set(); for (const d of model.defs.values()) for (const w of words(d.code.join("\n"))) all.add(w); for (const v of model.variables) all.add(v);
  const twin = new Map(); let k = 0;
  for (const n of [sh.next, ...sh.actions, ...sh.idle]) {
    let id; do { id = "Z" + (k++).toString(36).padStart(n.length - 1, "0"); if (id.length > n.length) throw new Error(`no free name of the length of ${n}`); } while (all.has(id)); all.add(id); twin.set(n, id);
  }
  const d = model.defs.get(sh.next), code = d.code.join("\n");
  const body = d.raw.join("\n").split("").map((c, i) => (code[i] === " " && !/\s/.test(c) && !/"/.test(d.raw[0]) ? " " : c)).join("").replace(/[A-Za-z_]\w*/g, (w) => twin.get(w) ?? w);
  const tag = (n) => { const p = model.defs.get(n).params; return `${twin.get(n)}${p.length ? `(${p.map((x) => "GR_" + x).join(", ")})` : ""} == GR_e.a = "${n}" /\\ GR_e.in = <<${p.map((x) => "GR_" + x).join(", ")}>> /\\ ${n}${p.length ? `(${p.map((x) => "GR_" + x).join(", ")})` : ""}`; };
  const line = (l) => `[a |-> "${l.action}", in |-> ${l.action === "Init" ? "<<>>" : `<<${model.defs.get(l.action).params.map((p) => tla(l.inputs[p])).join(", ")}>>`}, no |-> ${l.refused ? "TRUE" : "FALSE"}, s |-> [${view.map((v) => `${v} |-> ${tla(l.state[v])}`).join(", ")}]]`;
  const vs = `<<${model.variables.join(", ")}>>`;
  return `---- MODULE GR_Trace ----
EXTENDS Rules, Integers, Sequences, TLC
VARIABLES GR_tr, GR_i
${runs.map((r, n) => `GR_L${n + 1} == <<${r.map(line).join(",\n  ")}>>`).join("\n")}
GR_Logs == <<${runs.map((_, n) => `GR_L${n + 1}`).join(", ")}>>
GR_Log == GR_Logs[GR_tr]
GR_e == GR_Log[GR_i + 1]
GR_View == [${view.map((v) => `${v} |-> ${v}`).join(", ")}]
${[...sh.actions, ...sh.idle].map(tag).join("\n")}
${body}

GR_Init == /\\ GR_tr \\in 1..${runs.length} /\\ GR_i = 0 /\\ ${sh.init} /\\ PrintT(<<"GR", GR_tr, 0>>)
GR_Next == /\\ GR_i < Len(GR_Log)
           /\\ IF GR_i = 0 THEN UNCHANGED ${vs} /\\ GR_View = GR_e.s
              ELSE IF GR_e.no THEN ~ENABLED ${twin.get(sh.next)} /\\ UNCHANGED ${vs} /\\ GR_View = GR_e.s
              ELSE ${twin.get(sh.next)} /\\ GR_View' = GR_e.s
           /\\ GR_i' = GR_i + 1 /\\ GR_tr' = GR_tr
           /\\ PrintT(<<"GR", GR_tr, GR_i + 1>>)
GR_Spec == GR_Init /\\ [][GR_Next]_<<GR_tr, GR_i, ${model.variables.join(", ")}>>
====
`;
}
export function judge(dir, runs, view, { keep } = {}) {
  const cfg = fs.readFileSync(path.join(dir, "Normal.cfg"), "utf8"), model = readModel(dir), sh = shape(model, cfg);
  if (model.problems.length) throw new Error(model.problems.join("; "));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gt-")); for (const f of fs.readdirSync(dir)) fs.copyFileSync(path.join(dir, f), path.join(tmp, f));
  fs.writeFileSync(path.join(tmp, "GR_Trace.tla"), traceModule(model, sh, view, runs));
  fs.writeFileSync(path.join(tmp, "GR_Trace.cfg"), `SPECIFICATION GR_Spec\n${cfg.split("\n").filter((l) => !/^\s*(SPECIFICATION|INVARIANTS?|INIT|NEXT)\b/.test(l)).join("\n")}\n`);
  const jar = path.join(os.homedir(), ".cache/tlc/tla2tools-1.7.4.jar"); const t = performance.now();
  const r = spawnSync("java", [`-Djava.io.tmpdir=${tmp}`, "-cp", jar, "tlc2.TLC", "-metadir", path.join(tmp, "states"), "-workers", "1", "-deadlock", "-config", "GR_Trace.cfg", "GR_Trace"], { cwd: tmp, encoding: "utf8", maxBuffer: 1 << 28 });
  const ms = Math.round(performance.now() - t); const log = r.stdout + r.stderr;
  if (keep) console.log(tmp); else fs.rmSync(tmp, { recursive: true, force: true });
  const ok = r.status === 0 && /No error has been found/.test(log) && /, 0 states left on queue\./.test(log);
  if (!ok) return { error: log.slice(0, 3000), ms };
  const at = new Array(runs.length).fill(-1); for (const m of log.matchAll(/^<<"GR", (\d+), (\d+)>>$/gm)) at[m[1] - 1] = Math.max(at[m[1] - 1], +m[2]);
  return { ms, actions: sh.actions, idle: sh.idle, runs: runs.map((x, n) => (at[n] < 0 ? { none: true } : at[n] === x.length ? { ok: true } : { ok: false, line: at[n] + 1 })) };
}
