import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { installVmapDocker } from "./helpers/verification-map-fixture.mjs";

const FAKE = path.join(import.meta.dirname, "fixtures", "fake-docker-vmap", "docker");
// The subcommands the fake implements, read from the fake itself so a new one cannot escape this table.
const implemented = JSON.parse(/const COMPOSE_SUBS = (\[[^\]]*\]);/.exec(fs.readFileSync(FAKE, "utf8"))[1]);

// `config` and `up` may name a project that does not exist yet, so they are the only two that are not no-ops there.
const NOOP = ["ps", "logs", "down", "exec", "rm", "stop", "kill", "cp", "pause", "unpause", "start"];
const EXTRA = { exec: ["-T", "web", "true"], cp: ["web:/a", "/tmp/b"] };

test("every compose subcommand the fake implements: unknown project is a no-op (config/up may create it)", () => {
  assert.deepEqual([...implemented].sort(), [...NOOP, "config", "up"].sort());
  const root = fs.mkdtempSync(path.join(process.cwd(), ".vmap-unknown-table-"));
  try {
    const other = `specwf-${"4".repeat(32)}`;
    const everySub = Object.fromEntries(implemented.map((sub) => [sub, { status: 9, stderr: "configured failure\n" }]));
    const docker = installVmapDocker(root, {
      logs: { [other]: "another project's log\n" },
      fail: everySub,
      exec: [{ when: "web", stdout: "configured exec output\n", status: 5 }],
      unhealthy: ["web"],
    });
    const run = (...a) => spawnSync(process.execPath, [docker.bin, "compose", "--project-directory", root, ...a], { encoding: "utf8" });
    try {
      // a known, running project with its own configured output must not leak into the unknown one
      docker.setRegistry({
        containers: [{ id: "c1", name: `${other}-web-1`, project: other, service: "web", state: "running", health: "healthy", image: `sha256:${crypto.createHash("sha256").update("web").digest("hex")}`, labels: { "com.docker.compose.project": other } }],
        projects: { [other]: {} },
      });
      const registry = path.join(docker.dir, "registry.json");
      const seeded = fs.readFileSync(registry, "utf8");
      const unknown = `specwf-${"5".repeat(32)}`;
      for (const sub of NOOP) {
        const before = docker.calls().length;
        const r = run("-p", unknown, sub, ...(EXTRA[sub] ?? []));
        assert.equal(r.status, 0, `${sub}: ${r.stderr}`);
        assert.equal(r.stderr, "", sub);
        assert.equal(r.stdout, sub === "ps" ? "[]" : "", sub);
        assert.equal(fs.readFileSync(registry, "utf8"), seeded, `${sub} changed the registry`);
        assert.deepEqual(fs.readdirSync(docker.dir).sort(), ["calls.jsonl", "control.json", "docker", "registry.json"], `${sub} created a file`);
        const calls = docker.calls();
        assert.equal(calls.length, before + 1, `${sub} must be recorded once`);
        assert.deepEqual([calls.at(-1).sub, calls.at(-1).project, calls.at(-1).status], [sub, unknown, 0]);
      }
      // config and up are the two that apply to a project that does not exist yet (controls apply to them)
      assert.equal(run("-p", unknown, "config").status, 9);
      assert.equal(fs.readFileSync(registry, "utf8"), seeded);
      docker.setControl({});
      assert.equal(run("-p", unknown, "config").status, 0);
      const up = run("-p", unknown, "up");
      assert.equal(up.status, 0, up.stderr);
      assert.ok(docker.registry().containers.some((c) => c.project === unknown));
      // once down, the project is unknown again: no-ops, no registry change, no configured output
      assert.equal(run("-p", unknown, "down").status, 0);
      const afterDown = fs.readFileSync(registry, "utf8");
      docker.setControl({ logs: "must not print\n", fail: { ps: { status: 3 } } });
      const logs = run("-p", unknown, "logs");
      const ps = run("-p", unknown, "ps");
      assert.deepEqual([logs.status, logs.stdout, ps.status, ps.stdout], [0, "", 0, "[]"]);
      assert.equal(fs.readFileSync(registry, "utf8"), afterDown);
    } finally {
      docker.restore();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
