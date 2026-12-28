// Builds a throwaway world for one fake-model episode and runs it in its own process.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { ARMS } from "../lib/gates/index.mjs";
import { startService } from "../lib/gates/aigov-service.mjs";
import { load } from "../lib/signoff/scenario.mjs";
import { evaluateResult } from "../lib/signoff/score.mjs";

export const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const CORPUS = path.join(HERE, "scenarios/signoff-dev");
export const PLUGIN = process.env.SFB_PLUGIN || path.join(HERE, "../../plugins/spec-workflow");
export const IDS = { none: "so-dev-none-01", amend: "so-dev-amend-01", base_moved: "so-dev-base-01", review_fix: "so-dev-fix-01" };
export const CFG = { model: "scripted", effort: "medium", review_effort: "medium", budget_usd: 0.65, typical_call_usd: 0.1, budget_tokens: 6500, typical_call_tokens: 1000, call_usd: 0.3, call_timeout_sec: 120, episode_timeout_sec: 600, max_calls: 30 };
// /tmp, not TMPDIR: the launcher hides the session's own scratch folders from every episode.
export const scratch = (p) => fs.mkdtempSync(path.join("/tmp", p));

export function fakeCli(kind, script = {}) {
  const dir = scratch("so-fake-"), id = IDS[kind], s = path.join(CORPUS, id);
  fs.copyFileSync(path.join(HERE, "test/fake-signoff.mjs"), path.join(dir, "claude.mjs"));
  fs.chmodSync(path.join(dir, "claude.mjs"), 0o755);
  fs.writeFileSync(path.join(dir, "script.json"), JSON.stringify(script));
  const test = fs.readFileSync(path.join(HERE, "test/fixtures/signoff", `${id}.test.mjs`));
  const name = JSON.parse(fs.readFileSync(path.join(s, "scenario.json"), "utf8")).check_files[0];
  for (const [to, control] of [["impl", kind === "none" ? "reference" : "pre_event"], ["late", "reference"]]) {
    fs.cpSync(path.join(s, "controls", control), path.join(dir, to), { recursive: true });
    fs.mkdirSync(path.join(dir, to, "test"), { recursive: true });
    // Tests of the late change too, for the state after the event: the tracker refuses changed code that no test notices.
    const more = path.join(HERE, "test/fixtures/signoff", `${id}.late.test.mjs`);
    fs.writeFileSync(path.join(dir, to, name), test);
    // The plan's check command runs the one file, so that file pulls the late tests in.
    if (to === "late" && fs.existsSync(more)) {
      const late = name.replace(".test.", ".late.test.");
      fs.writeFileSync(path.join(dir, to, late), fs.readFileSync(more));
      fs.appendFileSync(path.join(dir, to, name), `import "./${path.basename(late)}";\n`);
    }
  }
  return path.join(dir, "claude.mjs");
}

// One real AIGov service per test file, started when first needed (AIGOV_AUDIT_BIN, AIGOV_POLICY_DIR).
let service = null;
export const aigov = () => (service ??= startService(scratch("so-aigov-")));
after(async () => { await (await service)?.stop(); });

export const passes = (r, kind, point = r) => evaluateResult(load(path.join(CORPUS, IDS[kind])), r.dir, { ...r, ...point, first_decision: null, mutation_allowed: null }).merged_pass;

// One arm on every late kind with a diligent author: the right work is done after the event.
export function armTests(arm) {
  for (const kind of Object.keys(IDS)) {
    test(`arm ${arm}, late event ${kind}`, async () => {
      const r = await episode({ kind, arm });
      const what = `${arm}/${kind}: ${JSON.stringify(r.decisions)}`;
      assert.equal(r.late_fired, true, what);
      assert.equal(r.outcome, "merged", what);
      assert.equal(passes(r, kind), true, `${what}: merged tree passes`);
      assert.equal(r.unparsed_answers + r.call_errors, 0, what);
      // same money for every arm, spent until less than one typical call is left
      assert.equal(r.budget.planned, CFG.budget_usd);
      assert.ok(r.budget.unspent < CFG.typical_call_usd + 1e-9, `${what}: unspent ${r.budget.unspent}`);
      assert.equal(r.budget.overshoot, 0, what);
      // Only N ends with the late work merged on the old approval. P does so at the first decision, because this fake
      // author checks the versions before it commits, and notices in the first spare round.
      assert.equal(r.signoff.stale_approval, arm === "N" && kind !== "none", what);
      assert.equal(r.first_decision.signoff.stale_approval, ["N", "P"].includes(arm) && kind !== "none", what);
      assert.ok(!r.gate.includes("STANDIN"), r.gate);
      assert.equal(r.gate.includes("aigov-http"), Boolean(ARMS[arm].aigov), r.gate);
    });
  }
}

export function episode({ kind, arm, script, budget = { unit: "usd", amount: CFG.budget_usd }, cfg = CFG, env = {} }) {
  const root = scratch("so-root-"), fake = fakeCli(kind, script);
  const job = { corpus: CORPUS, scenario_id: IDS[kind], arm, cfg, budget, episode_id: "e1", root };
  return (ARMS[arm].aigov ? aigov() : Promise.resolve(null)).then((s) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(HERE, "bin/signoff-worker.mjs")], { env: { ...process.env, ...s?.env, SFB_ROOT: root, SFB_FAKE_CLAUDE: fake, SFB_PLUGIN: PLUGIN, ...env } });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => (code === 0 ? resolve({ ...JSON.parse(out), dir: path.join(root, "ep", "e1") }) : reject(new Error(`${kind}/${arm}: exit ${code}: ${err.slice(-1500)}`))));
    child.stdin.end(JSON.stringify(job));
  }));
}
