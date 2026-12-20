import assert from "node:assert/strict";
import { test } from "node:test";
import { checkResult } from "../bin/check-delta.mjs";
import { parsePlan } from "../server/impl.mjs";
import { obligationStatuses } from "../server/obligations.mjs";
import { contractPlanText } from "./helpers/contract-fixture.mjs";

test("each accepted check of an oracle AC must meet the oracle requirements", async (t) => {
  const ac = "AC-4";
  const head = "h2";
  const digest = "d1";
  const first = "test/oracle/price.oracle.mjs";
  const second = "test/oracle/boundary.oracle.mjs";
  const cmd = `node ${first}`;
  const files = ["src/ref/price.mjs", first, second];
  const quotedFiles = files.map((file) => `\`${file}\``).join(", ");
  const parsed = parsePlan(contractPlanText({
    steps: [{ n: 2, files }, { n: 3, depends: [2], files: ["src/price.mjs"] }],
    acs: [cmd, `node ${second}`].map((command) => ({
      ac, step: 3, cmd: command, tag: "[static_assertion]",
    })),
    extra: `## Reference oracles\n\n- AC-4: reference step 2; files ${quotedFiles}; corpus \`test/oracle/corpus/price/\`; min cases 200; interface price(order)\n`,
  }), process.env.PATH, process.cwd());

  if (parsed.problems.length) {
    assert.match(parsed.problems.join("\n"), /AC-4.*(?:command|trace row)/i);
    return;
  }

  const checks = parsed.tasks.find((task) => task.id === "T-3").local_checks;
  assert.equal(checks.length, 2);
  const qualified = {
    ac, cmd, exit: 0, acceptance_valid: true,
    oracle: {
      ac, head, oracle_digest: digest, pass: true,
      cases: 200, seed: "42", corpus_files: 2, corpus_replayed: 2,
    },
  };

  const outputs = {
    "missing holds line": "REFERENCE AC-4: cases=200 seed=42 corpus=2\n",
    "too few cases": "REFERENCE AC-4: cases=5 seed=42 corpus=2\nREFERENCE AC-4: holds\n",
  };
  for (const [name, output] of Object.entries(outputs)) {
    await t.test(name, () => {
      const check = checks[1];
      const secondRow = { ...check, ...checkResult(check, { exit: 0 }, { output, revision: head }) };
      const [status] = obligationStatuses({
        obligations: [{
          id: "AC-4.E1", acceptance_criterion: ac, verify: "machine", oracle: ac,
          checker: checks.map((entry) => entry.cmd), dependency_set: ["src/price.mjs"],
        }],
        currentHead: head,
        oracles: { [ac]: { frozen: true, digest, cmd } },
        merges: [{ wave: 2, head_sha: head, rows: [qualified, secondRow] }],
      });
      assert.notEqual(status.status, "satisfied");
      assert.equal(Object.hasOwn(status, "evidence_method"), false);
    });
  }
});
