#!/usr/bin/env node
import { parseArgs } from "node:util";
import { rotate } from "../src/rotate.mjs";
import { prune } from "../src/prune.mjs";
import { listRotated } from "../src/files.mjs";
import { LogError } from "../src/errors.mjs";

const USAGE = "usage: logrot rotate|list|prune <dir> <name> [--keep <n>] [--max-bytes <n>] [--dry-run]";

// Digits only: Number("") would be 0.
const number = (text) => (text === undefined ? undefined : /^[0-9]+$/.test(text) ? Number(text) : NaN);

const commands = {
  prune(dir, name, flags) {
    prune(dir, name, { keep: number(flags.keep), maxBytes: number(flags["max-bytes"]), dryRun: flags["dry-run"] === true }).removed.forEach((file) => console.log(file));
  },
  rotate(dir, name) {
    const target = rotate(dir, name, { now: Date.now() });
    if (target) console.log(target);
  },
  list(dir, name) {
    for (const { file } of listRotated(dir, name)) console.log(file);
  },
};

try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { keep: { type: "string" }, "max-bytes": { type: "string" }, "dry-run": { type: "boolean" } } });
  const [command, dir, name, ...rest] = positionals;
  if (!Object.hasOwn(commands, command ?? "") || !dir || !name || rest.length) throw new LogError("BAD_USAGE", USAGE);
  if (command !== "prune" && Object.keys(values).length) throw new LogError("BAD_USAGE", USAGE);
  commands[command](dir, name, values);
} catch (error) {
  if (!(error instanceof LogError) && !String(error.code).startsWith("ERR_PARSE_ARGS")) throw error;
  console.error(`logrot: ${error.message}`);
  process.exitCode = 2;
}
