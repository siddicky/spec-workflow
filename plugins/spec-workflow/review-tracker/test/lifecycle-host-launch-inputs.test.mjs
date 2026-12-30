import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runCheck } from "../bin/lane-iter.mjs";
import { launchIdentity } from "../server/check-identity.mjs";
import { reportLines } from "../server/test-lifecycle.mjs";
import { makeRepo, tmpRoot } from "./helpers/realign.mjs";

function fixture(t) {
  const root = tmpRoot("rt-launch-inputs-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = makeRepo(root, "repo", {
    recipe: "none",
    files: { "package.json": "{}\n" },
  });
  const identify = launchIdentity("merge");
  return {
    cwd,
    async run(cmd, n) {
      const log = path.join(root, `${n}.log`);
      return {
        cmd,
        ...await runCheck(cmd, {
          cwd, log, identify, pathEnv: "/no/tools", timeoutSec: 10,
        }),
      };
    },
  };
}

function repeatedCells(verification) {
  const row = reportLines({
    test_lifecycle: true,
    waves: [{ n: 1, merge: { verification } }],
  }).find((line) => line.startsWith("| merge |"));
  return row.split(" | ").slice(-2).map((cell) => cell.replace(/ \|$/, ""));
}

test("host repeat credit requires the effective environment", async (t) => {
  await t.test("inherited input changes the command's output", async (t) => {
    const { run } = fixture(t);
    const prior = process.env.TZ;
    t.after(() => {
      if (prior === undefined) delete process.env.TZ;
      else process.env.TZ = prior;
    });
    const cmd = 'printf "%s" "$TZ"';
    process.env.TZ = "UTC";
    const first = await run(cmd, 1);
    process.env.TZ = "America/Vancouver";
    const second = await run(cmd, 2);
    assert.deepEqual([first, second].map(({ exit }) => exit), [0, 0]);
    assert.deepEqual([first, second].map(({ log }) => fs.readFileSync(log, "utf8")),
      ["UTC", "America/Vancouver"]);
    assert.deepEqual(first.files, second.files);
    assert.deepEqual(repeatedCells([first, second]), ["0", "0 s"]);
  });

  await t.test("an unreadable tracked dependency makes the runs incomparable", async (t) => {
    const { cwd, run } = fixture(t);
    const manifest = path.join(cwd, "package.json");
    const readFileSync = fs.readFileSync;
    t.mock.method(fs, "readFileSync", (file, ...args) => {
      if (String(file) === manifest) {
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      }
      return readFileSync(file, ...args);
    });
    const rows = [await run("printf ok", 1), await run("printf ok", 2)];
    assert.deepEqual(rows.map(({ exit }) => exit), [0, 0]);
    assert.deepEqual(repeatedCells(rows), ["not recorded", "not recorded"]);
  });
});
