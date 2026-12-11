import assert from "node:assert/strict";
import { test } from "node:test";
import { staticReceipt } from "../bin/check-delta.mjs";

const E_5CCCD496 = ["sh", "-c", "cd /app;f=$(sed -n '/export async function findMemberThreadCore/,/^}/p' messaging/member-start.ts);u=$(printf '%s' \"$f\" | grep -c 'viewPricesFor(deps, \\[req.userId\\])');g=$(printf '%s' \"$f\" | grep -ciE 'role|isFan|fanSide');echo \"find price reads by target id: $u; caller-role gates: $g\""];

test("P-1.1 the E-5cccd496 receipt argv is static", () => {
  assert.equal(staticReceipt(E_5CCCD496), true);
});

test("P-1.2 test runs are not static", () => {
  for (const argv of [
    ["encore", "test", "messaging/member-thread-ppm-price.test.ts"],
    ["node", "--test", "a.test.mjs"],
    ["sh", "-c", "cd /app && npx vitest run src/a.test.ts"],
    ["sh", "-c", "npx vitest run a.test.ts | grep -c passed"],
  ]) assert.equal(staticReceipt(argv), false, JSON.stringify(argv));
});

test("P-1.3 requests and SQL are not static", () => {
  for (const argv of [
    ["curl", "-s", "http://localhost:4000/messaging/member/with/7"],
    ["sh", "-c", "wget -qO- http://localhost:4000/x"],
    ["sh", "-c", "psql -U app -c 'select 1'"],
    ["mysql", "-e", "select 1"],
  ]) assert.equal(staticReceipt(argv), false, JSON.stringify(argv));
});

test("P-1.4 an unreadable script, an empty or missing argv and a shell without a script are not static", () => {
  for (const argv of [["sh", "-c", "echo $("], [], null, ["sh", "-c"]]) {
    assert.equal(staticReceipt(argv), false, JSON.stringify(argv));
  }
});

test("P-1.5 inspect-only commands are static", () => {
  for (const argv of [
    ["grep", "-c", "role", "a.ts"],
    ["sh", "-c", "cat a.ts | wc -l"],
    ["sh", "-c", "n=$(grep -c x a.ts); echo \"n: $n\""],
  ]) assert.equal(staticReceipt(argv), true, JSON.stringify(argv));
});

test("a runner inside a substitution, a program named by a variable and a shell running a file are not static", () => {
  for (const argv of [
    ["sh", "-c", "n=$(npx vitest run a.test.ts); echo $n"],
    ["bash", "-c", "echo $(curl -s http://localhost/x)"],
    ["sh", "-c", "$CMD a.ts"],
    ["sh", "check.sh"],
    ["sh", "check.sh", "-c", "cat a.ts"],
    ["zsh", "-c", "cat a.ts; node b.js"],
    ["grep", 1, "a.ts"],
  ]) assert.equal(staticReceipt(argv), false, JSON.stringify(argv));
});

test("shell options that take an argument do not hide the -c script", () => {
  for (const argv of [
    ["bash", "-o", "pipefail", "-c", "cat a.ts | wc -l"],
    ["bash", "-euo", "pipefail", "-c", "grep -c x a.ts | head -1"],
    ["bash", "+O", "extglob", "-ec", "cat a.ts"],
    ["bash", "--norc", "--rcfile", "x.rc", "-c", "cat a.ts"],
  ]) assert.equal(staticReceipt(argv), true, JSON.stringify(argv));
  for (const argv of [
    ["bash", "-o", "pipefail", "-c", "npx vitest run a.test.ts | grep -c passed"],
    ["bash", "-o", "pipefail", "-c", "node b.js | wc -l"],
    ["bash", "-o", "pipefail", "check.sh"],
    ["bash", "-o"],
  ]) assert.equal(staticReceipt(argv), false, JSON.stringify(argv));
});
