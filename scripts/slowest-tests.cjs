/**
 * What took the most time in a Jest run, as a share of the time of all tests: a slow machine makes every test slower, so
 * a share says more about the test than its seconds do. It still moves from run to run, up to three times on GitHub: the
 * parts of a run are on different machines, and a busy disk slows only the tests that write a lot. The limits leave room
 * for that. A test that takes many times what the others take runs into its own time limit first on a busy machine.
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

/** Names what is over `limits`, the `maxTimePercent` of a stage in test-baseline.json: the share one file and one test may take. */
function tooSlow(slowest, limits) {
  return KINDS.flatMap(([kind, list]) => slowest[list].filter(({ percent }) => percent > limits[kind])
    .map(({ name, seconds, percent }) => `Too slow: ${name} took ${seconds.toFixed(1)} s, ${shown(percent)} of all test time; one ${kind} may take ${shown(limits[kind])}. Find what it waits for or does again and again (docs/corrections/no-test-takes-more-than-its-share.md).`));
}

function formatSlowest(slowest) {
  const table = ([kind, list]) => ['', `| Slowest ${kind}s | Seconds | Share of all test time |`, '| --- | --- | --- |',
    ...slowest[list].map(({ name, seconds, percent }) => `| ${name.replaceAll('|', '\\|').replaceAll('\n', ' ')} | ${seconds.toFixed(1)} | ${shown(percent)} |`)];
  return KINDS.flatMap(table);
}

module.exports = { formatSlowest, slowestTests, tooSlow };
