import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planTwinProblems } from '../server/impl.mjs';

function fixture(lines, check) {
  return [
    '## Steps', '', '1. **Check the answer.** Files: `a.test.mjs`.', '   Depends on: none',
    '', '## AC trace table', '', '| AC | Delivering step | Verified by |', '|---|---|---|',
    `| AC-1 | 1 | ${check} |`,
    '', '## Pins', '', ...lines,
  ].join('\n');
}

test('P-1.2 a later runner example cannot replace the written check', async (t) => {
  const cases = [
    ["`printf 'Checking answer: ' && go test ./...`", 'go test with a log prefix'],
    ['run `./scripts/check.test.mjs`', 'direct executable wrapper'],
  ];
  for (const [written, label] of cases) {
    await t.test(label, () => {
      const check = '[behavioral_test] ' + written + ' (example: `node --test a.test.mjs`)';
      const doc = fixture(['- P-1.1 returns 4', '  Wrong answer: returns 5'], check);
      const diagnostics = planTwinProblems(doc);
      assert.equal(diagnostics.length, 1);
      assert.match(diagnostics[0], /^P-1\.1:.*no twin:/);
    });
  }
});
