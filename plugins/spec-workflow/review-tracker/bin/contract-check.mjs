#!/usr/bin/env node
import fs from "node:fs";
import { contractCoverage, parseSpecAssumptions, parseSpecContracts, pinLines, undefinedAssumptionIds } from "../server/contract.mjs";

const args = process.argv.slice(2);
if (args.length !== 2) {
  process.stderr.write("usage: contract-check.mjs <spec> <plan>\n");
  process.exit(2);
}

const [specPath, planPath] = args;

function readUtf8(filePath) {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch (err) {
    process.stderr.write(`cannot read ${filePath}: ${err.message}\n`);
    process.exit(2);
  }
}

const specText = readUtf8(specPath);
const planText = readUtf8(planPath);

const { contracts, missing, problems } = parseSpecContracts(specText);
const { unmapped, unknown } = contractCoverage(contracts, pinLines(planText));
const { assumptions, problems: assumptionProblems } = parseSpecAssumptions(specText);
const warnings = undefinedAssumptionIds(contracts, assumptions).map((id) => `undefined assumption id ${id}`);
const ok =
  missing.length === 0 && problems.length === 0 && unmapped.length === 0 && unknown.length === 0 && assumptionProblems.length === 0;

const report = { ok, missing, problems, unmapped, unknown };
if (assumptionProblems.length) report.assumption_problems = assumptionProblems;
if (warnings.length) report.warnings = warnings;
process.stdout.write(`${JSON.stringify(report)}\n`);
process.exitCode = ok ? 0 : 1;
