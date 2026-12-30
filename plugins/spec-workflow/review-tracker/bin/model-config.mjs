#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolveModelConfig } from "../server/model-config.mjs";

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { model: { type: "string" }, effort: { type: "string" } },
  });
  const [stage, provider] = positionals;
  if (positionals.length < 1 || positionals.length > 2) {
    throw new Error("usage: model-config.mjs <stage> [provider] [--model ID] [--effort LEVEL]");
  }
  if (positionals.length === 1 && !["visual", "light", "health", "decider"].includes(stage)) {
    throw new Error("usage: model-config.mjs <stage> <provider> [--model ID] [--effort LEVEL]");
  }
  console.log(JSON.stringify(resolveModelConfig(stage, provider, values)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
