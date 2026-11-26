import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runEnvironmentPreflight } from "../server/env-preflight.mjs";
import { installFakeDocker, makeRepo, tmpRoot } from "./helpers/realign.mjs";

for (const [name, fail] of [
  ["after a good start", { down: { status: 1, stderr: "down failed\n" } }],
  ["after a failed start", { up: { status: 1, stderr: "up failed\n" }, down: { status: 1, stderr: "down failed\n" } }],
]) {
  test(`a failed cleanup keeps the Compose state and is reported ${name}`, async (t) => {
    const root = tmpRoot("rt-preflight-cleanup-failure-");
    const originalPath = process.env.PATH;
    t.after(() => {
      process.env.PATH = originalPath;
      fs.rmSync(root, { recursive: true, force: true });
    });
    const stateDir = path.join(root, "state");
    const repo = makeRepo(root, "repo", { stateDir });
    installFakeDocker(root, { fail });
    const result = await runEnvironmentPreflight({ repos: { repo }, pathEnv: process.env.PATH, stateDir });
    assert.equal(result.ok, false);
    const start = result.environment.find(({ kind, item }) => kind === "deployment" && item === "start");
    if (fail.up) {
      assert.equal(start?.ok, false);
      assert.match(start.detail, /up failed/);
    } else {
      assert.equal(start?.ok, true);
    }
    const stop = result.environment.find(({ kind, item }) => kind === "deployment" && item === "stop");
    assert.equal(stop?.ok, false);
    const kept = /kept in (\S+)/.exec(stop.detail)?.[1];
    assert.ok(kept && fs.existsSync(path.join(kept, "orbstack")), `state kept: ${stop.detail}`);
    // the retry path still has the project directory
    const run = fs.readdirSync(path.join(kept, "orbstack"))[0];
    const id = fs.readdirSync(path.join(kept, "orbstack", run))[0];
    assert.ok(fs.existsSync(path.join(kept, "orbstack", run, id, "compose.json")));
    assert.ok(fs.existsSync(path.join(kept, "orbstack", run, id, "source")));
    fs.rmSync(path.dirname(kept), { recursive: true, force: true }); // the preflight's temporary directory
  });
}
