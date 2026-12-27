// Shared driver of the kept-*.test.mjs files: behaviours carried over from the former suite (machine/BEHAVIOURS.md lists them).
// `builds(env, tools)` makes new-rules builds in their own directory; the executor is a shell line run by the real lane-iter,
// the attester's answer is written by hand and the container answers come from the fake docker.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { commandClaim } from "../../server/orbstack.mjs";
import { createNewRulesBuild, drivers, execRules, git, installFakeDocker, makeRepo, planText, read, runtimeFor, write } from "./realign.mjs";

// The message of a refused call (`thunk` makes it: a tool may throw before it returns a promise); `state` (a function giving the tracker's bytes) also asserts that the refusal wrote nothing.
export async function refusal(thunk, state) {
  const before = state?.();
  let answer;
  try { answer = await thunk(); } catch (e) {
    assert.equal(e.constructor.name, "ToolError", e.stack);
    if (state) assert.equal(state(), before, "a refusal changed the tracker");
    return e.message;
  }
  return assert.fail(`the call was not refused: ${JSON.stringify(answer).slice(0, 400)}`);
}

// run `fn` without this runner's NODE_TEST_CONTEXT: a check of the build that is itself `node --test` would report to it
export async function outsideRunner(fn) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try { return await fn(); } finally { if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved; }
}

// a plan from [{files, depends, check, title}] rows; step i delivers AC-i
export const planOf = (steps, { extra = "", verification = [] } = {}) => [
  "# kept plan", "> Status: APPROVED by user on 2026-12-01", "", "## Steps", "",
  ...steps.map((s, i) => `${i + 1}. **${s.title ?? `Step ${i + 1}`}.** Files: ${(s.files ?? [`src/f${i + 1}.txt`]).map((f) => `\`${f}\``).join(", ")}.\n   Depends on: ${s.depends ?? "none"}`),
  "", "## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|",
  ...steps.map((s, i) => `| AC-${i + 1} | ${i + 1} | [static_assertion] [new] \`${s.check ?? `test -f ${(s.files ?? [`src/f${i + 1}.txt`])[0]}`}\` |`),
  ...(verification.length ? ["", "## Verification", "", ...verification.map((c) => `- \`${c}\``)] : []), "", extra,
].join("\n");

export function builds(env, tools) {
  const driver = drivers(tools), call = driver.call;
  let n = 0;
  return {
    call,
    async build({ steps = [{}], plan, claims, params = {}, unprovable, spec, extra, verification, files } = {}) {
      const dir = path.join(env.root, `b${++n}`);
      fs.mkdirSync(dir);
      const all = [...(claims ?? steps.map((_, i) => `AC-${i + 1}`)), ...(verification ?? []).map((c) => commandClaim(c))];
      // every claim is a static fact of this fixture: the container receipts have their own tests
      const reasons = unprovable ?? Object.fromEntries(all.map((c) => [c, "checked on the host"]));
      const docker = installFakeDocker(dir, { model: { services: { web: { build: { context: "." } } } }, exec: execRules(all) });
      const repo = makeRepo(dir, "repo", { stateDir: env.stateDir, files });
      const planFile = path.join(dir, "build.plan.md");
      write(planFile, plan ?? planOf(steps, { extra, verification }));
      if (spec) write(path.join(dir, "build.md"), spec);
      const run = await createNewRulesBuild(tools, dir, {
        repo, plan: planFile, unprovable: reasons, runtime: runtimeFor(all.filter((c) => !Object.hasOwn(reasons, c))), params,
      });
      const id = run.run_id;
      const b = {
        dir, repo, run, id, docker, planFile,
        state: () => read(run.state_file),
        bytes: () => fs.readFileSync(run.state_file, "utf8"),
        task: (t = "T-1") => b.state().tasks.find((x) => x.id === t),
        lane: (l) => b.state().lanes.find((x) => x.id === l),
        laneOf: (t) => b.state().lanes.findLast((x) => x.task_id === t || x.task === t),
        edit: (fn) => { const s = b.state(); fn(s); write(run.state_file, s); },
        call: (name, args = {}) => call(name, { run_id: id, ...args }),
        refused: (name, args = {}) => refusal(() => call(name, { run_id: id, ...args }), b.bytes),
        status: () => call("impl_status", { run_id: id }),
        route: (...ids) => call("route_wave", { run_id: id, candidates: ids }),
        iterate: (t, sh) => outsideRunner(() => driver.iterate(run, t, sh)),
        answer: async (laneId, text) => {
          const at = await call("assign_lane_attest", { run_id: id, lane_id: laneId });
          const prompt = fs.readFileSync(at.prompt_file, "utf8");
          write(at.output_file, text);
          return { at, prompt, rec: await call("record_lane_attest", { run_id: id, lane_id: laneId }) };
        },
        // one task from assignment to done
        land: async (t, sh) => {
          const it = await b.iterate(t, sh);
          assert.equal(it.rec.lane_status, "attesting", JSON.stringify(it.rec));
          await b.answer(it.lane.lane_id, `ATTEST ${t}: FIXED — read the diff\n`);
          assert.equal(b.task(t).status, "done");
          return it.lane;
        },
        merge: () => outsideRunner(() => driver.merge(run)),
        // the runner of a verification retry, then its record
        runAndRecordMerge: async (assigned) => {
          await outsideRunner(() => driver.runShellAsync(assigned.command));
          return call("record_wave_merge", { run_id: id });
        },
        gateOpen: () => driver.gateOpen(run),
        gateReview: () => driver.gateReview(run),
        gate: () => driver.gate(run),
      };
      return b;
    },
  };
}
export { git, planText, read, write };
