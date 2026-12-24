/**
 * What took the most time in a Jest run. It is measured as a share of the time of all tests: a busy or slow machine
 * makes every test slower, and the shares stay what they were. A test that takes many times what the others take is
 * the one that runs into its time limit first on such a machine.
 */
const SHOWN = 10;

/** @returns {{ seconds: number, files: { name: string, seconds: number, percent: number }[], tests: { name: string, seconds: number, percent: number }[] }} */
function slowestTests(results, suiteName) {
  const suites = results.testResults.filter((suite) => suite.name && suite.endTime > suite.startTime)
    .map((suite) => ({ name: suiteName(suite.name), seconds: (suite.endTime - suite.startTime) / 1_000, tests: suite.assertionResults ?? [] }));
  const seconds = suites.reduce((sum, suite) => sum + suite.seconds, 0);
  const slowest = (measured) => measured.sort((a, b) => b.seconds - a.seconds).slice(0, SHOWN)
    .map(({ name, seconds: own }) => ({ name, seconds: own, percent: (100 * own) / seconds }));
  return {
    seconds,
    files: slowest([...suites]),
    tests: slowest(suites.flatMap((suite) => suite.tests.filter(({ duration }) => duration > 0)
      .map((test) => ({ name: `${suite.name} — ${test.fullName}`, seconds: test.duration / 1_000 })))),
  };
}

const KINDS = [['file', 'files'], ['test', 'tests']];
const shown = (percent) => `${percent.toFixed(2)} %`;

/** `limits` is `maxTimePercent` of a stage in test-baseline.json: the share one file and one test may take. */
function judgeSlowest(slowest, limits) {
  const failures = [];
  const warnings = [];
  for (const [kind, list] of KINDS) {
    const limit = limits[kind];
    for (const { name, seconds, percent } of slowest[list]) {
      if (percent > limit) failures.push(`Too slow: ${name} took ${seconds.toFixed(1)} s, ${shown(percent)} of all test time; one ${kind} may take ${shown(limit)}. Find what it waits for or does again and again (docs/corrections/no-test-takes-more-than-its-share.md).`);
    }
    const largest = slowest[list][0]?.percent ?? 0;
    if (largest < limit / 2) warnings.push(`The slowest ${kind} takes ${shown(largest)} of all test time: lower maxTimePercent.${kind} in test-baseline.json from ${limit} to ${(largest * 1.5).toFixed(2)}.`);
  }
  return { failures, warnings };
}

function formatSlowest(slowest) {
  const table = ([kind, list]) => ['', `| Slowest ${kind}s | Seconds | Share of all test time |`, '| --- | --- | --- |',
    ...slowest[list].map(({ name, seconds, percent }) => `| ${name.replaceAll('|', '\\|').replaceAll('\n', ' ')} | ${seconds.toFixed(1)} | ${shown(percent)} |`)];
  return KINDS.flatMap(table);
}

module.exports = { formatSlowest, judgeSlowest, slowestTests };
