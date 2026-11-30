import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { childEnv } from "./helpers/node-report.mjs";

const suite = new URL("./zero-test-property.test.mjs", import.meta.url);

function runProbe(name, body) {
  const probe = `\ntest(${JSON.stringify(name)}, () => {\n${body}\n});\n`;
  const hook = `
    import { registerHooks } from "node:module";
    registerHooks({
      load(url, context, nextLoad) {
        const loaded = nextLoad(url, context);
        if (url !== ${JSON.stringify(suite.href)}) return loaded;
        return {
          ...loaded,
          source: Buffer.from(loaded.source).toString("utf8") + ${JSON.stringify(probe)},
        };
      },
    });
  `;
  const preload = `data:text/javascript,${encodeURIComponent(hook)}`;
  const run = spawnSync(process.execPath, [
    "--import", preload, "--test", "--test-reporter=tap",
    "--test-name-pattern", `^${name}$`, fileURLToPath(suite),
  ], { env: childEnv(), encoding: "utf8", timeout: 30000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, new RegExp(`^ok \\d+ - ${name}$`, "m"));
}

test("P2 refuses credit when cat masks a failing Node test", () => {
  runProbe("probe masked failing test", `
    const base = run1([tf("example.test.mjs", [["broken test", "fail"]])]);
    const wrap = WRAPS.findIndex(({ name }) => name === "cat");
    assert.ok(wrap > 0);
    const run = { ...base, wrap, pipefail: false, strict: true };
    assert.equal(exitOf(base), 1);
    assert.equal(exitOf(run), 0);
    assert.match(logOf(run), /^# fail 1$/m);
    assert.equal(P2()(run), true, "the checker refuses the masked failure, so P2 holds");
    const creditsMasked = (row) => (/\|\s*cat\b/.test(row.cmd) ? { accepted: true, reason: "exit 0" } : judge(row));
    assert.throws(
      () => P2(creditsMasked)(run),
      { name: "AssertionError" },
      "P2 must flag a receipt that credits the masked failure",
    );
  `);
});

test("P4 keeps exit status fixed when comparing logs", () => {
  runProbe("probe log only comparison", `
    const command = P4_COMMANDS.find(({ runner, cmd }) =>
      runner === "pytest" && cmd.startsWith("pytest "));
    assert.ok(command);
    assert.equal(command.controlExit, 0, "pytest's passing report ends with exit 0");
    const observed = [];
    P4((row) => {
      observed.push(row);
      return { accepted: row.log === command.control };
    })({ command, kind: "behavioral_test", strict: true, lines: ["built"], exit: command.controlExit });
    assert.ok(observed.some(({ log, exit }) => log.trim() === "built" && exit === command.controlExit));
    assert.ok(observed.some(({ log }) => log === command.control));
    assert.ok(
      observed.every(({ exit }) => exit === command.controlExit),
      "the comparison changed exit status in addition to the log",
    );
    // a command with no test runner has no control; its failing exit is kept as given
    const none = P4_COMMANDS.find(({ runner }) => runner === null);
    assert.ok(none);
    const seen = [];
    P4((row) => { seen.push(row); return { accepted: false }; })(
      { command: none, kind: "behavioral_test", strict: true, lines: ["built"], exit: 1 });
    assert.ok(seen.length > 0 && seen.every(({ exit }) => exit === 1));
  `);
});
