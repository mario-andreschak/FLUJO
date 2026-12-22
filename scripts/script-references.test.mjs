import assert from 'node:assert/strict';
import test from 'node:test';
import { reachedFiles, scriptRepository, testsRunBy } from './script-references.mjs';

const FILES = {
  'package.json': JSON.stringify({ scripts: { 'build:tools': 'npm run build -w @x/tool && node scripts/run.mjs', docker: 'docker run x' } }),
  'tools/one/package.json': JSON.stringify({ name: '@x/tool', scripts: { build: 'node ../embed.mjs one' } }),
  'tools/embed.mjs': '',
  'scripts/run.mjs': '',
  'scripts/lib.mjs': '',
  'scripts/preload.cjs': '',
  'scripts/start.sh': '# node scripts/lib.mjs\nROOT=$(pwd)\nexec node "$ROOT/scripts/run.mjs"\n',
  'scripts/stub.ts': '',
  'scripts/tools/deep.mjs': '',
  'scripts/data.json': '',
  'scripts/other.test.mjs': '',
  'scripts/places.mjs': "import path from 'node:path';\nexport const SCRIPTS = path.join(import.meta.dirname, '.');\nexport const DATA = 'scripts/data.json';\n",
  'flows/first.yml': '',
  'flows/second.yml': '',
  'flows/unnamed.yml': '',
  'src/app.ts': '',
};

function repositoryOf(sources) {
  return scriptRepository({ files: Object.keys(sources), read: (file) => sources[file] ?? '' });
}
const read = (code, file = 'scripts/x.test.mjs') => repositoryOf({ ...FILES, [file]: code }).references(file);

test('a script counts as started however its path is written', () => {
  for (const code of [
    "const entry = fileURLToPath(new URL('./run.mjs', import.meta.url)); launch(entry);",
    "const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); launch(path.join(ROOT, 'scripts', 'run.mjs'));",
    "const SCRIPTS = path.join(process.cwd(), 'scripts'); launch(`${SCRIPTS}/run.mjs`);",
    "launch(path.join(__dirname, 'run.mjs'));",
    "launch(import.meta.resolve('./run.mjs'));",
    "const root = new URL('../', import.meta.url); launch(new URL('scripts/run.mjs', root));",
    "spawnSync('node', ['scripts/run.mjs', '--check']);",
    "spawnSync('node', ['scripts\\\\run.mjs']);",
    "execSync('node scripts/run.mjs --check');",
    "helper([process.execPath], process.execPath, ['scripts/run.mjs']);",
    "const start = (name) => launch(path.join(process.cwd(), 'scripts', name)); spawn(process.execPath, [start('run.mjs')]);",
    "const start = (name) => launch(new URL(`./${name}.mjs`, import.meta.url)); start('run');",
    "for (const folder of ['scripts', 'tools']) launch(path.join(process.cwd(), `${folder}/run.mjs`));",
    "import { SCRIPTS } from './places.mjs'; launch(path.join(SCRIPTS, 'run.mjs'));",
  ]) assert.ok(read(code).uses.includes('scripts/run.mjs'), code);
  assert.deepEqual(read("spawn(process.execPath, ['--import=./scripts/preload.cjs', 'scripts/run.mjs']);").starts, ['scripts/preload.cjs', 'scripts/run.mjs']);
  assert.deepEqual(read("fork(new URL('./stub.ts', import.meta.url));").starts, ['scripts/stub.ts']);
});

test('npm scripts, in this package or a workspace one, and shell scripts lead to what they start', () => {
  for (const code of ["execSync('npm run build:tools');", "spawn(npm.file, [...npm.args, 'run', 'build:tools']);"]) {
    assert.deepEqual(read(code).starts.sort(), ['scripts/run.mjs', 'tools/embed.mjs'], code);
  }
  assert.deepEqual(read("spawn('docker', ['run', 'image']); assert.match(help, 'npm run build:tools');").starts, []);
  assert.deepEqual(repositoryOf(FILES).references('scripts/start.sh').starts, ['scripts/run.mjs']);
});

test('modules are followed through import, require and createRequire, whatever the function is called', () => {
  assert.deepEqual(read("import { a } from './lib.mjs'; const b = require('./preload.cjs'); await import('./tools/deep.mjs');"),
    { imports: ['scripts/lib.mjs', 'scripts/preload.cjs', 'scripts/tools/deep.mjs'], names: [], folders: [], handed: [], listsGivenFolder: false, testsRun: [], uses: [], starts: [] });
  for (const code of [
    "const { a } = createRequire(import.meta.url)('./preload.cjs');",
    "const load = createRequire(import.meta.url); load('./preload.cjs');",
    "const load = Module.createRequire(path.join(process.cwd(), 'package.json')); load('./scripts/preload.cjs');",
  ]) assert.deepEqual(read(code).imports, ['scripts/preload.cjs'], code);
  assert.deepEqual(read("const load = createRequire(import.meta.url); load('typescript'); other('./preload.cjs');").imports, []);
});

test('comments, files in run-time folders and paths in a sentence are not started scripts', () => {
  assert.deepEqual(read("// node scripts/run.mjs\nconst temp = mkdtempSync('x'); writeFileSync(path.join(temp, 'run.mjs'), '');").names, []);
  assert.deepEqual(read("assert.ok(found, 'Change the list in scripts/run.mjs and try again.');").uses, []);
});

test('a path an assertion compares with is an expected result, but one its own call is given is used', () => {
  assert.deepEqual(read("assert.deepEqual(plan(app), { args: [path.join(app, 'scripts', 'run.mjs')] });").names, []);
  assert.deepEqual(read("assert.equal(launch('scripts/run.mjs').status, 0);").uses, ['scripts/run.mjs']);
});

test('a script that is only read is named, not started', () => {
  for (const code of [
    "const text = readFileSync(new URL('./run.mjs', import.meta.url), 'utf8');",
    "const RUN = path.join(process.cwd(), 'scripts/run.mjs'); assert.ok(existsSync(RUN));",
    "const source = (file) => readFileSync(path.join(root, file), 'utf8'); assert.ok(source('scripts/run.mjs').includes(`'/${kept}'`));",
  ]) {
    const { names, uses } = read(code);
    assert.deepEqual([names, uses], [['scripts/run.mjs'], []], code);
  }
  assert.deepEqual(read("const RUN = path.join(process.cwd(), 'scripts/run.mjs'); readFileSync(RUN); spawn('node', [RUN]);").uses, ['scripts/run.mjs']);
});

test('files behind a name filled in at run time count when the code names them, and listed folders count whole', () => {
  assert.deepEqual(read("const flow = (name) => readFileSync(new URL(`../flows/${name}.yml`, import.meta.url)); flow('first'); flow('second');").names, ['flows/first.yml', 'flows/second.yml']);
  assert.deepEqual(read("const folder = path.join(process.cwd(), 'flows'); readdirSync(folder).map((name) => name);").names, ['flows/first.yml', 'flows/second.yml', 'flows/unnamed.yml']);
  assert.deepEqual(read("import { DATA } from './places.mjs'; readFileSync(path.join(process.cwd(), DATA));").names, ['scripts/data.json']);
  assert.ok(read("cpSync(path.join(process.cwd(), 'scripts'), copy, { recursive: true });").names.includes('scripts/tools/deep.mjs'));
});

test('another test or app code listed as text is not a file this one uses, but one given to a launcher or read is', () => {
  const { names, starts } = read("const LIST = ['scripts/other.test.mjs', 'src/app.ts'];");
  assert.deepEqual([names, starts], [[], []]);
  assert.deepEqual(read("spawnSync(process.execPath, ['--test', 'scripts/other.test.mjs']);").starts, ['scripts/other.test.mjs']);
  assert.deepEqual(read("readFileSync(path.join(process.cwd(), 'src/app.ts'));").names, ['src/app.ts']);
});

test('the tests a script hands to the test runner are found through what it imports', () => {
  const repository = repositoryOf({
    'tests/a.test.mjs': '',
    'check.mjs': "import { ARGS } from './list.mjs'; spawnSync(process.execPath, ARGS);",
    'list.mjs': "const SUITES = ['tests/a.test.mjs']; export const ARGS = ['--test', ...SUITES];",
    'mentions.mjs': "const SKIPPED = ['tests/a.test.mjs'];",
  });
  assert.deepEqual(testsRunBy('check.mjs', repository), ['tests/a.test.mjs']);
  assert.deepEqual(testsRunBy('mentions.mjs', repository), []);
  assert.deepEqual(testsRunBy('missing.mjs', repository), []);
});

function reach(sources, changed, options) {
  return Object.fromEntries(reachedFiles(['a.test.mjs'], [changed], repositoryOf(sources), options));
}

test('a test reaches a change through what it loads, what it starts, what those import and what those start in turn', () => {
  const sources = {
    'a.test.mjs': "import './loaded.mjs'; spawn('node', ['one.mjs'], './one.mjs');",
    'one.mjs': "import './two.mjs';",
    'two.mjs': "import './one.mjs'; fork(new URL('./three.mjs', import.meta.url));",
    'three.mjs': '',
    'loaded.mjs': "import './library.mjs';",
    'library.mjs': "readFileSync(new URL('./data.json', import.meta.url));",
    'data.json': '{}',
    'nobody.mjs': '',
  };
  assert.deepEqual(reach(sources, 'three.mjs'), { 'a.test.mjs': ['one.mjs', 'two.mjs', 'three.mjs'] });
  assert.deepEqual(reach(sources, 'library.mjs'), { 'a.test.mjs': ['loaded.mjs', 'library.mjs'] });
  assert.deepEqual(reach(sources, 'data.json'), { 'a.test.mjs': ['loaded.mjs', 'library.mjs', 'data.json'] });
  assert.deepEqual(reach(sources, 'nobody.mjs'), {});
});

test('a program that imports the helper which started it is followed once', () => {
  const sources = {
    'a.test.mjs': "import './helper.mjs';",
    'helper.mjs': "import './shared.mjs'; export const run = () => spawn('node', [new URL('./program.mjs', import.meta.url)]);",
    'program.mjs': "import './helper.mjs';",
    'shared.mjs': '',
  };
  assert.deepEqual(reach(sources, 'program.mjs'), { 'a.test.mjs': ['helper.mjs', 'program.mjs'] });
  assert.deepEqual(reach(sources, 'shared.mjs'), { 'a.test.mjs': ['helper.mjs', 'shared.mjs'] });
});

test('app code counts when a helper loads it directly and is not followed further; a narrow search leaves it out', () => {
  const sources = { 'a.test.mjs': "import './one.mjs';", 'one.mjs': "import './src/app.mjs';", 'src/app.mjs': "import './deep.mjs';", 'src/deep.mjs': '' };
  assert.deepEqual(reach(sources, 'src/app.mjs'), { 'a.test.mjs': ['one.mjs', 'src/app.mjs'] });
  assert.deepEqual(reach(sources, 'src/deep.mjs'), {});
  assert.deepEqual(reach(sources, 'src/app.mjs', { wide: false }), {});
});

test('a folder a test hands to its own walk, or to a helper that lists folders, counts whole; the repository itself does not', () => {
  const walk = 'const walk = (folder) => readdirSync(folder, { withFileTypes: true });';
  const helper = { 'helper.mjs': `export ${walk}`, 'docs/map/page.md': '' };
  const own = { ...helper, 'a.test.mjs': `${walk} walk(path.join(process.cwd(), 'docs'));` };
  const given = { ...helper, 'a.test.mjs': "import { walk } from './helper.mjs'; walk(path.join(process.cwd(), 'docs/map'));" };
  const kept = { ...helper, 'a.test.mjs': "import { walk } from './helper.mjs'; keep(path.join(process.cwd(), 'docs/map')); walk(temp);" };
  const everything = { ...helper, 'a.test.mjs': `${walk} walk(process.cwd());` };
  assert.deepEqual(reach(own, 'docs/map/page.md'), { 'a.test.mjs': ['docs/map/page.md'] });
  assert.deepEqual(reach(given, 'docs/map/page.md'), { 'a.test.mjs': ['docs/map/page.md'] });
  assert.deepEqual(reach(kept, 'docs/map/page.md'), {}, 'the helper is handed another folder');
  assert.deepEqual(reach(everything, 'docs/map/page.md'), {});
});
