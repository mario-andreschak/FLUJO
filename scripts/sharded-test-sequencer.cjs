const path = require('node:path');
const Sequencer = require('@jest/test-sequencer').default;
const { EXPECTED_TEST_FILES_ENV, testIdentity } = require('./run-local-jest.cjs');
const { writePlan } = require('./test-parts.cjs');

const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');

/**
 * Jest's own order and split. With `--shard` it also writes down which suites the whole stage has and which ones this
 * part runs, so the joining job can prove that no suite was lost or ran twice (scripts/test-parts.cjs).
 */
module.exports = class ShardedTestSequencer extends Sequencer {
  constructor(options) {
    super(options);
    this.resultsPath = options?.globalConfig?.outputFile;
  }

  async shard(tests, options) {
    const planned = await super.shard(tests, options);
    if (!this.resultsPath) throw new Error('A part of the tests needs --json --outputFile=<file>.json, so its results can be joined with the other parts.');
    const root = tests[0]?.context.config.rootDir ?? process.cwd();
    const stage = new Set(tests.map((test) => testIdentity(test.path)));
    const here = new Set(planned.map((test) => testIdentity(test.path)));
    const expected = JSON.parse(process.env[EXPECTED_TEST_FILES_ENV] || '[]');
    const unknown = expected.filter((file) => !stage.has(testIdentity(file)));
    if (unknown.length > 0) throw new Error(`Explicitly selected suites were not found by Jest: ${unknown.map((file) => relative(root, file)).join(', ')}`);
    // The reporter of scripts/run-local-jest.cjs asks for every selected suite; this part answers for its own ones.
    process.env[EXPECTED_TEST_FILES_ENV] = JSON.stringify(expected.filter((file) => here.has(testIdentity(file))));
    writePlan(this.resultsPath, { part: options.shardIndex, parts: options.shardCount,
      suites: tests.map((test) => relative(root, test.path)), planned: planned.map((test) => relative(root, test.path)) });
    return planned;
  }
};
