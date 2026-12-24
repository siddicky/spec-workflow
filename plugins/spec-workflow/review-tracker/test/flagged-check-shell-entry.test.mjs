import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRunsFile } from "../bin/check-delta.mjs";

const cases = [
  ["Fish startup command", "fish -C true -c 'node test/t.test.mjs'"],
  ["Fish long startup option", "fish --init-command true -c 'node test/t.test.mjs'"],
  ["Fish debug option", "fish -d warning -c 'node test/t.test.mjs'"],
  ["Fish long command option", "fish --command='node test/t.test.mjs'"],
  ["env splits the shell argv", `env -S 'sh -c "node test/t.test.mjs"'`],
  ["env long split-string option", `env --split-string='sh -c "node test/t.test.mjs"'`],
  ["repo executable named echo", "./scripts/echo sh -c 'node test/t.test.mjs'"],
  ["repo executable named printf", "./scripts/printf sh -c 'node test/t.test.mjs'"],
  ["local function named echo", `echo() { "$@"; }; echo sh -c 'cd test && node t.test.mjs'`],
  ["stored script passed to a shell", `RUN='node --test ./t.test.mjs'; cd test && sh -c "$RUN"`],
  ["stored script passed to eval", `RUN='node --test ./t.test.mjs'; cd test && eval "$RUN"`],
  ["stored script exported to a shell", `RUN='node --test ./t.test.mjs' sh -c 'cd test && eval "$RUN"'`],
  ["loop word passed to eval", `for run in 'node --test ./t.test.mjs'; do (cd test && eval "$run"); done`],
];

for (const [title, cmd] of cases) {
  test(title, () => assert.equal(commandRunsFile(cmd, "test/t.test.mjs"), true, cmd));
}
