// Turns comparison results into one summary row per model, and compares two summaries
// with a 95% range found by resampling cases, so a difference can be told apart from chance.

export const COST_SOURCES = ['provider-reported', 'sdk-estimate', 'subscription', 'local', 'unknown'];
export const MODEL_STATUSES = ['measured', 'partial', 'not-run'];

const emptyUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, callsWithoutUsage: 0 });

/** Dollars per passed run, only when every call had a dollar figure. Unknown is never 0. */
export function costPerPassed(cost, passed) {
  if (!passed || cost.usd === null || cost.calls.unknown || cost.calls.subscription) return null;
  return cost.usd / passed;
}

/** Errors the model brings on itself: they stay failures. */
const MODEL_CAUSED = /model-call limit|response exceeded its limit|changed model identity/i;
/**
 * Errors from outside the model: FLUJO did not admit the run (busy or short of memory), the
 * connection or the provider failed, a rate or usage limit, or the provider went silent.
 */
const OUTSIDE = /insufficient memory to admit|execution capacity is busy|connection error|econnreset|econnrefused|etimedout|socket hang up|fetch failed|provider returned error|\b5\d\d\b|internal server error|bad gateway|service unavailable|gateway timeout|overloaded|rate[ _-]?limit|too many requests|\b429\b|usage limit|quota|dispatch failed|went quiet/i;

/** A run that errored for an outside reason has no verdict: it says nothing about the model. */
export function outsideError(result) {
  if (result.status !== 'error') return false;
  const message = result.error?.message ?? '';
  return !MODEL_CAUSED.test(message) && OUTSIDE.test(message);
}

/**
 * Outside errors bunch on particular cases (a hand-off path, a large stored result), so once a
 * third of a group's runs are gone, or one of its cases has no verdict at all, the runs left
 * are no fair sample of the group: it is "not decided" rather than given a rate.
 */
export const MIN_VERDICT_SHARE = 2 / 3;

const verdicts = (item) => item.runs - (item.noVerdict ?? 0);

export function groupDecided(row, group) {
  const item = row.groups?.[group];
  if (!item || verdicts(item) === 0 || verdicts(item) < MIN_VERDICT_SHARE * item.runs) return false;
  return Object.values(row.cases ?? {}).filter((entry) => entry.group === group).every((entry) => verdicts(entry) > 0);
}

/** One model's row from the comparison results that ran it. */
export function modelRow(results) {
  const usage = emptyUsage();
  const cost = { usd: null, calls: {} };
  const sentChars = { system: 0, tools: 0 };
  const groups = {};
  const cases = {};
  let modelCalls = 0;
  let durationMs = 0;
  let retries = 0;
  for (const result of results) {
    for (const key of Object.keys(usage)) usage[key] += result.usage?.[key] ?? 0;
    for (const [source, calls] of Object.entries(result.cost?.calls ?? {})) cost.calls[source] = (cost.calls[source] ?? 0) + calls;
    if (typeof result.cost?.usd === 'number') cost.usd = (cost.usd ?? 0) + result.cost.usd;
    sentChars.system += result.sentChars?.system ?? 0;
    sentChars.tools += result.sentChars?.tools ?? 0;
    modelCalls += result.modelCalls ?? 0;
    durationMs += result.durationMs ?? 0;
    const group = groups[result.group ?? 'none'] ??= { passed: 0, failed: 0, errors: 0, noVerdict: 0, runs: 0 };
    const item = cases[result.caseId] ??= { group: result.group ?? 'none', passed: 0, noVerdict: 0, runs: 0 };
    group.runs++;
    item.runs++;
    retries += Math.max(0, (result.attempts ?? 1) - 1);
    if (result.status === 'passed') {
      group.passed++;
      item.passed++;
    } else if (result.status === 'failed') group.failed++;
    else if (outsideError(result)) {
      group.noVerdict++;
      item.noVerdict++;
    } else group.errors++;
  }
  const passed = Object.values(groups).reduce((sum, group) => sum + group.passed, 0);
  return { groups, cases, usage, cost, costPerPassed: costPerPassed(cost, passed), sentChars, modelCalls, durationMs, retries };
}

/** Small, seeded generator so the same two summaries always give the same range. */
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const quantile = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(share * (sorted.length - 1))))];

/**
 * "After minus before" pass rate over the cases both ran with a verdict, with a 95% range from
 * resampling cases (each case's pass rate is its passes over its runs with a verdict). `group`
 * limits it to one group, `groups` to a set of them.
 */
export function passRateDifference(before, after, { group, groups, rounds = 4000, seed = 1701 } = {}) {
  const ids = Object.keys(before.cases).filter((id) => after.cases[id] && (!group || before.cases[id].group === group)
    && (!groups || groups.has(before.cases[id].group)) && verdicts(before.cases[id]) > 0 && verdicts(after.cases[id]) > 0);
  if (!ids.length) return null;
  const rate = (item) => item.passed / verdicts(item);
  const gaps = ids.map((id) => rate(after.cases[id]) - rate(before.cases[id]));
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const next = random(seed);
  const samples = [];
  for (let round = 0; round < rounds; round++) {
    let sum = 0;
    for (let index = 0; index < gaps.length; index++) sum += gaps[Math.floor(next() * gaps.length)];
    samples.push(sum / gaps.length);
  }
  samples.sort((a, b) => a - b);
  return { cases: ids.length, difference: mean(gaps), low: quantile(samples, 0.025), high: quantile(samples, 0.975) };
}

const percent = (value) => (value === null || value === undefined ? 'n/a' : `${(value * 100).toFixed(1)}%`);
const money = (value) => (value === null || value === undefined ? 'n/a' : `$${value.toFixed(4)}`);

/** Passes over runs with a verdict, for one group, a set of groups or all of them. */
export function passRate(row, group, only) {
  const groups = group ? [row.groups[group]].filter(Boolean)
    : Object.entries(row.groups).filter(([name]) => !only || only.has(name)).map(([, item]) => item);
  const judged = groups.reduce((sum, item) => sum + verdicts(item), 0);
  return judged ? groups.reduce((sum, item) => sum + item.passed, 0) / judged : null;
}

/**
 * Reasons two summaries do not compare: different cases, a different FLUJO build mode, or a
 * different commit (allowed with `allowCommit` for a before-and-after of one change).
 */
export function comparisonProblems(before, after, { allowCommit = false } = {}) {
  const problems = [];
  if (before.caseSetVersion !== after.caseSetVersion || before.caseSet !== after.caseSet) {
    problems.push(`The case sets differ (${before.caseSet} v${before.caseSetVersion} against ${after.caseSet} v${after.caseSetVersion}), so the same group holds different cases.`);
  }
  if (before.mode !== after.mode) problems.push(`One summary is a ${before.mode} run and the other a ${after.mode} run.`);
  if (before.flujoMode && after.flujoMode && before.flujoMode !== after.flujoMode) {
    problems.push(`FLUJO ran as ${before.flujoMode} against ${after.flujoMode}: a dev server admits fewer runs under load than a production build, so errors and timings differ. Run both with the same --mode.`);
  }
  if (!allowCommit && before.commit !== after.commit) {
    problems.push(`They measured different commits (${before.commit.slice(0, 8)} against ${after.commit.slice(0, 8)}). For a before-and-after of one change, pass --allow-commit.`);
  }
  return problems;
}

const rateOrUndecided = (row, group) => (groupDecided(row, group) ? percent(passRate(row, group)) : 'n/d');
const runsSetting = (summary) => `${summary.flujoMode ?? 'mode not recorded'}${summary.parallel ? `, parallel ${summary.parallel}` : ''}`;

/** A plain table of two summaries, model by model and group by group. */
export function compareSummaries(before, after) {
  const lines = [
    `Before: ${before.label} (${before.commit.slice(0, 8)}, ${runsSetting(before)})   After: ${after.label} (${after.commit.slice(0, 8)}, ${runsSetting(after)})`,
    'err: runs that errored for an outside reason (FLUJO busy or short of memory, connection, provider, rate limit); they have no verdict.',
    `n/d: not decided, because fewer than ${Math.round(MIN_VERDICT_SHARE * 100)}% of the group's runs have a verdict or one of its cases has none.`,
  ];
  for (const model of after.models) {
    const earlier = before.models.find((item) => item.label === model.label);
    if (!earlier || model.status === 'not-run' || earlier.status === 'not-run') {
      lines.push(`\n${model.label}: not in both runs`);
      continue;
    }
    lines.push(`\n${model.label}`);
    if (!earlier.rescored || !model.rescored) lines.push('  (errors not told apart: no results files next to a summary; every error counts as a failure)');
    lines.push('  group   before  err    after  err    after-before (95% range)');
    const groups = [...new Set([...Object.keys(earlier.groups), ...Object.keys(model.groups)])].sort();
    const decided = new Set(groups.filter((group) => groupDecided(earlier, group) && groupDecided(model, group)));
    const errors = (row, group) => String(row.groups[group]?.noVerdict ?? 0).padStart(3);
    for (const group of groups) {
      const range = decided.has(group) ? passRateDifference(earlier, model, { group }) : null;
      lines.push(`  ${group.padEnd(6)}  ${rateOrUndecided(earlier, group).padStart(6)}  ${errors(earlier, group)}   ${rateOrUndecided(model, group).padStart(6)}  ${errors(model, group)}    `
        + (decided.has(group) ? (range ? `${percent(range.difference)} (${percent(range.low)} to ${percent(range.high)})` : 'n/a') : 'not decided'));
    }
    const all = passRateDifference(earlier, model, { groups: decided });
    const left = groups.filter((group) => !decided.has(group));
    lines.push(`  all     ${percent(passRate(earlier, undefined, decided)).padStart(6)}        ${percent(passRate(model, undefined, decided)).padStart(6)}        `
      + (all ? `${percent(all.difference)} (${percent(all.low)} to ${percent(all.high)})` : 'n/a') + (left.length ? `   without ${left.join(', ')}` : ''));
    lines.push(`  cost per passed run: ${money(earlier.costPerPassed)} -> ${money(model.costPerPassed)}`
      + `   input tokens: ${earlier.usage.input} -> ${model.usage.input}   cache reads: ${earlier.usage.cacheRead} -> ${model.usage.cacheRead}`);
  }
  return lines.join('\n');
}
