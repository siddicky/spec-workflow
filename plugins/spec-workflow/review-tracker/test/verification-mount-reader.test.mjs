import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { deploymentStore } from "../server/orbstack.mjs";
import { installFakeDocker, makeRepo } from "./helpers/realign.mjs";

test("P-13.1 the configured service user can read the changed-file mount", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(process.cwd(), ".changed-mount-reader-")));
  const previousPath = process.env.PATH;
  t.after(() => {
    process.env.PATH = previousPath;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const uid = process.getuid() === 15000 ? 15001 : 15000;
  const gid = process.getgid() === 15000 ? 15001 : 15000;
  const repo = makeRepo(root, "repo", { recipe: "none" });
  const model = { services: {
    web: { build: { context: "." }, user: `${uid}:${gid}`, cap_drop: ["ALL"] },
  } };
  const dock = installFakeDocker(root, { model });
  const store = deploymentStore(path.join(root, "state"));
  const run = `i-${randomUUID()}`;
  const started = await store.start(run, { key: "merge:1", repos: [{ dir: repo }] }, {
    recipe: model, changed_files: { repo: ["scripts/x/check.sh", "src/a.ts"] },
  });
  try {
    const up = dock.calls().find((call) => call.sub === "up");
    const mount = up.mounts.web.find((item) => item.target === "/spec-ralph/changed-files.txt");
    assert.equal(mount.content, "scripts/x/check.sh\nsrc/a.ts\n");
    assert.equal(mount.read_only, true);
    // Apply the service user's POSIX access check to the actual bind source.
    const stat = fs.statSync(mount.source);
    const readBit = stat.uid === uid ? 0o400 : stat.gid === gid ? 0o040 : 0o004;
    assert.ok(stat.mode & readBit, `service ${uid}:${gid} cannot read its bind source`);
  } finally {
    await store.stop(run, started.deployment_id);
  }
});
