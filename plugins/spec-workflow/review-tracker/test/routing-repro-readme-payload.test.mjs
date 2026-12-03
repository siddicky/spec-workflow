import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pinRan } from "./routing-pins.mjs";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const routing = readme.split(/^## Routing\r?$/m)[1]?.split(/^## /m)[0] ?? "";

test("the Routing README discloses the task text sent for a build lane", (t) => {
  assert.match(
    routing,
    /\b(?:step[_ ]text|(?:plan )?step(?:'s)? (?:text|excerpt)|text of (?:the )?(?:plan )?step)\b/i,
    "the TypeSafe disclosure includes the plan-step text sent for executor and attester decisions",
  );
  assert.match(
    routing,
    /\b4,?000(?:[- ]character|\s+characters?)\b/i,
    "the disclosure gives the character limit for that text",
  );
  pinRan(t, "R:routing-repro-readme-payload");
});
