#!/usr/bin/env node
// Checks a harness eval summary before it is quoted as evidence in a pull request:
// the format, the commit it measured, consistent counts, and that no cost was made up.
//
//   node scripts/harness-eval/validate-summary.mjs SUMMARY.json [--commit SHA]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COST_SOURCES, MODEL_STATUSES } from './stats.mjs';

const count = (value) => Number.isInteger(value) && value >= 0;

export function summaryProblems(summary, { commit } = {}) {
  const problems = [];
  const check = (condition, message) => { if (!condition) problems.push(message); };
  check(summary?.kind === 'harness-eval-summary' && summary.version === 1, 'Not a version 1 harness eval summary.');
  check(/^[a-f0-9]{40}$/.test(summary?.commit ?? ''), 'The summary names no full commit.');
  if (commit) check(summary?.commit === commit, `The summary measured ${summary?.commit}, not ${commit}.`);
  check(['stub', 'comparison', 'real-run'].includes(summary?.mode), 'Unknown mode.');
  check(summary?.flujoMode === undefined || ['dev', 'start'].includes(summary.flujoMode), 'FLUJO ran in neither dev nor start mode.');
  check(summary?.parallel === undefined || (Number.isInteger(summary.parallel) && summary.parallel >= 1), 'The parallel count must be a whole number, 1 or more.');
  check(summary?.guidance === undefined || ['full', 'light'].includes(summary.guidance), 'The guidance level must be full or light.');
  check(Number.isFinite(Date.parse(summary?.startedAt)) && Date.parse(summary?.finishedAt) >= Date.parse(summary?.startedAt), 'Start and finish times are missing or out of order.');
  check(Array.isArray(summary?.models) && summary.models.length > 0, 'The summary holds no models.');
  for (const model of summary?.models ?? []) {
    const name = model?.label ?? '(no label)';
    check(typeof model?.label === 'string' && model.label.length > 0, 'A model has no label.');
    check(MODEL_STATUSES.includes(model?.status), `${name}: unknown status ${model?.status}.`);
    check(['direct', 'wrapped'].includes(model?.route), `${name}: route group must be direct or wrapped.`);
    if (model?.standInFor) check(typeof model.standInReason === 'string' && model.standInReason.length > 0, `${name}: a stand-in says why the model itself did not run.`);
    if (model?.status === 'not-run') {
      check(typeof model.reason === 'string' && model.reason.length > 0, `${name}: a model that did not run says why.`);
      continue;
    }
    check(count(model.repeats) && model.repeats >= 1 && model.repeats <= 10, `${name}: repeats must be 1 to 10.`);
    for (const [group, item] of Object.entries(model.groups ?? {})) {
      const noVerdict = item.noVerdict ?? 0;
      check([item.passed, item.failed, item.errors, noVerdict, item.runs].every(count) && item.passed + item.failed + item.errors + noVerdict === item.runs,
        `${name}: counts of group ${group} do not add up (passed, failed, errors and runs without a verdict).`);
    }
    for (const [id, item] of Object.entries(model.cases ?? {})) {
      check(count(item.passed) && count(item.runs) && count(item.noVerdict ?? 0) && item.passed + (item.noVerdict ?? 0) <= item.runs
        && item.runs <= model.repeats, `${name}: case ${id} has impossible counts.`);
    }
    const usage = model.usage ?? {};
    check(['input', 'output', 'cacheRead', 'cacheWrite', 'callsWithoutUsage'].every((key) => count(usage[key])), `${name}: token counts are missing.`);
    const cost = model.cost ?? {};
    check(cost.usd === null || (typeof cost.usd === 'number' && cost.usd >= 0), `${name}: cost is neither a figure nor null.`);
    check(Object.keys(cost.calls ?? {}).every((source) => COST_SOURCES.includes(source)), `${name}: a cost has no known source.`);
    const pricedCalls = (cost.calls?.['provider-reported'] ?? 0) + (cost.calls?.['sdk-estimate'] ?? 0) + (cost.calls?.local ?? 0);
    check(cost.usd === null || pricedCalls > 0, `${name}: a dollar figure without a call that had one.`);
    check(model.costPerPassed === null || (!cost.calls?.unknown && !cost.calls?.subscription),
      `${name}: a cost per passed run while some calls had no dollar figure would look cheaper than it was.`);
  }
  return problems;
}

export function validateSummary(summary, options) {
  const problems = summaryProblems(summary, options);
  if (problems.length) throw new Error(`The harness eval summary is not valid:\n- ${problems.join('\n- ')}`);
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, flag, commit] = process.argv.slice(2);
  if (!file || (flag && flag !== '--commit')) {
    console.error('Usage: node scripts/harness-eval/validate-summary.mjs SUMMARY.json [--commit SHA]');
    process.exitCode = 2;
  } else {
    try {
      validateSummary(JSON.parse(readFileSync(file, 'utf8')), { commit });
      console.log(`${file} is a valid harness eval summary.`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
