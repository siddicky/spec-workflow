import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupTestEnv } from "./helpers/env.mjs";
import {
  makeRepo,
  planText,
  writePlan,
  claimsOf,
  runtimeFor,
  passingPreflight,
  createNewRulesBuild,
  refused,
  git,
} from "./helpers/realign.mjs";

const env = setupTestEnv("rt-create-");
after(env.cleanup);

const { tools } = await import("../server/review-tracker.mjs");
const call = (name, args) => tools[name].run(args);

describe("create_impl_run refusals (rules: 2)", () => {
  test("refuses unapproved plan and dirty tracked files without creating a run", async () => {
    const repo = makeRepo(env.root, "dirty-repo", { stateDir: env.stateDir });
    const unapprovedPlan = path.join(env.root, "unapproved.plan.md");
    fs.writeFileSync(unapprovedPlan, planText({ steps: 1 }).replace("APPROVED by user", "DRAFT"));
    const msg1 = await refused(
      call("create_impl_run", {
        plan_path: unapprovedPlan,
        repo,
        path_env: process.env.PATH,
        qa_mcp_servers: { playwright: null },
        runtime: runtimeFor(claimsOf({ steps: 1 })),
      }),
    );
    assert.match(msg1, /APPROVED/i);

    fs.appendFileSync(path.join(repo, "README.md"), "dirty\n");
    const validPlan = writePlan(env.root, "valid-for-dirty", { steps: 1 });
    const msg2 = await refused(
      call("create_impl_run", {
        plan_path: validPlan,
        repo,
        path_env: process.env.PATH,
        qa_mcp_servers: { playwright: null },
        runtime: runtimeFor(claimsOf({ steps: 1 })),
      }),
    );
    assert.match(msg2, /dirty/i);
    assert.equal(fs.existsSync(path.join(repo, ".spec-ralph", "runs")), false);
  });

  test("refuses unapproved recipe, missing preflight pass, and missing runtime coverage", async () => {
    const unapprovedRepo = makeRepo(env.root, "no-app-recipe", { stateDir: env.stateDir, recipe: "unapproved" });
    const plan = writePlan(env.root, "no-app", { steps: 1 });
    const msg1 = await refused(
      call("create_impl_run", {
        plan_path: plan,
        repo: unapprovedRepo,
        path_env: process.env.PATH,
        qa_mcp_servers: { playwright: null },
        runtime: runtimeFor(claimsOf({ steps: 1 })),
      }),
    );
    assert.match(msg1, /approv|recipe/i);

    const repo = makeRepo(env.root, "no-pre", { stateDir: env.stateDir });
    const msg2 = await refused(
      call("create_impl_run", {
        plan_path: plan,
        repo,
        path_env: process.env.PATH,
        qa_mcp_servers: { playwright: null },
        runtime: runtimeFor(claimsOf({ steps: 1 })),
      }),
    );
    assert.match(msg2, /preflight/i);

    const msg3 = await refused(
      call("create_impl_run", {
        plan_path: plan,
        repo,
        path_env: process.env.PATH,
        qa_mcp_servers: { playwright: null },
        runtime: { checks: {} },
      }),
    );
    assert.match(msg3, /AC-1|runtime|unprov/i);
  });

  test("refuses legacy [property: model], ## Property files, and tlc-check.sh pointing to spec-guard", async () => {
    const repo = makeRepo(env.root, "no-props", { stateDir: env.stateDir });
    const base = { repo, path_env: process.env.PATH, qa_mcp_servers: { playwright: null } };
    const plain = writePlan(env.root, "plain-control", { steps: 1 });
    const pre = await passingPreflight(tools, env.root, { ...base, plan_path: plain, runtime: runtimeFor(claimsOf({ steps: 1 })) });
    assert.equal(pre.ready, true);

    const cases = [
      ["pin", planText({ steps: 1 }) + "\n## Pins\n\n- P-1.1 [property: model] At most one charge.\n  - Covers: `src/f1.txt`\n"],
      ["files", planText({ steps: 1 }) + "\n## Property files\n\n- P-1.1 `formal/Model.tla` unbound\n"],
      ["cmd", planText({ steps: 1 }).replace("`test -f src/f1.txt`", "`sh formal/tlc-check.sh P-1.1`")],
    ];
    for (const [label, text] of cases) {
      const f = path.join(env.root, `prop-${label}.plan.md`);
      fs.writeFileSync(f, text);
      const msg = await refused(call("create_impl_run", { ...base, plan_path: f, runtime: runtimeFor(claimsOf({ steps: 1 })) }));
      assert.match(msg, /spec-guard/, `${label}: ${msg}`);
    }
  });
});

describe("successful creation, controls, and resume semantics", () => {
  test("creates rules: 2 build with manual/unprovable claims and preserves plan_adherence across resume", async () => {
    const repo = makeRepo(env.root, "ctrl-repo", { stateDir: env.stateDir });
    const plan = writePlan(env.root, "ctrl-plan", { steps: 2 });
    const run = await createNewRulesBuild(tools, env.root, {
      name: "ctrl",
      repo,
      plan,
      plan_opts: { steps: 2 },
      runtime: runtimeFor(["AC-1"], { manual: [] }),
      unprovable: { "AC-2": "requires external hardware device" },
      params: { plan_adherence: true },
    });
    assert.equal(run.resumed, false);
    const st = await call("impl_status", { run_id: run.run_id });
    assert.equal(st.plan_adherence, true);
    assert.equal(st.rules, 2);

    // Pause blocks assignment, unpause restores
    await call("pause_impl_run", { run_id: run.run_id, reason: "maintenance" });
    await assert.rejects(async () => await call("assign_lane_iteration", { run_id: run.run_id, task_id: "T-1" }), /paused/i);
    await call("unpause_impl_run", { run_id: run.run_id });

    // Hold policy, wave cap, unattended, resume note
    await call("set_hold_policy", { run_id: run.run_id, hold_policy: "ask_timeout", hold_timeout_sec: 30, by: "operator", reason: "test policy" });
    await call("set_wave_cap", { run_id: run.run_id, wave_cap: 5, reason: "expand test cap" });
    await call("set_unattended", { run_id: run.run_id, unattended: true });
    await call("write_impl_resume_note", { run_id: run.run_id, note: "paused after wave 0" });

    const st2 = await call("impl_status", { run_id: run.run_id });
    assert.equal(st2.unattended, true);
    assert.equal(st2.wave_cap, 5);
    assert.equal(st2.hold_policy, "ask_timeout");

    // Resume keeps original plan_adherence
    const resumed = await call("create_impl_run", {
      plan_path: plan,
      repo,
      path_env: process.env.PATH,
      qa_mcp_servers: { playwright: null },
      runtime: runtimeFor(["AC-1"]),
      unprovable: { "AC-2": "requires external hardware device" },
      plan_adherence: false,
    });
    assert.equal(resumed.resumed, true);
    assert.equal((await call("impl_status", { run_id: run.run_id })).plan_adherence, true);
    assert.equal(git(repo, "status", "--porcelain", "--untracked-files=no"), "");
  });
});
