import assert from 'node:assert/strict';
import test from 'node:test';
import { reachedThroughStarts, referencesOf } from './script-references.mjs';

const FILES = ['scripts/run.mjs', 'scripts/lib.mjs', 'scripts/preload.cjs', 'scripts/tools/deep.mjs', 'scripts/data.json', 'scripts/other.test.mjs', 'src/app.ts'];
const exists = (file) => FILES.includes(file);
const read = (code, file = 'scripts/x.test.mjs') => referencesOf(file, code, exists);

test('a script counts as started however its path is written', () => {
  for (const code of [
    "const entry = fileURLToPath(new URL('./run.mjs', import.meta.url)); launch(entry);",
    "const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); launch(path.join(ROOT, 'scripts', 'run.mjs'));",
    "const SCRIPTS = path.join(process.cwd(), 'scripts'); launch(`${SCRIPTS}/run.mjs`);",
    "launch(path.join(__dirname, 'run.mjs'));",
    "launch(import.meta.resolve('./run.mjs'));",
    "spawnSync('node', ['scripts/run.mjs', '--check']);",
    "execSync('node scripts/run.mjs --check');",
    "helper([process.execPath], process.execPath, ['scripts/run.mjs']);",
    "const start = (name) => launch(path.join(process.cwd(), 'scripts', name)); spawn(process.execPath, [start('run.mjs')]);",
  ]) assert.ok(read(code).names.includes('scripts/run.mjs'), code);
  assert.deepEqual(read("spawn(process.execPath, ['--import=./scripts/preload.cjs', 'scripts/run.mjs']);").starts, ['scripts/preload.cjs', 'scripts/run.mjs']);
});

test('imports, comments and files in run-time folders are not started scripts', () => {
  assert.deepEqual(read("import { a } from './lib.mjs'; const b = require('./preload.cjs'); await import('./tools/deep.mjs');"),
    { imports: ['scripts/lib.mjs', 'scripts/preload.cjs', 'scripts/tools/deep.mjs'], names: [], starts: [] });
  assert.deepEqual(read("// node scripts/run.mjs\nconst temp = mkdtempSync('x'); writeFileSync(path.join(temp, 'run.mjs'), '');").names, []);
});

test('another test listed as text is not started, but one given to a launcher is', () => {
  assert.deepEqual(read("const LIST = ['scripts/other.test.mjs'];").starts, []);
  assert.deepEqual(read("spawnSync(process.execPath, ['--test', 'scripts/other.test.mjs']);").starts, ['scripts/other.test.mjs']);
});

function reach(sources, changed, options = {}) {
  const repository = { read: (file) => sources[file] ?? '', exists: (file) => file in sources, ...options };
  return Object.fromEntries(reachedThroughStarts(['a.test.mjs'], [changed], repository));
}

test('a test reaches a change through what it starts, what that imports and what that starts in turn', () => {
  const sources = {
    'a.test.mjs': "import './loaded.mjs'; spawn('node', ['one.mjs'], './one.mjs');",
    'one.mjs': "import './two.mjs';",
    'two.mjs': "import './one.mjs'; fork(new URL('./three.mjs', import.meta.url));",
    'three.mjs': '',
    'loaded.mjs': "import './library.mjs';",
    'library.mjs': '',
  };
  assert.deepEqual(reach(sources, 'three.mjs'), { 'a.test.mjs': ['one.mjs', 'two.mjs', 'three.mjs'] });
  assert.deepEqual(reach(sources, 'library.mjs'), {}, 'an import inside the test process is not a start');
});

test('a program that imports the helper which started it is followed once', () => {
  const sources = {
    'a.test.mjs': "import './helper.mjs';",
    'helper.mjs': "import './shared.mjs'; export const run = () => spawn('node', [new URL('./program.mjs', import.meta.url)]);",
    'program.mjs': "import './helper.mjs';",
    'shared.mjs': '',
  };
  assert.deepEqual(reach(sources, 'program.mjs'), { 'a.test.mjs': ['helper.mjs', 'program.mjs'] });
  assert.deepEqual(reach(sources, 'shared.mjs'), { 'a.test.mjs': ['helper.mjs', 'program.mjs', 'helper.mjs', 'shared.mjs'] });
});

test('app code behind a script is left to the import rules, and other named files count only as fixtures', () => {
  const sources = { 'a.test.mjs': "read('./one.mjs', './data.json');", 'one.mjs': "import './src/app.mjs';", 'src/app.mjs': '', 'data.json': '{}' };
  assert.deepEqual(reach(sources, 'src/app.mjs'), {});
  assert.deepEqual(reach(sources, 'data.json'), {});
  assert.deepEqual(reach(sources, 'data.json', { fixtures: true }), { 'a.test.mjs': ['data.json'] });
});
