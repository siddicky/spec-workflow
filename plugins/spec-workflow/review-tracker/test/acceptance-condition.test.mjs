import assert from "node:assert/strict";
import test from "node:test";
import { parsePlan } from "../server/impl.mjs";

const plan = `
## Steps

1. Write the state.
   Files: \`state.mjs\`
   Depends on: none
2. Render its status.
   Files: \`view.mjs\`
   Depends on: step 1

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] \`test -f state.mjs\` |
| AC-2 | 2 | [static_assertion] \`test -f view.mjs\` |
`;
const withFields = plan.replace("Write the state.", `Write the state.
   Acceptance condition: publication never exposes stale state
   Falsifying example: a failed rename exposes the new status
   Failure invariant: a published status has a complete result
   Failure sweep: \`node --test writes.test.mjs\``).replace("Render its status.", `Render its status.
   Acceptance condition: display the current result
   Falsifying example: the earlier result is displayed`);
const parse = (text) => parsePlan(text, process.env.PATH, process.cwd());

test("the plan keeps acceptance conditions and sweep commands beside task dependencies", () => {
  const { tasks, warnings } = parse(withFields);
  assert.deepEqual(tasks[0].acceptance, {
    acceptance_condition: "publication never exposes stale state",
    falsifying_example: "a failed rename exposes the new status",
    failure_invariant: "a published status has a complete result",
    failure_sweep: "`node --test writes.test.mjs`",
  });
  assert.deepEqual(tasks[1].depends_on, ["T-1"]);
  assert.ok(!warnings.some((warning) => warning.includes("Failure sweep")));
  assert.ok(parse(withFields.replace("Failure sweep:", "Other test:")).warnings.some((warning) => warning.includes("Failure sweep")));
  assert.equal(parse(plan).tasks[0].acceptance, undefined);
});
