import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";

// The fake docker is a state machine per Compose project (absent, running, paused, stopped). This matrix runs every lifecycle
// state x every subcommand x {the project the controls are keyed to, another project in the same state}, with the controls
// configured and with a failure injected for that subcommand. Expected values are written here from Docker's behaviour, not read
// from the fake's table.

const A = `specwf-${"a".repeat(32)}`;
const B = `specwf-${"b".repeat(32)}`;
const STATES = ["absent", "running", "paused", "stopped"];
const SUBS = ["config", "up", "ps", "logs", "down", "exec", "rm", "stop", "kill", "cp", "pause", "unpause", "start"];
const ARGS = { exec: ["-T", "web", process.execPath, "-e", 'console.log("ran")'], cp: ["web:/a", "/tmp/b"] };
const MODEL = JSON.stringify({ services: { web: {} } });

const CONTAINER_STATE = { running: "running", paused: "paused", stopped: "exited" };
const seeded = (project, state) => (state === "absent"
  ? { containers: [], volumes: [], networks: [], projects: {} }
  : {
    containers: [{ id: `c-${project.slice(7, 9)}`, name: `${project}-web-1`, project, service: "web", state: CONTAINER_STATE[state], health: "healthy", image: "sha256:image-of-web", labels: { "com.docker.compose.project": project } }],
    volumes: [{ id: `${project}_data`, project, labels: { "com.docker.compose.project": project } }],
    networks: [{ id: `${project}_default`, project, labels: { "com.docker.compose.project": project } }],
    projects: { [project]: {} },
  });
const merge = (...regs) => ({ containers: regs.flatMap((r) => r.containers), volumes: regs.flatMap((r) => r.volumes), networks: regs.flatMap((r) => r.networks), projects: Object.assign({}, ...regs.map((r) => r.projects)) });
const shape = (reg, project) => `${reg.containers.filter((c) => c.project === project).map((c) => c.state).join(",")}|v${reg.volumes.filter((v) => v.project === project).length}|n${reg.networks.filter((n) => n.project === project).length}`;
const SHAPE = { absent: "|v0|n0", running: "running|v1|n1", paused: "paused|v1|n1", stopped: "exited|v1|n1" };

// What the subcommand leaves behind, from the state it starts in.
const AFTER = (state, sub) => {
  if (sub === "up") return SHAPE.running;
  if (sub === "down") return SHAPE.absent;
  if (sub === "stop" || sub === "kill") return state === "running" || state === "paused" ? SHAPE.stopped : SHAPE[state];
  if (sub === "pause") return state === "running" ? SHAPE.paused : SHAPE[state];
  if (sub === "unpause") return state === "paused" ? SHAPE.running : SHAPE[state];
  if (sub === "start") return state === "stopped" ? SHAPE.running : SHAPE[state];
  if (sub === "rm") return state === "stopped" ? "|v1|n1" : SHAPE[state];
  return SHAPE[state];
};
// What the subcommand prints, with A's controls configured (controlled) and without them (baseline), as [status, stdout].
const OUTPUT = (state, sub, controlled) => {
  const present = state !== "absent";
  if (sub === "config") return [0, MODEL];
  if (sub === "ps") {
    if (!present) return [0, "[]"];
    const health = state === "running" ? (controlled ? "unhealthy" : "healthy") : "";
    return [0, JSON.stringify([{ State: CONTAINER_STATE[state], Health: health }])];
  }
  if (sub === "logs") {
    if (!present || !controlled) return [0, ""];
    return [0, state === "running" ? "history\nlive\n" : "history\n"];
  }
  if (sub === "exec") {
    if (!present) return [0, ""];
    if (state !== "running") return [1, ""];
    return [0, controlled ? "exec override\n" : "ran\n"];
  }
  return [0, ""];
};
// Failure injections reach only a row that runs the command: not an absent project (except config and up), and not exec on a
// project whose containers are not running.
const injectable = (state, sub) => !(state === "absent" && sub !== "config" && sub !== "up") && !(sub === "exec" && state !== "running" && state !== "absent");

test("every lifecycle state x subcommand x {same project, other project}: exit code, output and state", async (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-matrix-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const docker = installVmapDocker(root);
  t.after(() => docker.restore());
  const run = (project, sub) => spawnSync(process.execPath, [docker.bin, "compose", "--project-directory", root, "-p", project, sub, ...(ARGS[sub] ?? [])], { encoding: "utf8" });
  const controls = (sub, inject) => ({
    model: JSON.parse(MODEL),
    exec: { [A]: [{ when: "web", stdout: "exec override\n" }] },
    logs: { [A]: "live\n" },
    logsHistory: { [A]: "history\n" },
    unhealthy: { [A]: ["web"] },
    ...(inject ? { fail: { [A]: { [sub]: { status: 9, stderr: "injected\n" } } } } : {}),
  });
  assert.deepEqual(STATES.length * SUBS.length * 2 * 2, 208);

  for (const state of STATES) {
    await t.test(`project ${state}`, () => {
      for (const sub of SUBS) {
        for (const inject of [false, true]) {
          for (const target of [A, B]) {
            const other = target === A ? B : A;
            const label = `${state} ${sub} on ${target === A ? "controlled" : "other"} project${inject ? " with failure injected" : ""}`;
            docker.setRegistry(merge(seeded(A, state), seeded(B, state)));
            docker.setControl(controls(sub, inject));
            const callsBefore = docker.calls().length;
            const r = run(target, sub);
            const registry = docker.registry();

            const hit = target === A;
            if (inject && hit && injectable(state, sub)) {
              assert.deepEqual([r.status, r.stdout, r.stderr], [9, "", "injected\n"], label);
              assert.equal(shape(registry, target), SHAPE[state], `${label}: a failed command changes nothing`);
            } else {
              const [status, stdout] = OUTPUT(state, sub, hit);
              assert.equal(r.status, status, `${label}: ${r.stderr}`);
              if (sub === "ps") assert.deepEqual(JSON.parse(r.stdout).map((x) => ({ State: x.State, Health: x.Health })), JSON.parse(stdout), label);
              else assert.equal(r.stdout, stdout, label);
              if (status === 0) assert.equal(r.stderr, "", label);
              else assert.match(r.stderr, /not running/, label);
              assert.equal(shape(registry, target), status === 0 ? AFTER(state, sub) : SHAPE[state], `${label}: state of the project`);
            }
            assert.equal(shape(registry, other), SHAPE[state], `${label}: the other project is untouched`);
            assert.equal(docker.calls().length, callsBefore + 1, `${label}: one recorded call`);
            assert.deepEqual(docker.violations(), [], label);
          }
        }
      }
    });
  }
});

test("a project walks absent -> running -> stopped -> running -> paused -> running -> absent, and its controls follow the state", () => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-walk-"));
  try {
    const docker = installVmapDocker(root, {
      model: JSON.parse(MODEL),
      logs: { [A]: "live\n" },
      logsHistory: { [A]: "history\n" },
      exec: { [A]: [{ when: "web", stdout: "exec override\n" }] },
    });
    try {
      const run = (project, ...a) => spawnSync(process.execPath, [docker.bin, "compose", "--project-directory", root, "-p", project, ...a], { encoding: "utf8" });
      const execA = () => run(A, "exec", "-T", "web", "true");
      const logsA = () => run(A, "logs").stdout;
      const state = () => shape(docker.registry(), A);

      assert.deepEqual([logsA(), execA().stdout, state()], ["", "", SHAPE.absent]);
      assert.equal(run(A, "up").status, 0);
      assert.deepEqual([logsA(), execA().stdout, state()], ["history\nlive\n", "exec override\n", SHAPE.running]);
      assert.equal(run(A, "stop").status, 0);
      const stoppedExec = execA();
      assert.deepEqual([logsA(), stoppedExec.status, stoppedExec.stdout, state()], ["history\n", 1, "", SHAPE.stopped]);
      assert.equal(run(A, "start").status, 0);
      assert.deepEqual([logsA(), execA().stdout, state()], ["history\nlive\n", "exec override\n", SHAPE.running]);
      assert.equal(run(A, "pause").status, 0);
      assert.deepEqual([logsA(), execA().status, state()], ["history\n", 1, SHAPE.paused]);
      assert.equal(run(A, "unpause").status, 0);
      assert.equal(execA().stdout, "exec override\n");
      assert.equal(run(A, "down").status, 0);
      assert.deepEqual([logsA(), execA().stdout, execA().status, state()], ["", "", 0, SHAPE.absent]);
      // another project never sees A's controls in any state
      assert.equal(run(B, "up").status, 0);
      assert.equal(run(B, "logs").stdout, "");
      assert.equal(run(B, "exec", "-T", "web", process.execPath, "-e", 'console.log("ran")').stdout, "ran\n");
      assert.equal(run(B, "stop").status, 0);
      assert.equal(run(B, "logs").stdout, "");
      assert.deepEqual(docker.violations(), []);
    } finally {
      docker.restore();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
