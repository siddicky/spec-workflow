import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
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
    containers: [{ id: `c-${project.slice(7, 9)}`, name: `${project}-web-1`, project, service: "web", state: CONTAINER_STATE[state], health: "healthy", image: `sha256:${crypto.createHash("sha256").update("web").digest("hex")}`, labels: { "com.docker.compose.project": project } }],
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

// Lifecycle state lives per service. A two-service project where web runs and worker is exited or paused: every service-targeted
// subcommand is judged by the state and the controls of the service it names, never by a running sibling. Expected values are
// written from Docker's behaviour: exec into a service that is not running fails; logs of a service that is not running are its
// recorded history only; stop, kill, pause, unpause, start and rm change only the named service.
for (const workerState of ["exited", "paused"]) {
  test(`two-service project, web running and worker ${workerState}: every service-targeted subcommand uses that service's own state`, () => {
    const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-services-"));
    try {
      const docker = installVmapDocker(root);
      try {
        const TARGET_ARGS = {
          exec: (s) => ["-T", s, process.execPath, "-e", 'console.log("ran")'],
          cp: (s) => [`${s}:/a`, "/tmp/b"],
        };
        const run = (sub, service, project = A) => spawnSync(process.execPath, [docker.bin, "compose", "--project-directory", root, "-p", project, sub, ...(TARGET_ARGS[sub]?.(service) ?? (service ? [service] : []))], { encoding: "utf8" });
        const seed = () => docker.setRegistry({
          containers: [
            { id: "web-1", name: `${A}-web-1`, project: A, service: "web", state: "running", health: "healthy", image: "sha256:web", labels: { "com.docker.compose.project": A } },
            { id: "worker-1", name: `${A}-worker-1`, project: A, service: "worker", state: workerState, health: "healthy", image: "sha256:worker", labels: { "com.docker.compose.project": A } },
          ],
          volumes: [{ id: `${A}_data`, project: A, labels: { "com.docker.compose.project": A } }],
          networks: [{ id: `${A}_default`, project: A, labels: { "com.docker.compose.project": A } }],
          projects: { [A]: {} },
        });
        const states = () => Object.fromEntries(docker.registry().containers.map((c) => [c.service, c.state]));
        const baseControl = {
          exec: { [A]: [{ when: "web", stdout: "web ready\n" }, { when: "worker", stdout: "worker ready\n" }] },
          logs: { [A]: { web: "web live\n", worker: "worker live\n" } },
          logsHistory: { [A]: { web: "web hist\n", worker: "worker hist\n" } },
          unhealthy: { [A]: ["worker"] },
        };

        // expected state of worker after each subcommand on worker, and of web after it on web (web starts running)
        const WORKER_AFTER = {
          stop: "exited", kill: "exited",
          pause: workerState, unpause: workerState === "paused" ? "running" : "exited",
          start: workerState === "exited" ? "running" : "paused",
          exec: workerState, logs: workerState, cp: workerState, rm: workerState,
        };
        const WEB_AFTER = { stop: "exited", kill: "exited", pause: "paused", unpause: "running", start: "running", rm: "running", exec: "running", logs: "running", cp: "running" };

        for (const sub of ["exec", "logs", "cp", "stop", "kill", "pause", "unpause", "start", "rm"]) {
          // the exited service
          seed(); docker.setControl(baseControl);
          let r = run(sub, "worker");
          if (sub === "exec") assert.deepEqual([r.status, r.stdout, /not running/.test(r.stderr)], [1, "", true], `${sub} worker`);
          else {
            assert.equal(r.status, 0, `${sub} worker: ${r.stderr}`);
            assert.equal(r.stdout, sub === "logs" ? "worker hist\n" : "", `${sub} worker output`);
          }
          const expected = { web: "running", worker: WORKER_AFTER[sub] };
          if (sub === "rm" && workerState === "exited") delete expected.worker;
          assert.deepEqual(states(), expected, `${sub} worker: states`);

          // the running service
          seed(); docker.setControl(baseControl);
          r = run(sub, "web");
          assert.equal(r.status, 0, `${sub} web: ${r.stderr}`);
          assert.equal(r.stdout, sub === "exec" ? "web ready\n" : sub === "logs" ? "web hist\nweb live\n" : "", `${sub} web output`);
          assert.deepEqual(states(), { web: WEB_AFTER[sub], worker: workerState }, `${sub} web: states`);
        }

        // no service named: logs gather each service by its own state
        seed(); docker.setControl(baseControl);
        assert.equal(run("logs").stdout, "web hist\nweb live\nworker hist\n");

        // ps reports each service's own state and health
        const psRows = () => JSON.parse(run("ps").stdout).map((x) => [x.Service, x.State, x.Health]);
        seed(); docker.setControl(baseControl);
        assert.deepEqual(psRows(), [["web", "running", "healthy"], ["worker", workerState, ""]]);
        docker.setControl({ unhealthy: { [A]: ["web"] } });
        assert.deepEqual(psRows(), [["web", "running", "unhealthy"], ["worker", workerState, ""]]);

        // ps naming a service reports that service only, with its own state
        seed(); docker.setControl(baseControl);
        const psNamed = (...svc) => JSON.parse(spawnSync(process.execPath, [docker.bin, "compose", "--project-directory", root, "-p", A, "ps", "--all", "--format", "json", ...svc], { encoding: "utf8" }).stdout).map((x) => [x.Service, x.State]);
        assert.deepEqual(psNamed("worker"), [["worker", workerState]]);
        assert.deepEqual(psNamed("web"), [["web", "running"]]);

        // failure injections are keyed by project and service: worker's reaches worker only, and never an exec that cannot run
        for (const sub of ["logs", "cp", "stop", "start"]) {
          seed(); docker.setControl({ ...baseControl, fail: { [A]: { [`worker:${sub}`]: { status: 9, stderr: "injected\n" } } } });
          const hit = run(sub, "worker");
          assert.deepEqual([hit.status, hit.stderr], [9, "injected\n"], `${sub} worker is injected`);
          assert.deepEqual(states(), { web: "running", worker: workerState }, `${sub} worker injected: nothing changes`);
          const miss = run(sub, "web");
          assert.equal(miss.status, 0, `${sub} web is not injected: ${miss.stderr}`);
        }
        seed(); docker.setControl({ ...baseControl, fail: { [A]: { "worker:exec": { status: 9, stderr: "injected\n" } } } });
        const execWorker = run("exec", "worker");
        assert.deepEqual([execWorker.status, /not running/.test(execWorker.stderr)], [1, true]);
        assert.equal(run("exec", "web").stdout, "web ready\n");
        // another project never sees A's controls
        docker.setRegistry({ ...docker.registry(), ...(() => { const r = docker.registry(); r.containers.push({ id: "bw", project: B, service: "worker", state: "running", health: "healthy" }); r.projects[B] = {}; return r; })() });
        docker.setControl(baseControl);
        assert.equal(run("exec", "worker", B).stdout, "ran\n");
        assert.deepEqual(docker.violations(), []);
      } finally {
        docker.restore();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}
