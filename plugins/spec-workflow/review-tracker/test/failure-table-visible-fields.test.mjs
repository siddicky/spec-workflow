import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const section = "## Stakes\n- Moves money or ownership: yes\n\n## Failure tables\n\n";
const plan = (expected, pin, reason) => section + `### Charge the card
| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | yes | ${expected} | ${pin} |
| late | no | - | requests expire before retry |
| repeated | no | - | ${reason} |
| after a switch | no | - | the provider cannot switch |

## Pins
- P-2.1 checks the original charge
  no twin: example
`;

test("P-2.1 the plan must show the result, pin and reason", async (t) => {
  const result = "retry returns the original charge";
  const pin = "P-2.1";
  const reason = "only one attempt is allowed";
  assert.deepEqual(failureTableProblems(plan(result, pin, reason)), []);
  for (const [name, text, row] of [
    ["result is a comment", plan("<!-- TODO -->", pin, reason), "lost"],
    ["result is whitespace", plan("&nbsp;", pin, reason), "lost"],
    ["pin is in a comment", plan(result, "<!-- P-2.1 -->", reason), "lost"],
    ["pin is in the link destination", plan(result, "[test](P-2.1)", reason), "lost"],
    ["reason is a comment", plan(result, pin, "<!-- TODO -->"), "repeated"],
    ["reason is only a linked pin", plan(result, pin, "[P-2.1](#pins)"), "repeated"],
  ]) {
    await t.test(name, () => {
      assert.match(failureTableProblems(text).join("\n"), new RegExp("Charge the card.*\\b" + row + "\\b", "i"));
    });
  }
  for (const reasonText of ["<!-- TODO -->", "[P-2.1](#pins)"]) {
    await t.test("no-call reason " + reasonText, () => {
      assert.notDeepEqual(failureTableProblems(section + "None: " + reasonText + "\n"), []);
    });
  }
});
