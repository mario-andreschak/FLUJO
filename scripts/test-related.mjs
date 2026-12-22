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
// Suites of either kind also run when a script they start or preload is a changed file or uses one, however far
// down (scripts/script-references.mjs reads that from the code). A Node suite found that way which CI runs only
// after a build, a download, Docker or a secret, or never, does not start by itself; its name is printed instead.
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
import { reachedThroughStarts } from './script-references.mjs';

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
const JEST_TEST = /\.test\.[jt]sx?$/;
const STARTABLE = /^(?!src\/).+\.[cm]?js$/;
/** A Jest suite with neither a script's name nor a neighbouring import cannot start one, so it is not parsed. */
const MAY_START = /\.[cm]?js\b|['"`]\.\.?\//;
const WORKFLOW_FOLDER = '.github/workflows';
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

export function changedFiles(options) {
  return changedPaths(options).filter((file) => CODE.test(file));
}

function grepFiles(git, args, pathspecs) {
  try {
    return lines(git(['grep', ...args, '--', ...pathspecs]));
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
    ['--untracked', '-l', '-E', ...names.flatMap((name) => ['-e', `['"]\\./${escapeRegExp(name)}(\\.[cm]?[jt]sx?)?['"]`])],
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
    const scripted = new Set(grepFiles(git, ['-h', '-o', '-E', NODE_TEST_NAME], ['package.json']));
    for (const file of grepFiles(git, ['--untracked', '-l', '-E', MANIFEST_READ], NODE_TEST_PATHSPECS)) {
      if (suites.has(file) && scripted.has(file)) picked.add(file);
    }
  }
  return picked;
}

/** What scripts/script-references.mjs needs to follow paths: this checkout's files and their content. */
function checkout(paths, git, root) {
  const files = new Set([...lines(git(['ls-files'])), ...paths]);
  const read = (file) => {
    try {
      return readFileSync(path.join(root, file), 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return '';
    }
  };
  return { files, read, exists: (file) => files.has(file) };
}

/**
 * The Node suites this branch touches: the ones importingNodeTests names, and the ones that start or preload a script
 * that is or uses a changed file, or read another changed file by path. `through` says how each of the latter gets
 * there; `leftOut` holds those CI does not run in a plain checkout, with the reason. --transitive does not widen this.
 * @returns {{ run: string[], through: Map<string, string[]>, leftOut: { suite: string, why: string }[] }}
 */
export function nodeSelection(paths, git, root = ROOT) {
  const suites = new Set(grepFiles(git, ['--untracked', '-l', '-E', NODE_TEST_IMPORT], NODE_TEST_PATHSPECS));
  if (!suites.size) return { run: [], through: new Map(), leftOut: [] };
  const run = importingNodeTests(paths, suites, git);
  const { files, read, exists } = checkout(paths, git, root);
  const changed = paths.filter((file) => !MANIFESTS.includes(file));
  const through = reachedThroughStarts([...suites].filter((suite) => !run.has(suite)), changed, { read, exists, fixtures: true });
  const leftOut = [];
  if (through.size) {
    const workflows = [...files].filter((file) => path.posix.dirname(file) === WORKFLOW_FOLDER).map(read);
    const ciSuites = suitesInCi(workflows, JSON.parse(read('package.json') || '{}').scripts ?? {});
    for (const suite of [...through.keys()]) {
      const why = whyNotHere(suite, ciSuites);
      if (why === null) run.add(suite);
      else {
        leftOut.push({ suite, why });
        through.delete(suite);
      }
    }
  }
  return { run: [...run].sort(), through, leftOut };
}

export function nodeTests(paths, git, root = ROOT) {
  return nodeSelection(paths, git, root).run;
}

/** Jest suites that do not import a change but start or preload a script that is or uses one. Jest never follows those paths. */
export function startedJestTests(paths, git, root = ROOT) {
  const changed = paths.filter((file) => STARTABLE.test(file));
  if (!changed.length) return new Map();
  const importing = new Set(directTests(paths.filter((file) => CODE.test(file)), git));
  const { files, read, exists } = checkout(paths, git, root);
  const suites = [...files].filter((file) => JEST_TEST.test(file) && !importing.has(file) && MAY_START.test(read(file)));
  return reachedThroughStarts(suites, changed, { read, exists });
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

export function directTests(files, git) {
  const changedTests = files.filter((file) => TEST_FILE.test(file));
  const sources = files.filter((file) => !TEST_FILE.test(file));
  if (!sources.length) return changedTests;
  const patterns = [...new Set(sources.map(importName))].flatMap((name) => ['-e', importPattern(name)]);
  let importers = '';
  try {
    importers = git(['grep', '-l', '-E', ...patterns, '--', ...TEST_PATHSPECS]);
  } catch (error) {
    if (error.status !== 1) throw error;
  }
  return [...new Set([...changedTests, ...lines(importers)])];
}

/** What the narrowed ESLint run needs: files deleted or renamed away since the merge base, and files importing a changed one. */
export function lintScope({ mergeBase, paths, git }) {
  const removed = lines(git(['diff', '--name-only', '--no-renames', '--diff-filter=D', mergeBase]));
  const sources = paths.filter((file) => CODE.test(file));
  if (!sources.length) return { removed, importers: [] };
  const patterns = [...new Set(sources.map(importName))].flatMap((name) => ['-e', importPattern(name)]);
  return { removed, importers: grepFiles(git, ['--untracked', '-l', '-E', ...patterns], LINTED_FOLDERS) };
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
    requires: 'FLUJO_TEST_AGY (or a GitHub-hosted runner)',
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
    file: '__tests__/flow/nativeArchiveFifo.test.ts',
    enabled: (_env, platform) => platform !== 'win32',
    requires: 'a POSIX host',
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

/** Plain lines for the suites found through a script they start, and for the ones that must not start by themselves. */
export function describeStarted(through, leftOut) {
  const out = [];
  if (through.size) {
    out.push(`${through.size} of them start or read a changed file by path instead of importing it:`);
    for (const [suite, chain] of through) out.push(`  - ${suite} (through ${chain.join(' > ')})`);
  }
  if (leftOut.length) {
    out.push(`NOT run: ${leftOut.length} more Node test file(s) reach a change the same way but do not run in a plain checkout:`);
    for (const { suite, why } of leftOut) out.push(`  - ${suite} (${why})`);
  }
  return out;
}

async function main(argv = process.argv.slice(2)) {
  const { base, transitive, jestArgs } = parseArgs(argv);
  const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const paths = changedPaths({ base, git });
  const mergeBase = git(['merge-base', base, 'HEAD']).trim();
  const checksFailed = await repositoryChecks({ paths, mergeBase, ...lintScope({ mergeBase, paths, git }) });
  const files = paths.filter((file) => CODE.test(file));
  const { run: covering, through, leftOut } = nodeSelection(paths, git);
  const checked = new Set(checkedSuites(plannedChecks(readFileSync(path.join(ROOT, WORKFLOW), 'utf8'), paths)));
  const suites = covering.filter((suite) => !checked.has(suite));
  if (!files.length && !covering.length && !leftOut.length) {
    console.log(`No code changed since ${base}, so no test relates to this branch.`);
    return checksFailed ? 1 : 0;
  }
  let selected = [];
  const started = startedJestTests(paths, git);
  if (files.length) {
    const own = started.size || !transitive ? listTests([]) : [];
    const related = transitive ? listTests(['--findRelatedTests', ...files]) : jestOwn(directTests(files, git), own);
    selected = [...new Set([...related, ...jestOwn([...started.keys()], own)])];
  }
  const { runnable: tests, skipped } = partitionRunnableJestTests(selected);
  console.log(`${files.length} changed code file(s) since ${base}; ${tests.length} ${transitive ? 'related' : 'directly covering'} Jest file(s) and ${suites.length} Node test file(s).`);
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
