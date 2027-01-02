#!/usr/bin/env node
// The quick repository checks that CI's lint and workflow-contract jobs run, read from the CI workflow itself so a
// check added there also runs before merging. `node scripts/test-related.mjs` runs them before the tests; alone:
//
//   node scripts/repository-checks.mjs [--base <ref>]
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import YAML from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WORKFLOW = '.github/workflows/verify.yml';
export const JOBS = ['lint', 'workflow-contract'];

/** The folders `npm run lint:all` passes to ESLint, so a folder added there is linted before merging too. */
export function lintedFolders(packageJson) {
  const [tool, ...args] = String(packageJson.scripts?.['lint:all'] ?? '').trim().split(/\s+/);
  const folders = args.filter((arg) => !arg.startsWith('-'));
  if (tool !== 'eslint' || !folders.length) {
    throw new Error('package.json "lint:all" must be `eslint <folders> <options>`. Restore that form, or teach scripts/repository-checks.mjs to read the new one.');
  }
  return folders;
}

export const LINTED_FOLDERS = lintedFolders(JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LINTED = new RegExp(`^(?:${LINTED_FOLDERS.map(escapeRegExp).join('|')})/.+\\.(?:[cm]?[jt]sx?)$`);
const LINT_SETUP = /^(?:eslint\.config\.mjs|eslint-suppressions\.json|package-lock\.json|tooling\/eslint-plugin-flujo\/)/;
/** Past this many files one command line gets too long for Windows, and linting everything takes about as long. */
export const MAX_LINTED_FILES = 300;
/** Step settings and shell syntax this script cannot follow, so CI might run such a command differently than it would. */
const STEP_SETTINGS = ['working-directory', 'shell', 'env', 'if', 'continue-on-error'];
const SHELL_SYNTAX = /\$\{\{|[|;]|\\$|^cd\s|^[A-Za-z_]\w*=/;

/** CI commands in those jobs that do not run before merging, each with the reason. Matched by how the command starts. */
export const LEFT_OUT = [
  { command: 'npm ci', why: 'installs packages, which this checkout already has' },
  { command: 'node scripts/verify-ci-node.mjs', why: "checks the exact Node build on CI's machine" },
  { command: 'npm run test:checks', why: 'takes minutes; test-related runs the suites among them that this branch touches' },
  { command: 'npm run check:formal', why: 'needs Java and the TLA+ tools; run it yourself when you change how conversation saves heal' },
];

/** CI commands that run before merging on this branch's changed files only, since the whole repository takes minutes. */
export const NARROWED = [
  {
    command: 'npm run lint:all',
    label: 'ESLint on the changed files and their importers',
    narrow: (paths, { removed = [], importers = [] } = {}) => {
      if (paths.some((file) => LINT_SETUP.test(file))) return { all: 'the lint setup changed' };
      if (removed.length) return { all: 'files were deleted or renamed, so their importers may break' };
      const files = [...new Set([...paths, ...importers])].filter((file) => LINTED.test(file));
      if (!files.length) return null;
      if (files.length > MAX_LINTED_FILES) return { all: `${files.length} files changed or import a changed file` };
      return {
        command: `npx eslint --max-warnings=0 --no-warn-ignored <${files.length} file(s)>`,
        argv: [process.execPath, path.join(ROOT, 'node_modules', 'eslint', 'bin', 'eslint.js'), '--max-warnings=0', '--no-warn-ignored', ...files],
      };
    },
    fix: 'Fix what ESLint names; each rule\'s message says how. A real exception goes on its line: // eslint-disable-next-line <rule> -- <why>.',
  },
];

/** What `npm run typecheck` reads: TypeScript, the JavaScript and JSON it imports, the packages' own types and the settings. */
const TYPED = /\.[cm]?[jt]sx?$|^(?:tsconfig[^/]*\.json|package(?:-lock)?\.json|(?:src|__tests__|githubpages|scripts)\/.+\.json)$/;

/** Checks CI runs inside slower jobs that are quick here, when the branch changed what they guard. */
export const WHEN_CHANGED = [
  {
    command: 'npm run typecheck',
    applies: (paths) => paths.some((file) => TYPED.test(file)),
    fix: 'Fix the type errors it names, in the tests too: a test that no longer fits the code it calls turns main red as well (#1984). Never silence one with a cast.',
  },
  {
    command: 'npm run check:routes',
    applies: (paths) => paths.some((file) => /^src\/app\/(?:api\/|(?:.+\/)?route\.ts$)/.test(file) || file === 'docs/api-reference/routes.md'),
    fix: 'Run `node scripts/generate-api-inventory.mjs` to rewrite docs/api-reference/routes.md, and give a new route its unlock gate, user kind and record ids.',
  },
];

/** What to do when a check fails, in plain words, with the command that fixes it where there is one. */
export const FIXES = {
  'npm run lint:ratchet': 'Fix the new lint problems instead of suppressing them; `npm run lint:prune` removes entries that are no longer needed.',
  'npm run check:hotspots': 'A file that shrank: run `npm run check:hotspots -- --write`. A file that grew: move the new code into its own module.',
  'npm run check:boundaries': 'Pass what the code needs in as a parameter, or move the shared part into its own module, as the message above says.',
  'npm run check:unused': 'Delete what it names, together with its tests, a text in every language. Something loaded by its name or path: add it to knip.jsonc with the reason. A hint: take the entry out of knip.jsonc.',
  'npm run check:repo-hygiene': 'Move run records, proof screenshots and handovers out of the repository ("Repository hygiene" in AGENTS.md).',
  'npm run check:feature-map': 'Add or fix the page\'s entry in docs/feature-map/.',
  'npm run check:dependency-engines': 'Pick a version that runs on every Node version in package.json "engines", or hold the update in scripts/dependency-holds.json.',
  'npm run check:corrections': 'Fix the rule file in docs/corrections/ that it names; `npm run check:corrections -- --list` shows every rule and its check.',
  'npm run check:browser-checks': 'In a TypeScript file under e2e/, load an .mjs file that imports something itself with `await import()`, as e2e/support/flujo.ts does.',
  'npm run test:dependency-glob': 'Review what changed in the Next lint adapter, then move the reviewed pin in scripts/next-lint-glob.test.mjs.',
};

/** Every command the named jobs run, one per entry: multi-line steps and `&&` chains are split. */
export function workflowCommands(workflowText, jobs = JOBS) {
  const workflow = YAML.parse(workflowText) ?? {};
  const commands = [];
  for (const name of jobs) {
    const job = workflow.jobs?.[name];
    if (!job) throw new Error(`${WORKFLOW} has no "${name}" job any more. Update JOBS in scripts/repository-checks.mjs to the jobs that run its quick checks.`);
    for (const step of job.steps ?? []) {
      if (typeof step?.run !== 'string') continue;
      const setting = STEP_SETTINGS.find((key) => key in step);
      if (setting) throw new Error(`The "${name}" job's step "${step.name ?? step.run}" uses "${setting}", which scripts/repository-checks.mjs cannot follow. Move that into an npm script, or teach the script to handle it.`);
      for (const line of step.run.split(/\r?\n|&&/)) {
        const command = line.trim();
        if (!command || command.startsWith('#')) continue;
        if (SHELL_SYNTAX.test(command)) throw new Error(`The "${name}" job runs \`${command}\`, whose shell syntax scripts/repository-checks.mjs cannot run the same way on every machine. Move it into an npm script, or teach the script to handle it.`);
        commands.push(command);
      }
    }
  }
  return [...new Set(commands)];
}

const leftOut = (command) => LEFT_OUT.find((entry) => command === entry.command || command.startsWith(`${entry.command} `));

/**
 * The checks to run before merging: every quick command of the CI jobs, the narrowed ones on this branch's files,
 * and the WHEN_CHANGED ones whose files changed. A command CI gains later runs here too unless LEFT_OUT names it.
 * @param {string} workflowText
 * @param {string[]} paths files changed on this branch, from the repository root
 * @param {{ removed?: string[], importers?: string[] }} [lint] files the branch deleted or renamed away, and files importing a changed one
 * @returns {{ label: string, command: string, argv?: string[], fix: string }[]}
 */
export function plannedChecks(workflowText, paths, lint = {}) {
  const checks = [];
  for (const command of workflowCommands(workflowText)) {
    if (leftOut(command)) continue;
    const narrowed = NARROWED.find((entry) => entry.command === command);
    if (narrowed) {
      const local = narrowed.narrow(paths, lint);
      if (local?.all) checks.push({ label: `${command} (${local.all})`, command, fix: narrowed.fix });
      else if (local) checks.push({ label: narrowed.label, ...local, fix: narrowed.fix });
      continue;
    }
    const suites = command.startsWith('node --test ') ? command.split(/\s+/).slice(2).length : 0;
    checks.push({
      label: suites > 1 ? `node --test (${suites} suites)` : command,
      command,
      fix: FIXES[command] ?? (suites
        ? 'Run the failing suite alone with `node --test <its file>`; its message says what CI expects.'
        : `Read the message above, fix the cause, and run \`${command}\` again.`),
    });
  }
  for (const entry of WHEN_CHANGED) {
    if (entry.applies([...paths, ...(lint.removed ?? [])]) && !checks.some((check) => check.command === entry.command)) {
      checks.push({ label: entry.command, command: entry.command, fix: entry.fix });
    }
  }
  return checks;
}

/** The Node test files among these checks, which have already run once the checks are done. */
export function checkedSuites(checks) {
  return checks.flatMap(({ command }) => (command.startsWith('node --test ') ? command.split(/\s+/).slice(2) : []));
}

/** Plain lines for the checks that failed: what failed, and what fixes it. Some checks read git's file list, which new files join only once added. */
export function describeFailures(failed, untracked = []) {
  if (!failed.length) return [];
  return [
    '',
    `${failed.length} repository check(s) CI runs on every pull request failed. Fix them before merging, or main turns red:`,
    ...failed.flatMap(({ label, fix }) => [`- ${label}`, `  ${fix}`]),
    ...(untracked.length
      ? [`${untracked.length} new file(s) are not added to git yet (${untracked.slice(0, 3).join(', ')}${untracked.length > 3 ? ', ...' : ''}), and checks that read git's file list miss them. Run \`git add\` on the ones that belong to this change and delete scratch files, then run this again.`]
      : []),
  ];
}

function runOne(check, env) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = check.argv
      ? spawn(check.argv[0], check.argv.slice(1), { cwd: ROOT, env, windowsHide: true })
      : spawn(check.command, { cwd: ROOT, env, shell: true, windowsHide: true });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => resolve({ ...check, ok: false, output: `${output}${error.message}\n`, seconds: 0 }));
    child.on('close', (code) => resolve({ ...check, ok: code === 0, output, seconds: (Date.now() - started) / 1000 }));
  });
}

/** Runs the checks a few at a time and prints each failure's own message, then what fixes it. Returns how many failed. */
export async function runChecks(checks, { env = process.env, log = console.log, run = runOne, untracked = [], parallel =Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))) } = {}) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < checks.length) {
      const check = checks[next];
      next += 1;
      const result = await run(check, env);
      log(`${result.ok ? 'ok    ' : 'FAILED'} ${result.label} (${result.seconds.toFixed(1)}s)`);
      results.push(result);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, checks.length) }, worker));
  const failed = checks.map((check) => results.find((result) => result.command === check.command)).filter((result) => !result.ok);
  for (const result of failed) log(`\n--- ${result.label} ---\n${result.output.trimEnd()}`);
  for (const line of describeFailures(failed, untracked)) log(line);
  return failed.length;
}

/** Runs the checks for these changed paths; the lint ratchet compares with the same merge base the tests use. */
export async function repositoryChecks({ paths, mergeBase, removed = [], importers = [], log = console.log }) {
  const checks = plannedChecks(readFileSync(path.join(ROOT, WORKFLOW), 'utf8'), paths, { removed, importers });
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
    .split(/\r?\n/).filter(Boolean);
  log(`Running ${checks.length} quick repository check(s) that CI runs on every pull request (from ${WORKFLOW}).`);
  return runChecks(checks, { env: { ...withThisNode(process.env), LINT_RATCHET_BASE: mergeBase }, log, untracked });
}

/** Puts the Node running this script first on PATH, so `npm run` checks use it rather than another installed version. */
export function withThisNode(env, execPath = process.execPath) {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: [path.dirname(execPath), env[key]].filter(Boolean).join(path.delimiter) };
}

async function main(argv = process.argv.slice(2)) {
  const at = argv.indexOf('--base');
  const base = at === -1 ? 'origin/main' : argv[at + 1];
  if (!base) throw new Error('--base needs a git ref, such as origin/main.');
  const { changedPaths, lintScope } = await import('./test-related.mjs');
  const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const mergeBase = git(['merge-base', base, 'HEAD']).trim();
  const paths = changedPaths({ base, git });
  return (await repositoryChecks({ paths, mergeBase, ...lintScope({ mergeBase, paths, git }) })) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }, (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
