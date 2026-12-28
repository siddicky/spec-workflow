#!/usr/bin/env node
import { parseArgs } from "node:util";
import { rotate } from "../src/rotate.mjs";
import { prune } from "../src/prune.mjs";
import { listRotated } from "../src/files.mjs";
import { LogError } from "../src/errors.mjs";

const USAGE = "usage: logrot rotate|list <dir> <name>\n       logrot prune <dir> <name> [--keep <n>] [--max-bytes <n>] [--dry-run]";

function whole(flag, text) {
  if (text === undefined) return undefined;
  if (!/^\d+$/.test(text)) throw new LogError("BAD_OPTION", `${flag} takes a whole number`);
  return Number(text);
}

const commands = {
  rotate(dir, name) {
    const target = rotate(dir, name, { now: Date.now() });
    if (target) console.log(target);
  },
  list(dir, name) {
    for (const { file } of listRotated(dir, name)) console.log(file);
  },
  prune(dir, name, options) {
    const { removed } = prune(dir, name, { keep: whole("--keep", options.keep), maxBytes: whole("--max-bytes", options["max-bytes"]), dryRun: options["dry-run"] });
    for (const file of removed) console.log(file);
  },
};

try {
  const wantsPrune = process.argv[2] === "prune";
  const options = wantsPrune ? { keep: { type: "string" }, "max-bytes": { type: "string" }, "dry-run": { type: "boolean" } } : {};
  const { positionals, values } = parseArgs({ allowPositionals: true, options });
  const [command, dir, name, ...rest] = positionals;
  if (!Object.hasOwn(commands, command ?? "") || !dir || !name || rest.length) throw new LogError("BAD_USAGE", USAGE);
  commands[command](dir, name, values);
} catch (error) {
  if (!(error instanceof LogError) && !String(error.code).startsWith("ERR_PARSE_ARGS")) throw error;
  console.error(`logrot: ${error.message}`);
  process.exitCode = 2;
}
