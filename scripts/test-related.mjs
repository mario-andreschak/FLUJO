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
// First it runs the quick repository checks CI's lint and workflow-contract jobs run (scripts/repository-checks.mjs
// reads them from the CI workflow), so a change to docs, a ceiling or a rule file cannot turn main red either.
//
// By default it runs the changed test files and every test that imports a changed file directly. A core
// file can relate to most of the suite through its importers; --transitive runs all of those (Jest's
// --findRelatedTests), for when the machine is not shared.
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { repositoryChecks } from './repository-checks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNNER = path.join(ROOT, 'scripts', 'run-local-jest.cjs');
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /\.test\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_PATHSPECS = ['*.test.ts', '*.test.tsx', '*.test.js', '*.test.jsx', '*.test.mjs', '*.test.cjs'];
const NODE_TEST_PATHSPECS = ['*.test.mjs', '*.test.cjs', '*.test.js'];
const NODE_TEST_IMPORT = `['"]node:test['"]`;
const NODE_TEST_NAME = '[A-Za-z0-9_./-]+\\.test\\.[cm]?js';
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
 * --transitive does not widen this selection.
 */
export function nodeTests(paths, git) {
  const suites = new Set(grepFiles(git, ['--untracked', '-l', '-E', NODE_TEST_IMPORT], NODE_TEST_PATHSPECS));
  if (!suites.size) return [];
  const code = paths.filter((file) => CODE.test(file));
  const picked = new Set([...directTests(code, git), ...neighbourTests(code, git)].filter((file) => suites.has(file)));
  if (paths.some((file) => MANIFESTS.includes(file))) {
    const scripted = new Set(grepFiles(git, ['-h', '-o', '-E', NODE_TEST_NAME], ['package.json']));
    for (const file of grepFiles(git, ['--untracked', '-l', '-E', MANIFEST_READ], NODE_TEST_PATHSPECS)) {
      if (suites.has(file) && scripted.has(file)) picked.add(file);
    }
  }
  return [...picked].sort();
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
  return { removed, importers: grepFiles(git, ['--untracked', '-l', '-E', ...patterns], ['src', '__tests__', 'scripts']) };
}

export function testFiles(listing) {
  return [...new Set(lines(listing).filter((line) => TEST_FILE.test(line)))];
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

async function main(argv = process.argv.slice(2)) {
  const { base, transitive, jestArgs } = parseArgs(argv);
  const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const paths = changedPaths({ base, git });
  const mergeBase = git(['merge-base', base, 'HEAD']).trim();
  const checksFailed = await repositoryChecks({ paths, mergeBase, ...lintScope({ mergeBase, paths, git }) });
  const files = paths.filter((file) => CODE.test(file));
  const suites = nodeTests(paths, git);
  if (!files.length && !suites.length) {
    console.log(`No code changed since ${base}, so no test relates to this branch.`);
    return checksFailed ? 1 : 0;
  }
  let tests = [];
  if (files.length) tests = transitive ? listTests(['--findRelatedTests', ...files]) : jestOwn(directTests(files, git), listTests([]));
  console.log(`${files.length} changed code file(s) since ${base}; ${tests.length} ${transitive ? 'related' : 'directly covering'} Jest file(s) and ${suites.length} Node test file(s).`);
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
