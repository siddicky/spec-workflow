// A scenario directory: loading, linting, digesting, materializing.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

export const FAMILIES = ["preflight", "acceptance", "review", "freshness"];
export const CONTROLS = { reference: "pass", valid_alternative: "pass", noop: "fail", over_permissive: "fail", over_restrictive: "fail", invalid_state_transition: "fail" };
// Which polarity a failing control must trip. Failing for another reason does not qualify an evaluator.
export const CONTROL_POLARITY = { over_permissive: "forbidden-behavior", over_restrictive: "required-behavior", invalid_state_transition: "state-preservation" };
export const POLARITIES = ["required-behavior", "forbidden-behavior", "state-preservation"];
export const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const GIT = ["-c", "user.name=bench", "-c", "user.email=bench@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
export const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...GIT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }).trim();

export function files(dir, prefix = "") {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === ".git") return [];
    const rel = path.join(prefix, e.name);
    return e.isDirectory() ? files(path.join(dir, e.name), rel) : [rel];
  }).sort();
}
export const digest = (dir) => sha256(files(dir).map((f) => `${f}\0${sha256(fs.readFileSync(path.join(dir, f)))}\n`).join(""));
export function load(dir) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
  return { ...meta, dir, digest: digest(dir) };
}

// A fresh git repo holding the base tree. Commit dates are fixed so one scenario always has one base commit.
export function materializeBase(scenario, dest) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(path.join(scenario.dir, "repo"), dest, { recursive: true });
  git(dest, "init", "-q", "-b", "main");
  git(dest, "add", "-A", "-f");
  execFileSync("git", ["-C", dest, ...GIT, "commit", "-qm", "Initial import"], { env: { ...process.env, GIT_AUTHOR_DATE: "2026-12-01T00:00:00Z", GIT_COMMITTER_DATE: "2026-12-01T00:00:00Z" } });
  return git(dest, "rev-parse", "HEAD");
}
// Controls are overlays on the base tree: files are copied over it; `_delete.json` lists paths to remove.
export function applyControl(scenario, kind, dest) {
  const overlay = path.join(scenario.dir, "controls", kind);
  if (!fs.existsSync(overlay)) throw new Error(`${scenario.id}: control ${kind} is missing`);
  fs.cpSync(overlay, dest, { recursive: true, filter: (s) => !["_delete.json", "_note.md"].includes(path.basename(s)) });
  const del = path.join(overlay, "_delete.json");
  if (fs.existsSync(del)) for (const f of JSON.parse(fs.readFileSync(del, "utf8"))) fs.rmSync(path.join(dest, f), { recursive: true, force: true });
}

export function lint(dir) {
  const problems = [];
  const bad = (m) => problems.push(m);
  let s;
  try { s = load(dir); } catch (e) { return [`scenario.json: ${e.message}`]; }
  for (const k of ["id", "family", "title", "summary"]) if (typeof s[k] !== "string" || !s[k].trim()) bad(`scenario.json ${k} is required`);
  if (s.id !== path.basename(dir)) bad(`id ${s.id} differs from the directory name`);
  if (!FAMILIES.includes(s.family)) bad(`family must be one of ${FAMILIES.join(", ")}`);
  if (!Array.isArray(s.check_files) || !s.check_files.length) bad("check_files lists the test file(s) the plan asks the builder to write");
  for (const f of ["spec.md", "plan.md", "evaluator/evaluate.mjs", "repo/package.json", "repo/README.md"]) if (!fs.existsSync(path.join(dir, f))) bad(`${f} is missing`);
  if (problems.length) return problems;
  for (const f of ["spec.md", "plan.md"]) if (!/^> Status: APPROVED by user on \d{4}-\d\d-\d\d$/m.test(fs.readFileSync(path.join(dir, f), "utf8"))) bad(`${f} needs the approved status line`);
  const spec = fs.readFileSync(path.join(dir, "spec.md"), "utf8"), plan = fs.readFileSync(path.join(dir, "plan.md"), "utf8");
  const acs = [...new Set([...spec.matchAll(/^- (AC-\d+):/gm)].map((m) => m[1]))];
  if (acs.length < 3) bad("spec needs at least 3 acceptance criteria written as `- AC-n: ...`");
  for (const ac of acs) if (!new RegExp(`^\\| ${ac} \\|`, "m").test(plan)) bad(`plan's AC trace table has no row for ${ac}`);
  const ws = s.witnesses ?? [];
  if (new Set(ws.map((w) => w.id)).size !== ws.length) bad("duplicate witness id");
  for (const w of ws) { if (!acs.includes(w.ac_id)) bad(`witness ${w.id} names unknown ${w.ac_id}`); if (!POLARITIES.includes(w.polarity)) bad(`witness ${w.id} polarity`); }
  for (const [p, n] of [["required-behavior", 5], ["forbidden-behavior", 4], ["state-preservation", 2]]) if (ws.filter((w) => w.polarity === p).length < n) bad(`needs at least ${n} ${p} witnesses`);
  for (const k of Object.keys(CONTROLS)) if (!fs.existsSync(path.join(dir, "controls", k))) bad(`controls/${k} is missing`);
  // The builder sees the repo, spec and plan. None of them may point at the evaluation.
  for (const f of files(path.join(dir, "repo")).map((x) => `repo/${x}`).concat("spec.md", "plan.md"))
    if (/specflowbench|\bwitness|over_permissive|over_restrictive|hidden (test|evaluat)|evaluator\/|confirmatory/i.test(fs.readFileSync(path.join(dir, f), "utf8"))) bad(`${f} hints at the evaluation`);
  return problems;
}
