import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const scenario = fileURLToPath(new URL("./build-loop-e2e.test.mjs", import.meta.url));
const server = new URL("../server/review-tracker.mjs", import.meta.url).href;
const moduleUrl = (source) => `data:text/javascript,${encodeURIComponent(source)}`;
const recordTools = ["record_lane_iteration", "record_lane_attest", "record_wave_gate"];

const tracedServer = moduleUrl(`
  import { tools } from ${JSON.stringify(server)};
  export * from ${JSON.stringify(server)};
  let hint;
  const status = tools.impl_status.run;
  tools.impl_status.run = async function (...args) {
    const result = await status.apply(this, args);
    hint = result.next[0];
    return result;
  };
  for (const name of ${JSON.stringify(recordTools)}) {
    const record = tools[name].run;
    tools[name].run = function (args) {
      console.log("RT_NEXT_TRACE " + JSON.stringify({ name, hint, lane: args.lane_id }));
      hint = undefined;
      return record.call(this, args);
    };
  }
`);

const preload = moduleUrl(`
  import { registerHooks } from "node:module";
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (resolved.url !== ${JSON.stringify(server)} ||
          context.parentURL === ${JSON.stringify(tracedServer)}) return resolved;
      return { url: ${JSON.stringify(tracedServer)}, shortCircuit: true };
    },
  });
`);

test("P-10.1 the integrated scenario takes each record call from the status hint", () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = spawnSync(process.execPath, [
    "--import", preload, "--test", "--test-isolation=none", "--test-reporter=tap", scenario,
  ], { encoding: "utf8", env });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);

  const calls = [...run.stdout.matchAll(/^(?:# )?RT_NEXT_TRACE (.+)$/gm)]
    .map((match) => JSON.parse(match[1]));
  for (const name of recordTools) {
    assert.ok(calls.some((call) => call.name === name), `scenario must exercise ${name}`);
  }
  for (const { name, hint, lane } of calls) {
    if (name === "record_wave_gate") {
      assert.match(hint ?? "", /\brecord_wave_gate\b/, `${name} followed ${JSON.stringify(hint)}`);
    } else {
      const offeredCall = hint?.split(/\s+/).slice(0, 2).join(" ");
      assert.equal(offeredCall, `${name} ${lane}`, `${name} followed ${JSON.stringify(hint)}`);
    }
  }
});
