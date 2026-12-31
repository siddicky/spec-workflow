#!/usr/bin/env node
import fs from "node:fs";
import { contractCoverage, parseSpecAssumptions, parseSpecContracts, pinLines, undefinedAssumptionIds } from "../server/contract.mjs";
import { failureTableProblems } from "../server/failure-tables.mjs";
import { planTwinProblems } from "../server/impl.mjs";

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
const twinProblems = planTwinProblems(planText);
const tableProblems = failureTableProblems(planText);
const ok = [missing, problems, unmapped, unknown, assumptionProblems, twinProblems, tableProblems].every((found) => found.length === 0);

process.stdout.write(
  `${JSON.stringify({ ok, missing, problems, unmapped, unknown, assumption_problems: assumptionProblems, twin_problems: twinProblems, failure_table_problems: tableProblems, warnings })}\n`,
);
process.exitCode = ok ? 0 : 1;
