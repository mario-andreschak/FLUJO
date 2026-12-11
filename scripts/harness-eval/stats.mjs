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

/** One model's row from the comparison results that ran it. */
export function modelRow(results) {
  const usage = emptyUsage();
  const cost = { usd: null, calls: {} };
  const sentChars = { system: 0, tools: 0 };
  const groups = {};
  const cases = {};
  let modelCalls = 0;
  let durationMs = 0;
  for (const result of results) {
    for (const key of Object.keys(usage)) usage[key] += result.usage?.[key] ?? 0;
    for (const [source, calls] of Object.entries(result.cost?.calls ?? {})) cost.calls[source] = (cost.calls[source] ?? 0) + calls;
    if (typeof result.cost?.usd === 'number') cost.usd = (cost.usd ?? 0) + result.cost.usd;
    sentChars.system += result.sentChars?.system ?? 0;
    sentChars.tools += result.sentChars?.tools ?? 0;
    modelCalls += result.modelCalls ?? 0;
    durationMs += result.durationMs ?? 0;
    const group = groups[result.group ?? 'none'] ??= { passed: 0, failed: 0, errors: 0, runs: 0 };
    group.runs++;
    if (result.status === 'passed') group.passed++;
    else if (result.status === 'failed') group.failed++;
    else group.errors++;
    const item = cases[result.caseId] ??= { group: result.group ?? 'none', passed: 0, runs: 0 };
    item.runs++;
    if (result.status === 'passed') item.passed++;
  }
  const passed = Object.values(groups).reduce((sum, group) => sum + group.passed, 0);
  return { groups, cases, usage, cost, costPerPassed: costPerPassed(cost, passed), sentChars, modelCalls, durationMs };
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
 * "After minus before" pass rate over the cases both ran, with a 95% range from resampling
 * cases (each case's pass rate is its passes over its runs). `group` limits it to one group.
 */
export function passRateDifference(before, after, { group, rounds = 4000, seed = 1701 } = {}) {
  const ids = Object.keys(before.cases).filter((id) => after.cases[id] && (!group || before.cases[id].group === group));
  if (!ids.length) return null;
  const rate = (item) => (item.runs ? item.passed / item.runs : 0);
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

export function passRate(row, group) {
  const groups = group ? [row.groups[group]].filter(Boolean) : Object.values(row.groups);
  const runs = groups.reduce((sum, item) => sum + item.runs, 0);
  return runs ? groups.reduce((sum, item) => sum + item.passed, 0) / runs : null;
}

/** A plain table of two summaries, model by model and group by group. */
export function compareSummaries(before, after) {
  const lines = [`Before: ${before.label} (${before.commit.slice(0, 8)})   After: ${after.label} (${after.commit.slice(0, 8)})`];
  for (const model of after.models) {
    const earlier = before.models.find((item) => item.label === model.label);
    if (!earlier || model.status === 'not-run' || earlier.status === 'not-run') {
      lines.push(`\n${model.label}: not in both runs`);
      continue;
    }
    lines.push(`\n${model.label}`);
    lines.push('  group   before   after    after-before (95% range)');
    const groups = [...new Set([...Object.keys(earlier.groups), ...Object.keys(model.groups)])].sort();
    for (const group of [...groups, undefined]) {
      const range = passRateDifference(earlier, model, { group });
      const name = (group ?? 'all').padEnd(6);
      lines.push(`  ${name}  ${percent(passRate(earlier, group)).padStart(6)}   ${percent(passRate(model, group)).padStart(6)}   `
        + (range ? `${percent(range.difference)} (${percent(range.low)} to ${percent(range.high)})` : 'n/a'));
    }
    lines.push(`  cost per passed run: ${money(earlier.costPerPassed)} -> ${money(model.costPerPassed)}`
      + `   input tokens: ${earlier.usage.input} -> ${model.usage.input}   cache reads: ${earlier.usage.cacheRead} -> ${model.usage.cacheRead}`);
  }
  return lines.join('\n');
}
