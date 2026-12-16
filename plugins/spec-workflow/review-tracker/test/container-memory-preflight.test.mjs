// The environment preflight notes the OrbStack VM's container memory and stale Encore test databases (4K build
// i-b4fa6e0a: ~23 sqldb-*-test containers left as-spec-mysql short of memory and it was OOM-killed). Informational only.
import assert from "node:assert/strict";
import test from "node:test";
import { containerMemoryItem, parseMemBytes } from "../server/env-preflight.mjs";

const GiB = 1024 ** 3;
const fake = (total, statsLines) => {
  const calls = [];
  return { calls, run: (args) => {
    calls.push(args.join(" "));
    if (args[0] === "info") return total === null ? { status: 1, stdout: "" } : { status: 0, stdout: `${total}\n` };
    if (args[0] === "stats") return { status: 0, stdout: statsLines.join("\n") + "\n" };
    return { status: 1, stdout: "" };
  } };
};

test("stale Encore test databases and short memory become a warning; the item is always ok and nothing is removed", () => {
  const stale = Array.from({ length: 23 }, (_, i) => `sqldb-svc${i}-test|600MiB / 15.6GiB`);
  const { run, calls } = fake(16 * GiB, ["as-spec-mysql|1.4GiB / 15.6GiB", ...stale]);
  const item = containerMemoryItem(run);
  assert.equal(item.ok, true);
  assert.equal(item.kind, "host");
  assert.match(item.detail, /docker VM 16\.0 GiB; 24 running container\(s\)/);
  assert.match(item.detail, /23 Encore sqldb-\*-test container\(s\)/);
  assert.match(item.warning, /Less than 4 GiB is free/);
  assert.match(item.warning, /Stop stale Encore test databases/);
  assert.ok(calls.every((c) => /^(info|stats) /.test(c)), "only read-only docker calls");
});

test("plenty of memory and no stale databases: no warning; docker that cannot answer: no item", () => {
  const ok = containerMemoryItem(fake(16 * GiB, ["as-spec-mysql|1.4GiB / 15.6GiB"]).run);
  assert.equal(ok.ok, true);
  assert.equal(ok.warning, undefined);
  assert.match(ok.detail, /0 Encore sqldb-\*-test/);
  assert.equal(containerMemoryItem(fake(null, []).run), null);
  assert.equal(parseMemBytes("1.5GiB"), 1.5 * GiB);
  assert.equal(parseMemBytes("512MB"), 512e6);
  assert.equal(parseMemBytes("--"), null);
});
