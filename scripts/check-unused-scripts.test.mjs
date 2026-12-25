import assert from 'node:assert/strict';
import test from 'node:test';
import { unusedScripts } from './check-unused-scripts.mjs';

const unused = files => unusedScripts(new Map(Object.entries(files)));

test('names a script that only its own test and other forgotten scripts lead to', () => {
  assert.deepEqual(unused({
    'package.json': '"check": "node scripts/check.mjs", "test": "node --test scripts/check.test.mjs scripts/old.test.mjs"',
    'scripts/check.mjs': "import { read } from './shared/read.mjs';",
    'scripts/shared/read.mjs': '',
    'scripts/check.test.mjs': '',
    'scripts/old.mjs': "import './old-helper.mjs';",
    'scripts/old-helper.mjs': '',
    'scripts/old.test.mjs': "import './old.mjs';",
  }), ['scripts/old.mjs', 'scripts/old-helper.mjs']);
});

test('a guide is enough, and so is an import without the ending', () => {
  assert.deepEqual(unused({
    'docs/guide.md': 'Start it with `node scripts/by-hand.mjs`.',
    'scripts/by-hand.mjs': "const { x } = require('./helper');",
    'scripts/helper.cjs': '',
  }), []);
});
