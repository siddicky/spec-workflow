import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  tmpRoot,
  makeRepo,
  makeWorkspace,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  checkFor,
  drivers,
  read,
  write,
  refused,
  receiptsOf,
  git,
} from "./realign.mjs";

export {
  tmpRoot,
  makeRepo,
  makeWorkspace,
  installFakeDocker,
  createNewRulesBuild,
  execRules,
  runtimeFor,
  checkFor,
  drivers,
  read,
  write,
  refused,
  receiptsOf,
  git,
};

export const COMPANION_ROOT = fileURLToPath(new URL("../../companions", import.meta.url));

export function contractBlock({ ac, requires, ensures, invariants, assumes, verify }) {
  const lines = ["```contract", `ac: ${ac}`];
  const emitMap = (key, obj) => {
    if (!obj || !Object.keys(obj).length) return;
    lines.push(`${key}:`);
    for (const [k, v] of Object.entries(obj)) lines.push(`  ${k}: ${JSON.stringify(v)}`);
  };
  emitMap("requires", requires);
  emitMap("ensures", ensures);
  emitMap("invariants", invariants);
  if (assumes?.length) lines.push(`assumes: [${assumes.join(", ")}]`);
  if (verify && Object.keys(verify).length) {
    lines.push("verify:");
    for (const [k, v] of Object.entries(verify)) lines.push(`  ${k}: ${v}`);
  }
  lines.push("```");
  return lines.join("\n");
}

export function specText(entries, title = "fixture spec") {
  const parts = [`# ${title}`, "", "## Acceptance criteria", ""];
  for (const entry of entries) {
    parts.push(`- ${entry.ac} ${entry.text ?? `${entry.ac} holds.`}`);
    if (entry.contract !== null && entry.contract !== undefined) {
      parts.push("", contractBlock({ ac: entry.ac, ...entry.contract }), "");
    }
  }
  return parts.join("\n") + "\n";
}

export function contractPlanText({
  title = "fixture plan",
  steps = [],
  acs = [],
  pins = [],
  verification = [],
  repos = null,
  stakes = null,
  protectedPaths = [],
  extra = "",
} = {}) {
  const out = [`# ${title}`, "> Status: APPROVED by user on 2026-12-19", ""];
  if (repos?.length) {
    out.push("## Repos", "", ...repos.map((a) => `- \`${a}\` — the ${a} repo`), "");
  }
  out.push("## Steps", "");
  for (const s of steps) {
    out.push(`### Step ${s.n}. ${s.title ?? `Step ${s.n}`}`);
    out.push(`Depends on: ${s.depends?.length ? s.depends.map((d) => `step ${d}`).join(", ") : "none"}`);
    if (s.repo) out.push(`Repo: ${s.repo}`);
    if (s.files?.length) out.push(`Files: ${s.files.map((f) => `\`${f}\``).join(", ")}`);
    if (s.body) out.push(s.body);
    out.push("");
  }
  out.push("## AC trace table", "", "| AC | Delivering step | Verified by |", "|---|---|---|");
  for (const a of acs) {
    const tag = a.tag ?? "[behavioral_test] [new]";
    const delivering = Array.isArray(a.steps) ? a.steps.join(", ") : String(a.step ?? 1);
    out.push(`| ${a.ac} | ${delivering} | ${tag} \`${a.cmd}\` |`);
  }
  out.push("");
  if (pins.length) {
    out.push("## Pins", "", ...pins.map((p) => `- ${p}`), "");
  }
  if (verification.length) {
    out.push("## Verification", "", ...verification.map((c) => `- \`${c}\``), "");
  }
  if (protectedPaths.length) {
    out.push("## Protected paths", "", ...protectedPaths.map((p) => `- \`${p}\``), "");
  }
  if (stakes) {
    out.push("## Stakes", "", stakes, "");
  }
  if (extra) out.push(extra);
  return out.join("\n") + "\n";
}

export function initContractEnv(prefix) {
  const root = tmpRoot(prefix);
  const stateDir = path.join(root, "state");
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  Object.assign(process.env, {
    HOME: home,
    REVIEW_TRACKER_NO_STDIO: "1",
    REVIEW_TRACKER_STATE_DIR: stateDir,
    REVIEW_TRACKER_COMPANION_ROOT: COMPANION_ROOT,
  });
  delete process.env.TYPESAFE_API_KEY;
  delete process.env.REVIEW_TRACKER_JEV_FAKE;
  delete process.env.SPEC_RALPH_EXECUTOR_CMD;
  return { root, stateDir, home };
}

export async function outsideRunner(fn) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    return await fn();
  } finally {
    if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved;
  }
}

export function runShellOutsideRunner(command, env = {}) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    const ran = spawnSync("/bin/sh", ["-c", command], {
      encoding: "utf8",
      timeout: 120000,
      env: { ...process.env, ...env },
    });
    assert.equal(ran.status, 0, `${command}\n${ran.stdout}\n${ran.stderr}`);
    return ran;
  } finally {
    if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved;
  }
}

export function writeFileCmd(filePath, content) {
  const b64 = Buffer.from(content, "utf8").toString("base64");
  return `node -e 'require("node:fs").writeFileSync(process.argv[1], Buffer.from(process.argv[2], "base64"))' ${JSON.stringify(filePath)} ${b64}`;
}

export function writeManualReceipt(stateDir, runId, model, changes = {}) {
  const receipt = {
    ...model,
    evidence_id: `E-${crypto.randomBytes(16).toString("hex")}`,
    finished_at: new Date(Date.now() + 5000).toISOString(),
    ...changes,
  };
  write(path.join(stateDir, "orbstack", runId, `${receipt.evidence_id}.json`), receipt);
  return receipt;
}
