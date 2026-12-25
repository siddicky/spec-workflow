import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePlan } from '../server/impl.mjs';
import { pinLines } from '../server/contract.mjs';

function fixture(lines) {
  return [
    '## Steps', '', '1. **Check the answer.** Files: `a.test.mjs`.', '   Depends on: none',
    '', '## AC trace table', '', '| AC | Delivering step | Verified by |', '|---|---|---|',
    '| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |',
    '', '## Pins', '', ...lines,
  ].join('\n');
}

test('P-1.1 Markdown emphasis is removed from the normalized twin value', async (t) => {
  const cases = [
    ['answer', ['  Wrong answer: returns **5**'], { wrong_answer: 'returns 5' }],
    ['continued answer', ['  Wrong answer: returns', '  **5** for the same input'],
      { wrong_answer: 'returns 5 for the same input' }],
    ['reason', ['  no twin: absence, **nothing runs**'], { no_twin: 'absence, nothing runs' }],
  ];
  for (const [label, lines, fields] of cases) {
    await t.test(label, () => {
      const doc = fixture(['- P-1.1 [AC-3.E1] returns 4', ...lines]);
      const parsed = parsePlan(doc, process.env.PATH, process.cwd());
      const expected = [{ id: 'P-1.1', text: '[AC-3.E1] returns 4', ...fields }];
      assert.deepEqual(pinLines(doc), expected);
      assert.deepEqual(parsed.acs[0].pins, expected);
    });
  }
});
