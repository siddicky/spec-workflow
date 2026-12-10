// A Verification command that runs a lint, format or type-check tool through a wrapper script whose path is a variable
// (`sh "$HOME/.spec-ralph/bin/as-php" ./vendor/bin/pint --test`) is a static check: exit 0 passes it, with no test count
// required. A wrapper that names a test runner, or nothing the parser knows, still counts as a test. A Verification bullet
// may also carry the check-kind tag the AC trace table takes, and the kind reaches the merge manifest's rows.
import assert from "node:assert/strict";
import test from "node:test";
import { checkResult } from "../bin/check-delta.mjs";
import { parsePlan, splitVerificationObligations } from "../server/impl.mjs";

const kindOf = (cmd, output = "") => checkResult({ cmd }, { exit: 0 }, { output }).check_kind;

test("a variable wrapper around a static tool is a static check that passes on exit 0", () => {
  const pint = checkResult({ cmd: 'sh "$HOME/.spec-ralph/bin/as-php" ./vendor/bin/pint --test' }, { exit: 0 }, { output: "  PASS   ........ 945 files\n" });
  assert.equal(pint.check_kind, "static_assertion");
  assert.equal(pint.acceptance_valid, true);
  const phpstan = checkResult({ cmd: 'sh "$HOME/.spec-ralph/bin/as-php" ./vendor/bin/phpstan analyse --no-progress --memory-limit=1G' }, { exit: 0 }, { output: " [OK] No errors\n" });
  assert.equal(phpstan.check_kind, "static_assertion");
  assert.equal(phpstan.acceptance_valid, true);
  assert.equal(kindOf('sh "$W" php ./vendor/bin/phpstan analyse'), "static_assertion", "past a pass-through interpreter");
  assert.equal(kindOf('bash "$W" npx eslint .'), "static_assertion");
  assert.equal(kindOf('sh "$W" env CI=1 tsc --noEmit'), "static_assertion");
});

test("a variable wrapper around a test runner or an unknown program still counts as a test", () => {
  for (const cmd of ['sh "$W" ./vendor/bin/phpunit', 'sh "$W" php artisan test', 'sh "$W" ./run-things', 'sh "$W"', 'sh "$W" "$TOOL" --test', 'sh "$W" npm run test'])
    assert.equal(kindOf(cmd), "behavioral_test", cmd);
  const silent = checkResult({ cmd: 'sh "$W" ./run-things' }, { exit: 0 }, { output: "done\n" });
  assert.equal(silent.acceptance_valid, false, "an unknown wrapped program with no test count still fails");
});

const plan = (bullets) => `
## Steps

1. Write the state.
   Files: \`state.mjs\`
   Depends on: none

## AC trace table

| AC | Delivering step | Verified by |
|---|---|---|
| AC-1 | 1 | [static_assertion] \`test -f state.mjs\` |

## Verification

${bullets}
`;

test("a Verification bullet's check-kind tag reaches the merge manifest", () => {
  const parsed = parsePlan(plan("- [static_assertion] `true lint`\n- `true plain`\n"), process.env.PATH, process.cwd());
  assert.deepEqual(parsed.verification, [{ cmd: "true lint", check_kind: "static_assertion" }, { cmd: "true plain" }]);
  assert.equal(parsed.verificationObligations[0].check_kind, "static_assertion");
  assert.equal(parsed.verificationObligations[1].check_kind, undefined);
  const s = { verification_obligations: [{ ...parsed.verificationObligations[0], state: "deferred", waiting_on: ["T-1"] }], tasks: [{ id: "T-1", status: "done" }], lanes: [{ id: "L-1", task_id: "T-1", status: "done", merged: false }] };
  const { activated } = splitVerificationObligations(s, [{ id: "L-1", task_id: "T-1" }]);
  assert.equal(activated[0]?.check_kind, "static_assertion");
});
