import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { pinRan } from "./routing-pins.mjs";

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const routing = readme.split(/^## Routing\r?$/m)[1]?.split(/^## /m)[0] ?? "";

test("the Routing README explains the minimum-tier exception for a live fallback", (t) => {
  const fallbackGuidance = routing.split(/\n(?=- )/).find((part) => /falls? back|fallback/i.test(part)) ?? "";
  assert.match(
    fallbackGuidance,
    /\b(?:minimum (?:routed )?tier|tier floor)\b/i,
    "fallback guidance says an earlier defect can require a minimum routed tier",
  );
  assert.match(fallbackGuidance, /\battest(?:er|ation)s?\b/i, "fallback guidance covers live attestations");
  assert.match(fallbackGuidance, /\bplan[- ]review\b/i, "fallback guidance covers live plan reviews");
  pinRan(t, "R:routing-repro-readme-fallback");
});
