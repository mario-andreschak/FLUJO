/**
 * The CI test stages run in parts, side by side on several machines. Each part keeps two files: Jest's results, and
 * a plan that lists every suite of the whole stage and the ones this part was given. This module puts the parts back
 * together and says so when a part is missing, a suite ran twice or a suite ran nowhere.
 */
const fs = require('node:fs');
const path = require('node:path');

const PLAN_SUFFIX = '.part.json';

/** Where the plan of a part lies: beside its results, `jest-results.json` -> `jest-results.part.json`. */
const planPathFor = (resultsPath) => resultsPath.replace(/\.json$/, '') + PLAN_SUFFIX;
const resultsPathFor = (planPath) => `${planPath.slice(0, -PLAN_SUFFIX.length)}.json`;

/** `2/4` as { part: 2, parts: 4 }. */
function parsePart(text) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(text ?? '');
  const part = Number(match?.[1]);
  const parts = Number(match?.[2]);
  if (!match || part > parts) throw new Error(`A part is written like 2/4, not "${text}".`);
  return { part, parts };
}

function writePlan(resultsPath, plan) {
  fs.writeFileSync(planPathFor(resultsPath), `${JSON.stringify(plan)}\n`, 'utf8');
}

const suitesOf = (results) => (Array.isArray(results?.testResults) ? results.testResults : []);
const namesOf = (results, suiteName) => suitesOf(results).map(({ name }) => suiteName(name));
const listed = (suites) => `${suites.slice(0, 5).join(', ')}${suites.length > 5 ? ` and ${suites.length - 5} more` : ''}`;
const twice = (suites) => [...new Set(suites.filter((suite, index) => suites.indexOf(suite) !== index))];
const missingFrom = (wanted, have) => {
  const known = new Set(have);
  return wanted.filter((suite) => !known.has(suite));
};

function planProblems(plan) {
  if (!Number.isInteger(plan?.part) || !Number.isInteger(plan?.parts) || ![plan.suites, plan.planned].every((list) => Array.isArray(list) && list.length > 0)) {
    return ['its plan does not name its part, all suites of the stage and its own suites'];
  }
  return [];
}

/** What is wrong with one part: it must run exactly the suites its plan gave it, each once. */
function partProblems({ plan, results }, suiteName) {
  const broken = planProblems(plan);
  if (broken.length > 0) return broken;
  const ran = namesOf(results, suiteName);
  const [lost, extra, repeated] = [missingFrom(plan.planned, ran), missingFrom(ran, plan.planned), twice(ran)];
  return [
    ...(lost.length > 0 ? [`${lost.length} planned suite(s) did not run: ${listed(lost)}`] : []),
    ...(extra.length > 0 ? [`${extra.length} suite(s) ran without being planned: ${listed(extra)}`] : []),
    ...(repeated.length > 0 ? [`${repeated.length} suite(s) ran twice: ${listed(repeated)}`] : []),
  ];
}

/** Every plan below `directory` with the results beside it; a results file without a plan is reported by `joinParts`. */
function readParts(directory) {
  const files = fs.readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json')).map((entry) => path.join(entry.parentPath, entry.name)).sort();
  const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const plans = files.filter((file) => file.endsWith(PLAN_SUFFIX));
  const used = new Set(plans.map(resultsPathFor));
  return [
    ...plans.map((file) => ({ file, plan: read(file), results: files.includes(resultsPathFor(file)) ? read(resultsPathFor(file)) : null })),
    ...files.filter((file) => !file.endsWith(PLAN_SUFFIX) && !used.has(file)).map((file) => ({ file, plan: null, results: read(file) })),
  ];
}

/** One Jest report for the whole stage, with the counts of its parts added up. */
function mergeResults(all) {
  const merged = { success: all.every((results) => results.success === true), wasInterrupted: all.some((results) => results.wasInterrupted), testResults: [] };
  for (const results of all) {
    for (const [key, value] of Object.entries(results)) if (key.startsWith('num') && Number.isFinite(value)) merged[key] = (merged[key] ?? 0) + value;
    if (Number.isFinite(results.startTime)) merged.startTime = Math.min(merged.startTime ?? Infinity, results.startTime);
    merged.testResults.push(...suitesOf(results));
  }
  return merged;
}

/**
 * Puts the parts of one stage back together.
 * @returns {{ results: object, failures: string[] }} the joined Jest report, and every reason not to trust it
 */
function joinParts(entries, parts, suiteName) {
  const failures = [];
  const byPart = new Map();
  for (const { file, plan, results } of entries) {
    const broken = plan ? planProblems(plan) : ['it has no plan beside it'];
    if (broken.length > 0 || !results) {
      failures.push(`${file} cannot be counted: ${broken[0] ?? 'the results beside it are missing'}.`);
      continue;
    }
    if (plan.parts !== parts) failures.push(`${file} is part ${plan.part} of ${plan.parts}, but this stage runs in ${parts} parts.`);
    if (byPart.has(plan.part)) failures.push(`Part ${plan.part} of ${parts} is there twice.`);
    byPart.set(plan.part, { plan, results });
  }
  for (let part = 1; part <= parts; part += 1) {
    if (!byPart.has(part)) failures.push(`Part ${part} of ${parts} is missing, so its suites count as not run.`);
  }
  const found = [...byPart.values()].sort((a, b) => a.plan.part - b.plan.part);
  for (const entry of found) failures.push(...partProblems(entry, suiteName).map((problem) => `Part ${entry.plan.part} of ${parts}: ${problem}.`));
  const all = [...(found[0]?.plan.suites ?? [])].sort();
  for (const { plan } of found.slice(1)) {
    if (JSON.stringify([...plan.suites].sort()) !== JSON.stringify(all)) failures.push(`Part ${plan.part} of ${parts} saw another list of suites than part ${found[0].plan.part}.`);
  }
  const ran = found.flatMap(({ results }) => namesOf(results, suiteName));
  const [lost, repeated] = [missingFrom(all, ran), twice(ran)];
  if (lost.length > 0) failures.push(`${lost.length} suite(s) of the stage ran in no part: ${listed(lost)}.`);
  if (repeated.length > 0) failures.push(`${repeated.length} suite(s) ran in more than one part: ${listed(repeated)}.`);
  return { results: mergeResults(found.map(({ results }) => results)), failures };
}

module.exports = { joinParts, mergeResults, parsePart, partProblems, planPathFor, readParts, writePlan };
