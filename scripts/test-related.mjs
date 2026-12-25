#!/usr/bin/env node
// Runs the existing Jest suites that cover what this branch changed: code committed since the merge base
// with origin/main, plus uncommitted and untracked files. A change merged before CI finishes then cannot
// break a test that nobody named.
//
//   node scripts/test-related.mjs [--base <ref>] [--transitive] [extra Jest options]
//
// Node test-runner suites (scripts/*.test.mjs and the like) run too when they changed or import a changed file,
// and those an npm script runs that read package.json or the lockfile run whenever either changed, so a
// version bump meets its pins before merging.
//
// Suites of either kind also run when a changed file is among what they load, start, preload or read by path, however
// far down (scripts/script-references.mjs reads that from the code); a file the branch deleted or renamed counts too.
// A Node suite found that way which CI runs only after a build, a download, Docker or a secret, or never, does not
// start by itself; its name is printed instead.
//
// Jest suites that go through the source folders, such as the one that knows every file that starts a program, run with
// every change below src/: no import and no file name leads to them. For a changed file outside src/ that FLUJO itself
// imports, such as bin/process-tree.mjs, the suites of the files in src/ that import it run too.
//
// First it runs the quick repository checks CI's lint and workflow-contract jobs run (scripts/repository-checks.mjs
// reads them from the CI workflow), so a change to docs, a ceiling or a rule file cannot turn main red either.
//
// By default it runs the changed test files and every test that imports a changed file directly. A core
// file can relate to most of the suite through its importers; --transitive runs all of those (Jest's
// --findRelatedTests), for when the machine is not shared.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { suitesInCi, whyNotHere } from './ci-suites.mjs';
import { LINTED_FOLDERS, WORKFLOW, checkedSuites, plannedChecks, repositoryChecks } from './repository-checks.mjs';
import { reachedFiles, scriptRepository, testsRunBy } from './script-references.mjs';

const require = createRequire(import.meta.url);
const { agyTestMode } = require('./agy-test-mode.cjs');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNNER = path.join(ROOT, 'scripts', 'run-local-jest.cjs');
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /\.test\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_PATHSPECS = ['*.test.ts', '*.test.tsx', '*.test.js', '*.test.jsx', '*.test.mjs', '*.test.cjs'];
const NODE_TEST_PATHSPECS = ['*.test.mjs', '*.test.cjs', '*.test.js'];
const NODE_TEST_IMPORT = `['"]node:test['"]`;
const NODE_TEST_NAME = '[A-Za-z0-9_./-]+\\.test\\.[cm]?js';
const JEST_PATHSPECS = ['*.test.ts', '*.test.tsx', '*.test.js', '*.test.jsx'];
const STARTABLE = /^(?!src\/).+\.(?:[cm]?[jt]s|sh|ps1|cmd|bat)$/;
/** A Jest suite with neither a script's name, an npm script nor a neighbouring import cannot start one, so it is not parsed. */
const MAY_START = `\\.([cm]?js|sh|ps1|cmd|bat)([^[:alnum:]_]|$)|npm|['"\`]\\.\\.?/`;
const WORKFLOW_FOLDER = '.github/workflows';
const LISTS_FILES = 'readdir|globSync|ls-files';
const NAMES_SOURCES = `['"\`]src(/[^'"\`]*)?['"\`]`;
const MANIFESTS = ['package.json', 'package-lock.json'];
const MANIFEST_READ = 'package(-lock)?\\.json';
const BATCH_SIZE = 100;

const lines = (text) => String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function changedPaths({ base = 'origin/main', git }) {
  const mergeBase = git(['merge-base', base, 'HEAD']).trim();
  const changed = [
    ...lines(git(['diff', '--name-only', '--diff-filter=ACMR', mergeBase])),
    ...lines(git(['ls-files', '--others', '--exclude-standard'])),
  ];
  return [...new Set(changed)];
}

/** Files the branch deleted or renamed away. A test can still start or read one by its old path. */
export function removedPaths({ base = 'origin/main', git }) {
  return removedSince(git(['merge-base', base, 'HEAD']).trim(), git);
}

function removedSince(mergeBase, git) {
  return lines(git(['diff', '--name-only', '--no-renames', '--diff-filter=D', mergeBase]));
}

export function changedFiles(options) {
  return changedPaths(options).filter((file) => CODE.test(file));
}

/**
 * A macOS git searches with the system's own pattern engine, which knows no "\b" or "\w": there the pattern silently matches
 * something else, and tests are skipped without a word (#2004). So only what every engine reads the same way goes in.
 */
export function portablePattern(pattern) {
  const [found] = /\\[A-Za-z0-9<>`']/.exec(pattern.replace(/\\[^A-Za-z0-9<>`']/g, '')) ?? [];
  if (found) {
    throw new Error(`git grep -E reads "${found}" differently on macOS than on Linux and Windows, so the pattern ${pattern} would miss files there. `
      + 'Spell it out in scripts/test-related.mjs: ([^[:alnum:]_]|$) for a word end, [[:alnum:]_] for a letter, [[:space:]] for a space, [0-9] for a digit.');
  }
  return pattern;
}

/** The names of the files among `pathspecs` that match one of these extended regular expressions; `options` go to git grep. */
function grepFiles(git, options, patterns, pathspecs) {
  try {
    return lines(git(['grep', ...options, '-E', ...patterns.flatMap((pattern) => ['-e', portablePattern(pattern)]), '--', ...pathspecs]));
  } catch (error) {
    if (error.status !== 1) throw error;
    return [];
  }
}

/** Node suites import their neighbours as `./name.mjs`, which the folder-qualified import name does not match. */
export function neighbourTests(files, git) {
  const byFolder = new Map();
  for (const file of files.filter((candidate) => !TEST_FILE.test(candidate))) {
    const parsed = path.posix.parse(file.replaceAll('\\', '/'));
    byFolder.set(parsed.dir, [...(byFolder.get(parsed.dir) ?? []), parsed.name]);
  }
  return [...byFolder].flatMap(([folder, names]) => grepFiles(git,
    ['--untracked', '-l'], names.map((name) => `['"]\\./${escapeRegExp(name)}(\\.[cm]?[jt]sx?)?['"]`),
    NODE_TEST_PATHSPECS.map((spec) => `:(glob)${folder ? `${folder}/` : ''}${spec}`)));
}

/**
 * Suites for Node's own test runner, which Jest never runs: changed ones, ones that import a changed file and, when
 * package.json or the lockfile changed, the ones an npm script runs that read them (such as pins on reviewed
 * package versions). Suites only workflows name are left out: they need a build or a packed install first.
 */
function importingNodeTests(paths, suites, git) {
  const code = paths.filter((file) => CODE.test(file));
  const picked = new Set([...directTests(code, git), ...neighbourTests(code, git)].filter((file) => suites.has(file)));
  if (paths.some((file) => MANIFESTS.includes(file))) {
    const scripted = new Set(grepFiles(git, ['-h', '-o'], [NODE_TEST_NAME], ['package.json']));
    for (const file of grepFiles(git, ['--untracked', '-l'], [MANIFEST_READ], NODE_TEST_PATHSPECS)) {
      if (suites.has(file) && scripted.has(file)) picked.add(file);
    }
  }
  return picked;
}

/** This checkout's files and what they use, for scripts/script-references.mjs. The removed files among `paths` count as empty. */
export function checkout(paths, git, root = ROOT) {
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return '';
    }
  };
  return scriptRepository({ files: [...lines(git(['ls-files'])), ...paths], read });
}

/**
 * The Node suites this branch touches: the ones importingNodeTests names, and the ones that reach a changed file in any
 * other way (reachedFiles). `through` says how each of the latter gets there; `leftOut` holds those CI does not run in
 * a plain checkout, with the reason; `wrappers` holds the Jest suites that run one of those as their own test, which
 * have to run in its place. --transitive does not widen this.
 * @param {string[]} paths changed files, the removed ones included
 * @param {ReturnType<typeof checkout>} [shared] an existing checkout() of these paths, so its files are parsed once
 * @returns {{ run: string[], through: Map<string, string[]>, leftOut: { suite: string, why: string, chain: string[] }[], wrappers: Map<string, string[]> }}
 */
export function nodeSelection(paths, git, root = ROOT, shared = undefined) {
  const suites = new Set(grepFiles(git, ['--untracked', '-l'], [NODE_TEST_IMPORT], NODE_TEST_PATHSPECS));
  if (!suites.size) return { run: [], through: new Map(), leftOut: [], wrappers: new Map() };
  const repository = shared ?? checkout(paths, git, root);
  const run = importingNodeTests(paths, suites, git);
  const changed = paths.filter((file) => !MANIFESTS.includes(file));
  const through = reachedFiles([...suites].filter((suite) => !run.has(suite)), changed, repository);
  const leftOut = [];
  const wrappers = new Map();
  if (through.size) {
    const { read, exists, inFolder } = repository;
    const ciSuites = suitesInCi(inFolder(WORKFLOW_FOLDER).map(read), JSON.parse(read('package.json') || '{}').scripts ?? {},
      { exists, testsRunBy: (script) => testsRunBy(script, repository) });
    const wrapperOf = jestWrappers(git, repository);
    for (const [suite, chain] of [...through]) {
      const why = whyNotHere(suite, ciSuites);
      if (why === null) run.add(suite);
      else {
        const wrapper = wrapperOf.get(suite);
        if (wrapper) wrappers.set(wrapper, [suite, ...chain]);
        else leftOut.push({ suite, why, chain });
        through.delete(suite);
      }
    }
  }
  return { run: [...run].sort(), through, leftOut, wrappers };
}

/** Node suites that a Jest suite runs with `node --test`, each with that Jest suite. */
function jestWrappers(git, { references }) {
  const wrappers = new Map();
  for (const file of grepFiles(git, ['--untracked', '-l'], [`['"]--test['"]`], JEST_PATHSPECS)) {
    for (const suite of references(file).testsRun) wrappers.set(suite, file);
  }
  return wrappers;
}

export function nodeTests(paths, git, root = ROOT, shared = undefined) {
  return nodeSelection(paths, git, root, shared).run;
}

/**
 * Jest suites that do not import a change but start, preload or load a script that is or uses one, or read a changed
 * file by path. Jest's own import search never follows those paths.
 * @param {string[]} paths changed files, the removed ones included
 */
export function startedJestTests(paths, git, root = ROOT, shared = undefined) {
  const changed = paths.filter((file) => !TEST_FILE.test(file) && !MANIFESTS.includes(file));
  if (!changed.length) return new Map();
  const names = [...new Set(changed.map((file) => `['"\`/ ]${escapeRegExp(path.posix.basename(file))}`))];
  const patterns = changed.some((file) => STARTABLE.test(file)) ? [MAY_START] : [];
  const importing = new Set(directTests(paths.filter((file) => CODE.test(file)), git));
  const suites = batches([...patterns, ...names])
    .flatMap((batch) => grepFiles(git, ['--untracked', '-l'], batch, JEST_PATHSPECS));
  return reachedFiles([...new Set(suites)].filter((file) => !importing.has(file)), changed, shared ?? checkout(paths, git, root), { wide: false });
}

/**
 * The end of an import path that names this file, folder included, since tests import from outside it and many
 * folders share names like `tools`: `shared/AllowanceBar`, `workspaces/route`, `components/Chat` for an index.
 */
export function importName(file) {
  const parsed = path.posix.parse(file.replaceAll('\\', '/'));
  const folders = parsed.dir.split('/').filter(Boolean);
  if (parsed.name === 'index') return folders.slice(-2).join('/');
  return [...folders.slice(-1), parsed.name].join('/');
}

/** An extended regular expression matching a quoted import path that ends in this name. */
export function importPattern(name) {
  return `['"\`/]${escapeRegExp(name)}(\\.[cm]?[jt]sx?)?(/index(\\.[cm]?[jt]sx?)?)?['"\`]`;
}

const importPatterns = (sources) => [...new Set(sources.map(importName))].map(importPattern);

export function directTests(files, git) {
  const changedTests = files.filter((file) => TEST_FILE.test(file));
  const sources = files.filter((file) => !TEST_FILE.test(file));
  if (!sources.length) return changedTests;
  return [...new Set([...changedTests, ...grepFiles(git, ['-l'], importPatterns(sources), TEST_PATHSPECS)])];
}

/** Jest suites that go through the source folders themselves. A file can turn them red by being there, or by being gone. */
export function sourceFolderTests(paths, git) {
  if (!paths.some((file) => file.startsWith('src/'))) return [];
  return grepFiles(git, ['--untracked', '-l', '--all-match'], [LISTS_FILES, NAMES_SOURCES], JEST_PATHSPECS);
}

/** Jest suites that import a file in src/ which imports one of these files from outside src/. */
export function testsBehindSources(files, git) {
  const outside = files.filter((file) => !file.startsWith('src/') && !TEST_FILE.test(file));
  if (!outside.length) return [];
  return directTests(grepFiles(git, ['--untracked', '-l'], importPatterns(outside), ['src']), git);
}

/** What the narrowed ESLint run needs: files deleted or renamed away since the merge base, and files importing a changed one. */
export function lintScope({ mergeBase, paths, git }) {
  const removed = removedSince(mergeBase, git);
  const sources = paths.filter((file) => CODE.test(file));
  if (!sources.length) return { removed, importers: [] };
  return { removed, importers: grepFiles(git, ['--untracked', '-l'], importPatterns(sources), LINTED_FOLDERS) };
}

export function testFiles(listing) {
  return [...new Set(lines(listing).filter((line) => TEST_FILE.test(line)))];
}

/**
 * Jest suites whose entire file skips itself unless a specific environment
 * setting or host platform is active. `test-related` omits them while their
 * prerequisite is absent so `scripts/run-local-jest.cjs` keeps its strict
 * zero-assertion guard intact without failing green branches (#1754). When
 * the prerequisite IS active, `test-related` includes them as normal.
 */
export const OPT_IN_JEST_SUITES = [
  {
    file: '__tests__/approvals/realShell.test.ts',
    enabled: (_env, platform) => platform !== 'win32',
    requires: 'a POSIX host',
  },
  {
    file: '__tests__/enduringAgents/goalAcceptance.test.ts',
    enabled: (env) => ['offline', 'live'].includes(env.PERSONA_GOAL_ACCEPTANCE_MODE ?? ''),
    requires: 'PERSONA_GOAL_ACCEPTANCE_MODE=offline|live',
  },
  {
    file: '__tests__/enduringAgents/goalEnduranceAcceptance.test.ts',
    enabled: (env) => ['bootstrap', 'crash-after-effect', 'recover'].includes(env.PERSONA_GOAL_ENDURANCE_PHASE ?? ''),
    requires: 'PERSONA_GOAL_ENDURANCE_PHASE=bootstrap|crash-after-effect|recover',
  },
  {
    file: '__tests__/enduringAgents/memoryScanPerf.test.ts',
    enabled: (env) => env.FLUJO_PERF_TESTS === '1',
    requires: 'FLUJO_PERF_TESTS=1',
  },
  {
    file: '__tests__/enduringAgents/memorySemanticRecallPerf.test.ts',
    enabled: (env) => env.FLUJO_PERF_TESTS === '1',
    requires: 'FLUJO_PERF_TESTS=1',
  },
  {
    file: '__tests__/fleet/machines/runpodLive.test.ts',
    enabled: (env) => Boolean(env.FLUJO_RUNPOD_LIVE_KEY_FILE),
    requires: 'FLUJO_RUNPOD_LIVE_KEY_FILE (a file with a RunPod key; it spends about $0.01)',
  },
  {
    file: '__tests__/flow/nativeOriginalHost.live.test.ts',
    enabled: (env) => Boolean(env.FLUJO_LIVE_CODEX_ORIGINAL_RECEIPT),
    requires: 'FLUJO_LIVE_CODEX_ORIGINAL_RECEIPT',
  },
  {
    file: '__tests__/mcp/isolatedMcpContainerSource.test.ts',
    enabled: (env) => env.FLUJO_RUN_ISOLATION_SOURCE_PROBE === '1',
    requires: 'FLUJO_RUN_ISOLATION_SOURCE_PROBE=1',
  },
  {
    file: '__tests__/model/antigravityCliIntegration.test.ts',
    enabled: (env) => agyTestMode(env) !== 'skip',
    requires: 'FLUJO_TEST_AGY=checked (or a GitHub-hosted runner)',
  },
  {
    file: '__tests__/model/codexAppServerProcess.live.test.ts',
    enabled: (env) => Boolean(env.FLUJO_LIVE_CODEX_PATH && env.FLUJO_LIVE_CODEX_HOME && env.FLUJO_LIVE_CODEX_RECEIPT),
    requires: 'FLUJO_LIVE_CODEX_PATH, FLUJO_LIVE_CODEX_HOME and FLUJO_LIVE_CODEX_RECEIPT',
  },
  {
    file: '__tests__/model/codexNativeQualification.live.test.ts',
    enabled: (env) => Boolean(env.FLUJO_LIVE_CODEX_CATALOG && env.FLUJO_LIVE_CODEX_RECEIPT),
    requires: 'FLUJO_LIVE_CODEX_CATALOG and FLUJO_LIVE_CODEX_RECEIPT',
  },
  {
    file: '__tests__/model/codexOrdinary.live.test.ts',
    enabled: (env) => Boolean(env.FLUJO_CODEX_ORDINARY_ACCEPTANCE_ROOT) && env.FLUJO_CODEX_ORDINARY_ACCEPTANCE === '1',
    requires: 'FLUJO_CODEX_ORDINARY_ACCEPTANCE=1 and FLUJO_CODEX_ORDINARY_ACCEPTANCE_ROOT',
  },
  {
    file: '__tests__/model/codexUserInput.live.test.ts',
    enabled: (env) => Boolean(env.FLUJO_CODEX_USER_INPUT_ACCEPTANCE_ROOT) && env.FLUJO_CODEX_USER_INPUT_ACCEPTANCE === '1',
    requires: 'FLUJO_CODEX_USER_INPUT_ACCEPTANCE=1 and FLUJO_CODEX_USER_INPUT_ACCEPTANCE_ROOT',
  },
  {
    file: '__tests__/model/conversationRecovery.live.test.ts',
    enabled: (env) => Boolean(env.FLUJO_RECOVERY_ACCEPTANCE_ROOT) && env.FLUJO_RECOVERY_ACCEPTANCE === '1',
    requires: 'FLUJO_RECOVERY_ACCEPTANCE=1 and FLUJO_RECOVERY_ACCEPTANCE_ROOT',
  },
  {
    file: '__tests__/mcp/sandboxShutdownPaths.test.ts',
    enabled: (_env, platform) => platform !== 'win32',
    requires: 'a POSIX host',
  },
  {
    file: '__tests__/mcp/bashNpmRunEnv.test.ts',
    enabled: (_env, platform) => platform === 'win32',
    requires: 'a Windows host',
  },
];

/** Splits selected Jest suites into runnable ones and opt-in/platform-gated ones whose prerequisites are unset. */
export function partitionRunnableJestTests(
  candidates,
  { root = ROOT, env = process.env, platform = process.platform, suites = OPT_IN_JEST_SUITES } = {},
) {
  const key = (base, file) => (platform === 'win32'
    ? path.win32.resolve(base, file).toLowerCase()
    : path.posix.resolve(base, file));
  const roots = [root];
  if (root === ROOT) {
    try {
      const physical = realpathSync.native(root);
      if (physical !== root) roots.push(physical);
    } catch { /* ignore */ }
  }
  const rules = new Map();
  for (const suite of suites) {
    for (const base of roots) rules.set(key(base, suite.file), suite);
  }
  const runnable = [];
  const skipped = [];
  for (const file of candidates) {
    const rule = rules.get(key(root, file));
    if (rule && !rule.enabled(env, platform)) {
      skipped.push({ file, suite: rule.file, requires: rule.requires });
    } else {
      runnable.push(file);
    }
  }
  return { runnable, skipped };
}

/** Keeps only the files Jest itself would run, as Jest names them. */
export function jestOwn(candidates, jestList, root = ROOT, platform = process.platform) {
  const key = (file) => (platform === 'win32' ? path.win32.resolve(root, file).toLowerCase() : path.posix.resolve(root, file));
  const wanted = new Set(candidates.map(key));
  return jestList.filter((file) => wanted.has(key(file)));
}

export function batches(items, size = BATCH_SIZE) {
  const out = [];
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size));
  return out;
}

export function parseArgs(argv) {
  const options = { base: 'origin/main', transitive: false, jestArgs: [] };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--transitive') options.transitive = true;
    else if (argv[index] === '--base') {
      if (!argv[index + 1]) throw new Error('--base needs a git ref, such as origin/main.');
      options.base = argv[index + 1];
      index += 1;
    } else options.jestArgs.push(argv[index]);
  }
  return options;
}

function listTests(extra) {
  const result = spawnSync(process.execPath, [RUNNER, '--listTests', ...extra],
    { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`Jest could not list its tests:\n${result.stdout ?? ''}${result.stderr ?? ''}`);
  return testFiles(result.stdout);
}

/** Plain lines for the suites found through other files, and for the ones that must not start by themselves. */
export function describeStarted(through, leftOut) {
  const out = [];
  if (through.size) {
    out.push(`${through.size} of them do not import a changed file but reach one through other files or by path:`);
    for (const [suite, chain] of through) out.push(`  - ${suite} (through ${chain.join(' > ')})`);
  }
  if (leftOut.length) {
    out.push(`NOT run: ${leftOut.length} more Node test file(s) reach a changed file but do not run in a plain checkout:`);
    for (const { suite, why, chain } of leftOut) out.push(`  - ${suite} (${why}; through ${chain.join(' > ')})`);
  }
  return out;
}

async function main(argv = process.argv.slice(2)) {
  const { base, transitive, jestArgs } = parseArgs(argv);
  const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const paths = changedPaths({ base, git });
  const removed = removedPaths({ base, git });
  const touched = [...new Set([...paths, ...removed])];
  const mergeBase = git(['merge-base', base, 'HEAD']).trim();
  const checksFailed = await repositoryChecks({ paths, mergeBase, ...lintScope({ mergeBase, paths, git }) });
  const files = paths.filter((file) => CODE.test(file));
  const removedCode = removed.filter((file) => CODE.test(file));
  const repository = checkout(touched, git);
  const { run: covering, through, leftOut, wrappers } = nodeSelection(touched, git, ROOT, repository);
  const started = new Map([...startedJestTests(touched, git, ROOT, repository), ...wrappers]);
  const checked = new Set(checkedSuites(plannedChecks(readFileSync(path.join(ROOT, WORKFLOW), 'utf8'), paths)));
  const suites = covering.filter((suite) => !checked.has(suite));
  if (!files.length && !removedCode.length && !covering.length && !leftOut.length && !started.size) {
    console.log(`No code changed since ${base}, so no test relates to this branch.`);
    return checksFailed ? 1 : 0;
  }
  let selected = [];
  if (files.length || removedCode.length || started.size) {
    const throughSources = [...sourceFolderTests(touched, git), ...testsBehindSources([...files, ...removedCode], git)];
    const own = started.size || removedCode.length || throughSources.length || !transitive ? listTests([]) : [];
    const direct = jestOwn([...directTests([...(transitive ? [] : files), ...removedCode], git), ...throughSources], own);
    const related = transitive && files.length ? listTests(['--findRelatedTests', ...files]) : [];
    selected = [...new Set([...related, ...direct, ...jestOwn([...started.keys()], own)])];
  }
  const { runnable: tests, skipped } = partitionRunnableJestTests(selected);
  console.log(`${files.length} changed${removedCode.length ? ` and ${removedCode.length} deleted or renamed` : ''} code file(s) since ${base}; ${tests.length} ${transitive ? 'related' : 'covering'} Jest file(s) and ${suites.length} Node test file(s).`);
  if (suites.length < covering.length) console.log(`${covering.length - suites.length} more Node test file(s) already ran in the repository checks above.`);
  for (const line of describeStarted(new Map([...started, ...through]), leftOut)) console.log(line);
  if (skipped.length) {
    console.log(`Skipping ${skipped.length} opt-in/platform-gated Jest suite(s) whose prerequisites are not active:`);
    for (const item of skipped) console.log(`  - ${item.suite} (requires ${item.requires})`);
  }
  let failed = 0;
  for (const batch of batches(tests)) {
    const run = spawnSync(process.execPath, [RUNNER, ...jestArgs, ...batch], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
    if (run.status !== 0) failed += 1;
  }
  for (const batch of batches(suites)) {
    const run = spawnSync(process.execPath, ['--test', ...batch], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
    if (run.status !== 0) failed += 1;
  }
  if (checksFailed) console.log(`\n${checksFailed} repository check(s) failed; what fixes them is printed above the tests.`);
  return failed || checksFailed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
