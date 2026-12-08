#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

// Pin declarations use node:test's direct test()/it() form with a literal name.
// Keep comments and quoted strings as single tokens so they cannot supply a fake declaration.
function tokens(source) {
  const ordinary = /\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|=>|[\w$]+|[^\s]/y;
  const regex = /\/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^\/\n\\\[])+\/[a-z]*/iy;
  const prefix = new Set(["(", "[", "{", "=", ",", ":", "?", "!", "=>", ";", "return", "&&", "||", ""]);
  const output = [];
  for (let offset = 0; offset < source.length;) {
    ordinary.lastIndex = offset;
    regex.lastIndex = offset;
    const token = (source[offset] === "/" && prefix.has(output.at(-1) ?? "") && regex.exec(source))
      || ordinary.exec(source);
    if (!token) { offset++; continue; }
    const chunk = token[0];
    if (chunk.trim() && !chunk.startsWith("//") && !chunk.startsWith("/*")) output.push(chunk);
    offset += chunk.length;
  }
  return output;
}

function argumentsOf(input, start) {
  const args = [[]];
  const stack = [];
  const closing = { "(": ")", "[": "]", "{": "}" };
  for (let i = start; i < input.length; i++) {
    const token = input[i];
    if (!stack.length && token === ")") return args;
    if (!stack.length && token === ",") { args.push([]); continue; }
    if (Object.hasOwn(closing, token)) stack.push(closing[token]);
    else if (token === stack.at(-1)) stack.pop();
    args.at(-1).push(token);
  }
  return [];
}

function hasBody(arg) {
  if (!arg?.length) return false;
  const bodyStart = arg.indexOf("=>");
  if (bodyStart !== -1) {
    const rest = arg.slice(bodyStart + 1);
    return rest.length > 0 && (rest[0] !== "{" || rest.length > 2);
  }
  if (arg[0] !== "function" && !(arg[0] === "async" && arg[1] === "function")) return false;
  const body = arg.indexOf("{", arg.indexOf(")"));
  return body !== -1 && arg.length - body > 2;
}

export function pinProblems(pins, sources) {
  const found = new Map(pins.map((pin) => [pin, []]));
  for (const source of sources) {
    const input = tokens(source);
    for (let i = 0; i < input.length - 3; i++) {
      if (!["test", "it"].includes(input[i]) || input[i - 1] === "." || input[i + 1] !== "(") continue;
      const title = input[i + 2];
      if (!["'", '"', "`"].includes(title[0])) continue;
      const pin = /^P-\d+\.\d+(?=\s|['"`])/.exec(title.slice(1))?.[0];
      if (!found.has(pin)) continue;
      const args = argumentsOf(input, i + 2);
      found.get(pin).push(args.length > 1 && hasBody(args.at(-1)));
    }
  }
  return [...found].flatMap(([pin, matches]) => matches.length === 1 && matches[0] ? [] : [`${pin} requires exactly one test with a non-empty function body`]);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { pins: { type: "string" } } });
  const pins = values.pins?.split(",").filter(Boolean) ?? [];
  if (!pins.length || !positionals.length) throw new Error("usage: pin-bodies.mjs --pins P-1.1,P-1.2 file...");
  const errors = pinProblems(pins, positionals.map((file) => fs.readFileSync(file, "utf8")));
  for (const problem of errors) console.error(problem);
  if (errors.length) process.exitCode = 1;
  else console.log(`pin-bodies: ${pins.length} of ${pins.length} pins have bodies`);
}
