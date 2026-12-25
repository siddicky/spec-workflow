import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planTwinProblems } from '../server/impl.mjs';

function fixture(lines) {
  return [
    '## Steps', '', '1. **Check the answer.** Files: `a.test.mjs`.', '   Depends on: none',
    '', '## AC trace table', '', '| AC | Delivering step | Verified by |', '|---|---|---|',
    '| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |',
    '', '## Pins', '', ...lines,
  ].join('\n');
}

test('P-1.2 a reused pin ID with wrapped behaviour needs its own declaration', async (t) => {
  const cases = [
    ['missing', '- P-1.1', []],
    ['empty', '- **P-1.1**', ['  Wrong answer:']],
  ];
  for (const [label, repeated, declaration] of cases) {
    await t.test(label, () => {
      const doc = fixture([
        '- P-1.1 returns 4 for zero', '  Wrong answer: returns 5',
        repeated, '  returns 6 for nonzero input', ...declaration,
      ]);
      const diagnostics = planTwinProblems(doc);
      assert.equal(diagnostics.length, 1);
      assert.match(diagnostics[0], /^P-1\.1:/);
    });
  }
});
