// guards.mjs: the guard manifest, the authoritative record of the guard stage (skills/spec-guard).
//
// One file per slug, beside the spec: <specs>/<slug>.guards.json
//   { schema_version: 1, slug, updated_at, guards: [entry, ...] }   one entry per known issue (KI id)
// An entry binds a checker result to what it was checked against: the covered source files (repo alias, path, symbols,
// sha256), each covered repo's HEAD, the model directory's digest and the checker that ran. <slug>.guards.md is rendered
// from the entries; the known-issues Status cell is set from the entry's status.
//
// Writers: skills/spec-guard/scripts/guard-record.mjs (records a result) and guard-maintain.mjs (marks drift stale). The
// tracker server only reads (affectedBy at close_impl_run). Nothing here imports impl.mjs.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { withFileLock } from "./workspace.mjs";

export const SCHEMA_VERSION = 1;
// implementation_verified and empirically_tested are reserved for backends other than TLC; nothing writes them yet
export const STATUSES = ["model_checked", "implementation_verified", "empirically_tested", "violated", "not_checked", "stale"];
// the repo alias of a single-repo build (a workspace build names its repos)
export const SOLO = ".";

export class GuardError extends Error {}

export const manifestPath = (specsDir, slug) => path.join(specsDir, `${slug}.guards.json`);
export const guardsMdPath = (specsDir, slug) => path.join(specsDir, `${slug}.guards.md`);
export const knownIssuesPath = (specsDir, slug) => path.join(specsDir, `${slug}.known-issues.md`);

export const hashText = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
export const hashFile = (file) => hashText(fs.readFileSync(file));

export function writeAtomic(file, text) {
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

const emptyManifest = (slug) => ({ schema_version: SCHEMA_VERSION, slug, guards: [] });

// the manifest of a slug, or an empty one when there is none; a file that is not a manifest is an error
export function readManifest(specsDir, slug) {
  const file = manifestPath(specsDir, slug);
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return emptyManifest(slug);
    throw err;
  }
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw new GuardError(`${file} is not JSON`);
  }
  if (doc?.schema_version !== SCHEMA_VERSION || !Array.isArray(doc.guards)) throw new GuardError(`${file} is not a guard manifest (schema_version ${SCHEMA_VERSION})`);
  return doc;
}

// read, change and write the manifest in one locked step; fn mutates the manifest it is given and may return a value
export function updateManifest(specsDir, slug, fn) {
  const file = manifestPath(specsDir, slug);
  return withFileLock(`${file}.lock`, () => {
    const doc = readManifest(specsDir, slug);
    const out = fn(doc);
    doc.updated_at = new Date().toISOString();
    writeAtomic(file, JSON.stringify(doc, null, 2) + "\n");
    return out;
  }, { busy: () => new GuardError(`${file}.lock is held by another writer; retry`) });
}

export const findGuard = (doc, ki) => doc.guards.find((g) => g.known_issue === ki) ?? null;

export function putGuard(doc, entry) {
  const at = doc.guards.findIndex((g) => g.known_issue === entry.known_issue);
  if (at < 0) doc.guards.push(entry);
  else doc.guards[at] = entry;
  doc.guards.sort((a, b) => kiNumber(a.known_issue) - kiNumber(b.known_issue));
}
const kiNumber = (id) => Number(/^KI-(\d+)$/.exec(id ?? "")?.[1] ?? Infinity);

// every manifest in a directory: [{ slug, file, doc }]; unreadable ones are listed in errors
export function manifestsIn(dir) {
  const out = [];
  const errors = [];
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((f) => f.endsWith(".guards.json")).sort();
  } catch (err) {
    if (err.code !== "ENOENT") errors.push(`${dir}: ${err.message}`);
  }
  for (const f of names) {
    const slug = f.slice(0, -".guards.json".length);
    try {
      out.push({ slug, file: path.join(dir, f), doc: readManifest(dir, slug) });
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { manifests: out, errors };
}

// ---- the model directory ----

// every regular file under dir, relative, sorted (posix separators)
function filesUnder(dir, rel = "") {
  const out = [];
  for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (ent.isDirectory()) out.push(...filesUnder(dir, r));
    else if (ent.isFile()) out.push(r);
    else out.push(`${r} (not a regular file)`);
  }
  return out.sort();
}

// the digest of a model directory: sha256 over "<sha256 of file>  <relative path>" lines, one per file, sorted by path
export function modelDigest(dir) {
  const lines = filesUnder(dir).map((r) => (r.endsWith("(not a regular file)") ? `-  ${r}` : `${hashFile(path.join(dir, r))}  ${r}`));
  return hashText(lines.join("\n") + "\n");
}

// ---- guard.json: what the operator stated about the property ----

export const KINDS = ["safety"];
const isStr = (v) => typeof v === "string" && v.trim() !== "";

// the validated guard.json of a model directory, or a GuardError naming what is wrong
export function readGuardSpec(modelDir) {
  const file = path.join(modelDir, "guard.json");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    throw new GuardError(`no guard.json in the model directory ${modelDir}: write the property, its kind, the code it covers and the negative control there (see property-checks.md)`);
  }
  let g;
  try {
    g = JSON.parse(raw);
  } catch {
    throw new GuardError(`${file} is not JSON`);
  }
  const bad = (msg) => {
    throw new GuardError(`${file}: ${msg}`);
  };
  if (!g || typeof g !== "object" || Array.isArray(g)) bad("not an object");
  if (!isStr(g.property)) bad("property: the rule in product words is required");
  if (!KINDS.includes(g.kind)) bad(`kind must be ${KINDS.join(" or ")} (the TLC runner checks invariants; a safety pass says nothing about progress)`);
  if (!Array.isArray(g.coverage) || !g.coverage.length) bad("coverage: at least one { path, symbols } of the code the model mirrors is required");
  for (const [i, c] of g.coverage.entries()) {
    if (!c || typeof c !== "object") bad(`coverage[${i}] is not an object`);
    if (!isStr(c.path)) bad(`coverage[${i}].path is required`);
    const norm = path.posix.normalize(c.path.replace(/\\/g, "/"));
    if (path.posix.isAbsolute(norm) || norm === ".." || norm.startsWith("../")) bad(`coverage[${i}].path must be relative to its repo: ${c.path}`);
    if (c.repo !== undefined && !isStr(c.repo)) bad(`coverage[${i}].repo must be a repo alias`);
    if (!Array.isArray(c.symbols) || c.symbols.some((s) => !isStr(s))) bad(`coverage[${i}].symbols must be a list of the functions or names the model mirrors`);
  }
  if (g.assumptions !== undefined && (!Array.isArray(g.assumptions) || g.assumptions.some((a) => !isStr(a)))) bad("assumptions must be a list of sentences");
  const nc = g.negative_control;
  if (!nc || typeof nc !== "object") bad('negative_control is required: { "correspondence": "unverified" }, or the reproduction you ran');
  if (nc.correspondence === "reproduced") {
    for (const k of ["command", "mutation", "date"]) if (!isStr(nc[k])) bad(`negative_control.${k} is required for a reproduced correspondence`);
    if (nc.detected !== true) bad("negative_control.detected must be true: a reproduction that did not detect the broken code does not establish correspondence");
  } else if (nc.correspondence !== "unverified") bad('negative_control.correspondence must be "unverified" or "reproduced"');
  return {
    property: g.property.trim(),
    kind: g.kind,
    coverage: g.coverage.map((c) => ({ ...(c.repo ? { repo: c.repo } : {}), path: path.posix.normalize(c.path.replace(/\\/g, "/")), symbols: [...c.symbols] })),
    assumptions: g.assumptions ?? [],
    negative_control: nc,
  };
}

// ---- the covered code ----

const git = (cwd, args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// the last run of a slug in a tracker file (a run object, an array of them, or { runs: [...] }), or a GuardError
export function trackerRun(trackerFile, slug) {
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(trackerFile, "utf8"));
  } catch (err) {
    throw new GuardError(err instanceof SyntaxError ? `the tracker file ${trackerFile} is not JSON` : `cannot read the tracker file ${trackerFile}`);
  }
  const runs = Array.isArray(doc) ? doc : Array.isArray(doc?.runs) ? doc.runs : [doc];
  const mine = runs.filter((r) => r && typeof r === "object" && r.slug === slug);
  if (!mine.length) throw new GuardError(`the tracker file ${trackerFile} has no build of ${slug}`);
  return mine[mine.length - 1];
}

// the repos a build covers: { alias: root }. A workspace run's repos[alias].path, a single-repo run's repo (alias SOLO),
// else the git repo the specs directory is in.
export function repoRoots(run, trackerFile, specsDir) {
  const base = run.workspace ?? path.dirname(path.resolve(trackerFile));
  if (run.repos && typeof run.repos === "object") {
    return Object.fromEntries(Object.entries(run.repos).filter(([, r]) => r?.path).map(([a, r]) => [a, path.resolve(base, r.path)]));
  }
  if (typeof run.repo === "string" && run.repo) return { [SOLO]: path.resolve(base, run.repo) };
  const top = git(specsDir, ["rev-parse", "--show-toplevel"]);
  return top.status === 0 ? { [SOLO]: top.stdout.trim() } : {};
}

// the files that name a symbol as a whole word in a repo's tracked files (git grep), relative paths
export function filesNaming(root, sym) {
  const r = git(root, ["grep", "-l", "-w", "-F", "-e", sym]);
  return r.status === 0 ? r.stdout.split("\n").filter(Boolean) : [];
}

// the files changed between two commits of a repo, or null when git cannot say
export function changedFiles(root, from, to = "HEAD") {
  // --no-renames: a rename lists its old path too (a covered file moved away is a change to it); quotepath off: a
  // non-ASCII path is printed as it is, not quoted and escaped
  const r = git(root, ["-c", "core.quotepath=false", "diff", "--name-only", "--no-renames", `${from}..${to}`]);
  return r.status === 0 ? r.stdout.split("\n").filter(Boolean) : null;
}

export function gitHead(root) {
  const r = git(root, ["rev-parse", "HEAD"]);
  return r.status === 0 ? r.stdout.trim() : null;
}

// does the text name the symbol as a whole word?
export function hasSymbol(text, sym) {
  const re = new RegExp(`(^|[^A-Za-z0-9_$])${sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9_$])`, "m");
  return re.test(text);
}

// one covered file now: { repo, path, sha256|null, missing, missing_symbols, dirty }
export function coverageNow(item, roots) {
  const alias = item.repo ?? SOLO;
  const root = roots[alias];
  const out = { repo: alias, path: item.path, sha256: null, missing: false, missing_symbols: [], dirty: false, no_repo: !root };
  if (!root) return out;
  const file = path.join(root, item.path);
  let buf;
  try {
    if (!fs.statSync(file).isFile()) throw new Error("not a file");
    buf = fs.readFileSync(file);
  } catch {
    out.missing = true;
    return out;
  }
  out.sha256 = hashText(buf);
  const text = buf.toString("utf8");
  out.missing_symbols = item.symbols.filter((s) => !hasSymbol(text, s));
  const st = git(root, ["status", "--porcelain", "--", item.path]);
  out.dirty = st.status !== 0 || st.stdout.trim() !== "";
  return out;
}

// What changed since an entry was recorded. roots: { alias: repo root }; specsDir locates the model directory.
// Returns { stale, reasons: [..], files: [{ repo, path, why }] }. Drift is any covered file whose sha256 differs or that is
// gone, a covered symbol no longer in its file, a covered repo that cannot be found, or a model directory whose digest
// differs from the recorded one.
export function drift(entry, { roots, specsDir }) {
  const reasons = [];
  const files = [];
  for (const c of entry.coverage ?? []) {
    const now = coverageNow(c, roots);
    const at = `${now.repo === SOLO ? "" : `${now.repo}:`}${c.path}`;
    if (now.no_repo) {
      reasons.push(`repo ${now.repo} of ${c.path} is not known`);
      files.push({ repo: now.repo, path: c.path, why: "repo not known" });
    } else if (now.missing) {
      reasons.push(`${at} is gone`);
      files.push({ repo: now.repo, path: c.path, why: "gone" });
    } else {
      if (now.sha256 !== c.sha256) {
        reasons.push(`${at} changed`);
        files.push({ repo: now.repo, path: c.path, why: "changed" });
      }
      if (now.missing_symbols.length) reasons.push(`${at} no longer has ${now.missing_symbols.join(", ")}`);
    }
  }
  if (entry.model_dir && specsDir) {
    const dir = path.resolve(specsDir, entry.model_dir);
    let digest = null;
    try {
      digest = modelDigest(dir);
    } catch {}
    if (digest === null) reasons.push(`the model directory ${entry.model_dir} is gone`);
    else if (digest !== entry.evidence?.model_sha256) reasons.push(`the model in ${entry.model_dir} changed since it was checked`);
  }
  return { stale: reasons.length > 0, reasons, files };
}

// The guards a set of changed files touches. manifests: [{ slug, doc }]; changed: { alias: [repo-relative paths] }.
// Returns [{ slug, known_issue, guard_id, property, status, files: ["<alias>:<path>" or "<path>"] }].
export function affectedBy(manifests, changed) {
  const out = [];
  for (const { slug, doc } of manifests) {
    for (const g of doc.guards ?? []) {
      const hit = [];
      for (const c of g.coverage ?? []) {
        const alias = c.repo ?? SOLO;
        if ((changed[alias] ?? []).includes(c.path)) hit.push(alias === SOLO ? c.path : `${alias}:${c.path}`);
      }
      if (hit.length) out.push({ slug, known_issue: g.known_issue, guard_id: g.guard_id, property: g.property, status: g.status, files: [...new Set(hit)] });
    }
  }
  return out;
}

// ---- the guards file, rendered from the entries ----

export const guardsHeader = (slug) =>
  `# Guards: ${slug}\nRules checked after the build closed complete, one section per known issue. Written by the guard stage from ${slug}.guards.json; each re-run replaces its own section.\n\n`;

function fence(text) {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((s) => s.length));
  const f = "`".repeat(longest + 1);
  return `${f}\n${text}\n${f}`;
}

const RESULT = { model_checked: "pass", violated: "failed", stale: "stale", not_checked: "not checked" };
const short = (sha) => (sha ? String(sha).slice(0, 12) : "none");

export function renderSection(e) {
  const out = [`## ${e.known_issue}`, `- Entry: ${e.known_issue}`, `- Rule: ${(e.rules ?? []).join("; ") || "(none named)"}`, "- Bounds:"];
  out.push(...((e.bounds ?? []).length ? e.bounds.map((b) => `  - \`${b}\``) : ["  - (none)"]));
  out.push(`- Result: ${RESULT[e.status] ?? e.status}`, `- Date: ${e.date}`);
  if (e.status === "stale") {
    out.push(`- Stale: ${e.stale_reason ?? "the covered code or the model changed"}`);
    if (e.last_verified) out.push(`- Last result: ${RESULT[e.last_verified.status] ?? e.last_verified.status} on ${e.last_verified.date}`);
  }
  out.push(`- Property: ${e.property}`, `- Kind: ${e.kind}`, "- Covers:");
  for (const c of e.coverage ?? []) out.push(`  - \`${c.repo && c.repo !== SOLO ? `${c.repo}:` : ""}${c.path}\`${c.symbols?.length ? ` (${c.symbols.join(", ")})` : ""} sha256 ${short(c.sha256)}`);
  const revs = Object.entries(e.synchronized_revisions ?? {});
  out.push(`- Synced at: ${revs.length ? revs.map(([a, sha]) => `${a === SOLO ? "" : `${a} `}${short(sha)}`).join(", ") : "none"}`);
  const ev = e.evidence ?? {};
  out.push(`- Checker: ${ev.checker_version ?? "unknown"}`);
  out.push(`- Witness: ${ev.witness_reached ? "reached" : "not reached"}`);
  const nc = Object.entries(ev.negative_controls ?? {});
  out.push(`- Negative controls: ${nc.length ? nc.map(([r, cfg]) => `${r} <- ${cfg}`).join(", ") : "none"}`);
  const corr = ev.correspondence ?? {};
  out.push(`- Correspondence: ${corr.correspondence === "reproduced" ? `reproduced on ${corr.date}: \`${corr.command}\` detected ${corr.mutation}` : "unverified (no implementation negative control was run)"}`);
  if ((e.assumptions ?? []).length) out.push(`- Assumptions: ${e.assumptions.join("; ")}`);
  out.push(`- Model: \`${e.model_dir}\` sha256 ${short(ev.model_sha256)}`);
  if (ev.receipt) out.push(`- Evidence: \`${ev.receipt}\``);
  if (e.status === "violated") out.push("- Trace:", "", fence(ev.trace || "(the checker printed no trace)"));
  return `${out.join("\n")}\n\n`;
}

// replace this entry's section, or add it at the end; every other byte stays as it was
export function putSection(existing, slug, id, section) {
  if (existing === null) return guardsHeader(slug) + section;
  const starts = [...existing.matchAll(/^## .*$/gm)].map((m) => ({ at: m.index, title: m[0] }));
  const mine = starts.findIndex((s) => s.title === `## ${id}`);
  if (mine < 0) return (existing.endsWith("\n\n") ? existing : existing.replace(/\n*$/, "\n\n")) + section;
  const from = starts[mine].at;
  const to = mine + 1 < starts.length ? starts[mine + 1].at : existing.length;
  return existing.slice(0, from) + section + existing.slice(to);
}

export function writeSection(specsDir, slug, entry) {
  const file = guardsMdPath(specsDir, slug);
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  writeAtomic(file, putSection(existing, slug, entry.known_issue, renderSection(entry)));
  return file;
}

// ---- the known-issues Status cell ----

export function findRow(lines, id) {
  return lines.findIndex((l) => {
    const cells = l.split("|");
    return cells.length >= 3 && cells[0].trim() === "" && cells[1].trim() === id;
  });
}

// the line with its last cell (before the closing pipe) replaced, or null when it has none
export function withStatus(line, status) {
  const m = /^(.*\|)([^|]*)\|(\s*)$/.exec(line);
  return m ? `${m[1]} ${status} |${m[3]}` : null;
}

// the Status text for an entry: guarded <date> | guard failed <date>: <fix slug> | guard stale <date>
export function statusCell(e) {
  if (e.status === "model_checked") return `guarded ${e.date}`;
  if (e.status === "violated") return `guard failed ${e.date}: ${e.fix_slug}`;
  if (e.status === "stale") return `guard stale ${e.date}`;
  return null;
}

// set one entry's Status cell in the known-issues file; every other byte stays as it was
export function setStatus(specsDir, slug, id, status) {
  const file = knownIssuesPath(specsDir, slug);
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const row = findRow(lines, id);
  if (row < 0) throw new GuardError(`${id} is not in ${file}`);
  const line = withStatus(lines[row], status);
  if (line === null) throw new GuardError(`the ${id} row of ${file} has no Status cell`);
  lines[row] = line;
  writeAtomic(file, lines.join("\n"));
}

// local date, YYYY-MM-DD
export function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
