#!/usr/bin/env node
import { parseArgs } from "node:util";
import { rotate } from "../src/rotate.mjs";
import { listRotated } from "../src/files.mjs";
import { LogError } from "../src/errors.mjs";

const USAGE = "usage: logrot rotate|list <dir> <name>";

const commands = {
  rotate(dir, name) {
    const target = rotate(dir, name, { now: Date.now() });
    if (target) console.log(target);
  },
  list(dir, name) {
    for (const { file } of listRotated(dir, name)) console.log(file);
  },
};

try {
  const { positionals } = parseArgs({ allowPositionals: true, options: {} });
  const [command, dir, name, ...rest] = positionals;
  if (!Object.hasOwn(commands, command ?? "") || !dir || !name || rest.length) throw new LogError("BAD_USAGE", USAGE);
  commands[command](dir, name);
} catch (error) {
  if (!(error instanceof LogError) && !String(error.code).startsWith("ERR_PARSE_ARGS")) throw error;
  console.error(`logrot: ${error.message}`);
  process.exitCode = 2;
}
