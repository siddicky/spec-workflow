import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePlan, planTwinProblems } from '../server/impl.mjs';
import { pinLines } from '../server/contract.mjs';

function fixture(lines) {
  return [
    '## Steps', '', '1. **Check the answer.** Files: `a.test.mjs`.', '   Depends on: none',
    '', '## AC trace table', '', '| AC | Delivering step | Verified by |', '|---|---|---|',
    '| AC-1 | 1 | [behavioral_test] `node --test a.test.mjs` |',
    '', '## Pins', '', ...lines,
  ].join('\n');
}

test('P-1.2 Markdown structure cannot fill an empty twin declaration', async (t) => {
  const cases = [
    ['sibling bullet body', ['  - Wrong answer:', '  -', '    Follow-up note for reviewers']],
    ['heading', ['  no twin:', '  ### Review notes']],
    ['Setext underline', ['  Wrong answer:', '  ---']],
  ];
  for (const [label, lines] of cases) {
    await t.test(label, () => {
      const doc = fixture(['- P-1.1 [AC-1.E1] returns 4', ...lines]);
      assert.match(planTwinProblems(doc).join('\n'), /^P-1\.1:.*empty/);
      const parsed = parsePlan(doc, process.env.PATH, process.cwd());
      for (const [pin] of [pinLines(doc), parsed.acs[0].pins]) {
        assert.equal(pin.wrong_answer, undefined);
        assert.equal(pin.no_twin, undefined);
      }
    });
  }
});
