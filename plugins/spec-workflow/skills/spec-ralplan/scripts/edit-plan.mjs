// Usage: node edit-plan.mjs <plan path> < edit-batch.json
import crypto from "node:crypto";
import fs from "node:fs";
import { withFileLock } from "../../../review-tracker/server/workspace.mjs";

const hash = (text) => crypto.createHash("sha256").update(text).digest("hex");

function applyEdits(file, { snapshot, edits }) {
  if (!/^[a-f0-9]{64}$/.test(snapshot ?? "") || !Array.isArray(edits) || !edits.length)
    throw new Error("supply the inspected plan's SHA-256 snapshot and a nonempty edits array");
  const original = fs.readFileSync(file, "utf8");
  const headings = [];
  let fence;
  for (const line of original.matchAll(/^[^\r\n]+/gm)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line[0]);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
    } else if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
      fence = marker[1];
    } else if (/^#{1,6} .+/.test(line[0])) {
      headings.push(line);
    }
  }
  if (hash(original) !== snapshot) throw new Error(`plan revision changed to ${hash(original)}; reread before editing`);

  const matches = edits.map(({ heading, before, after }, index) => {
    if (typeof heading !== "string" || typeof before !== "string" || !before || typeof after !== "string")
      throw new Error(`edit ${index + 1} requires heading, nonempty before, and after strings`);
    const sections = headings.filter((match) => match[0] === heading);
    if (sections.length !== 1) throw new Error(`edit ${index + 1}: heading ${JSON.stringify(heading)} matches ${sections.length} sections`);
    const [section] = sections;
    const level = section[0].indexOf(" ");
    const next = headings.find((match) => match.index > section.index && match[0].indexOf(" ") <= level);
    const body = original.slice(section.index, next?.index);
    const offset = body.indexOf(before);
    if (offset < 0 || body.indexOf(before, offset + 1) >= 0)
      throw new Error(`edit ${index + 1}: expected exactly one anchor in current section\n${body}`);
    return { start: section.index + offset, end: section.index + offset + before.length, after };
  }).sort((a, b) => a.start - b.start);
  for (let i = 1; i < matches.length; i++) {
    if (matches[i - 1].end > matches[i].start) throw new Error("edits overlap");
  }

  let revised = original;
  for (const { start, end, after } of matches.reverse()) {
    revised = revised.slice(0, start) + after + revised.slice(end);
  }
  const temporary = `${file}.edit-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temporary, revised, { flag: "wx", mode: fs.statSync(file).mode & 0o777 });
    if (hash(fs.readFileSync(file, "utf8")) !== snapshot) throw new Error("plan changed before publication; reread before editing");
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return hash(revised);
}

try {
  const file = fs.realpathSync(process.argv[2]);
  const batch = JSON.parse(fs.readFileSync(0, "utf8"));
  const snapshot = withFileLock(`${file}.edit.lock`, () => applyEdits(file, batch));
  process.stdout.write(JSON.stringify({ snapshot }) + "\n");
} catch (err) {
  process.stderr.write(err.message + "\n");
  process.exitCode = 1;
}
