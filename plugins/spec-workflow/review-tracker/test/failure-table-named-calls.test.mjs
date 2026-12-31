import assert from "node:assert/strict";
import test from "node:test";
import { failureTableProblems } from "../server/failure-tables.mjs";

const section = "## Stakes\n- Moves money or ownership: yes\n\n## Failure tables\n\n";
const table = `| Case | Possible | Expected result | Pin or reason |
|---|---|---|---|
| lost | no | - | the operation is synchronous |
| late | no | - | requests expire before retry |
| repeated | no | - | only one attempt is allowed |
| after a switch | no | - | the provider cannot switch |`;
const call = "### Charge the card\n" + table;
const orphan = table.replace(/^\| late.*\n/m, "");
const none = "None: the work is one database transaction";

test("AC-2 each table must belong to one named outbound call", async (t) => {
  for (const control of [call, none]) {
    assert.deepEqual(failureTableProblems(section + control + "\n"), []);
  }
  for (const [name, body] of [
    ["unheaded table before a valid call", orphan + "\n\n" + call],
    ["unheaded table beside None", none + "\n\n" + orphan],
    ["call name is only a comment", "### <!-- add call name -->\n" + table],
    ["the same call name is formatted differently", call + "\n\n### **Charge the card**\n" + table],
    ["None has no reason on its declaration line", "None:\nVerification covers the local write."],
  ]) {
    await t.test(name, () => {
      assert.notDeepEqual(failureTableProblems(section + body + "\n"), []);
    });
  }
});
