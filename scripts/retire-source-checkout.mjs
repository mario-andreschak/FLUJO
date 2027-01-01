#!/usr/bin/env node
// Remove the program files an earlier Windows setup left in its install folder
// (a FLUJO source checkout), and keep everything that belongs to the user (#1777).
//
// The install folder stays FLUJO's data folder, so workspaces, .env.local and
// every other file Git does not track stay where they are. What goes: the files
// Git tracks, Git's own folder and the build output (node_modules, .next apart
// from the legacy .next/storage data, and the bundled tool servers). Files the
// owner added stay in place. A checkout with changed files, stashed work or
// commits that exist nowhere else is left exactly as it is.
//
// The list of files to remove is written into the folder before anything is
// removed, so a run that is stopped halfway is finished by the next one, even
// once Git's folder is gone.
//
// Usage: node scripts/retire-source-checkout.mjs <install folder> [--keep <name>]...
// Prints a short report and one `RETIRE_RESULT {json}` line; exits 0 unless the
// arguments are wrong. Removal problems are reported, never fatal.
import { execFile } from 'node:child_process';
import { lstat, readFile, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { removeFolder } from '../bin/remove-folder.mjs';

export const PLAN_FILE = '.flujo-retire-source.json';
const OFFICIAL_ORIGIN = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)mario-andreschak\/flujo(?:\.git)?\/?$/i;
// Build output that holds no user data. .next/storage is the oldest data
// location and stays for FLUJO's own layout migration to move.
const OUTPUT_DIRECTORIES = ['node_modules'];
const OUTPUT_FILES = ['next-env.d.ts', 'tsconfig.tsbuildinfo'];
const NEXT_DATA = 'storage';
// The tool servers FLUJO ships live completely inside the application; user
// installed servers in mcp-servers/ are left for the layout migration.
const BUNDLED_MCP_ENTRIES = ['bash', 'browser', 'filesystem', 'flujo', 'shared', 'README.md', 'embed-shared.mjs', 'embed-runtime.mjs'];
// Folders and files FLUJO keeps its own data in at the top of the data folder,
// in this release or an earlier one. They are never removed; new files there
// are data, not changes to the program.
const DATA_NAMES = new Set(['workspaces', 'db', 'storage', 'userdata', 'snapshots', 'screenshots', 'recordings',
  'browser-profile', 'bash-utils', 'artifacts', 'logs', 'keys']);
const isDataName = name => DATA_NAMES.has(name) || name.startsWith('.env') || name.startsWith('.flujo');
const PARALLEL_REMOVALS = 16;

function runGit(folder, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', folder, '-c', 'core.quotepath=off', ...args], {
      encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 120_000,
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args[0]} failed: ${(stderr || error.message).trim()}`));
      else resolve(stdout);
    });
  });
}

async function exists(file) {
  try { await lstat(file); return true; } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function readPlan(folder) {
  try {
    const plan = JSON.parse(await readFile(path.join(folder, PLAN_FILE), 'utf8'));
    if (plan?.version === 1 && Array.isArray(plan.files) && plan.files.every(file => typeof file === 'string')) return plan;
    return undefined;
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

const inside = (relative) => relative && !path.isAbsolute(relative) && !relative.split(/[\\/]/).includes('..');

/**
 * Decide whether `folder` is an untouched official FLUJO checkout and list its
 * tracked files. Anything the owner changed, added or committed keeps it whole.
 */
export async function planRetirement(folder, { git = runGit, keep = [] } = {}) {
  const dotGit = path.join(folder, '.git');
  let gitEntry;
  try { gitEntry = await lstat(dotGit); } catch (error) {
    if (error.code === 'ENOENT') return { state: 'none' };
    throw error;
  }
  if (!gitEntry.isDirectory()) return { state: 'kept', reason: 'Its .git entry is not a folder, so it is not a checkout an installer made.' };
  let packageName;
  try { packageName = JSON.parse(await readFile(path.join(folder, 'package.json'), 'utf8')).name; } catch { packageName = undefined; }
  let origin;
  try { origin = (await git(folder, ['remote', 'get-url', 'origin'])).trim(); } catch (error) {
    return { state: 'kept', reason: `Git could not read it (${error.message}).` };
  }
  if (packageName !== 'flujo-ai' || !OFFICIAL_ORIGIN.test(origin)) {
    return { state: 'kept', reason: 'It is not a checkout of the official FLUJO repository.' };
  }
  const kept = new Set([PLAN_FILE, ...keep].map(name => name.toLowerCase()));
  const topName = file => file.split('/')[0].toLowerCase();
  const changed = await git(folder, ['status', '--porcelain=v1', '--untracked-files=no', '--ignore-submodules=none']);
  if (changed.trim()) return { state: 'kept', reason: 'It has changed files.' };
  if ((await git(folder, ['stash', 'list'])).trim()) return { state: 'kept', reason: 'It has stashed work.' };
  if ((await git(folder, ['rev-list', '-n', '1', 'HEAD', '--not', '--remotes', '--tags'])).trim()) {
    return { state: 'kept', reason: 'It has commits that exist only in this folder.' };
  }
  // Files the owner added are never on the removal list and stay where they
  // are, unless they sit inside a bundled tool server, which goes as a whole.
  const added = (await git(folder, ['ls-files', '-z', '--others', '--exclude-standard', '--directory']))
    .split('\0').filter(Boolean).filter(file => !kept.has(topName(file)) && !isDataName(topName(file)));
  const bundledPrefixes = BUNDLED_MCP_ENTRIES.map(name => `mcp-servers/${name}/`.toLowerCase());
  const insideBundled = added.filter(file => bundledPrefixes.some(prefix => file.toLowerCase().startsWith(prefix)));
  if (insideBundled.length) return { state: 'kept', reason: `It has new files in a bundled tool server (${insideBundled.slice(0, 3).join(', ')}).` };
  const files = (await git(folder, ['ls-files', '-z', '--cached']))
    .split('\0').filter(inside).filter(file => !kept.has(topName(file)));
  return { state: 'planned', plan: { version: 1, files, ownFiles: added } };
}

async function removeEach(folder, relatives, failures) {
  let removed = 0;
  let next = 0;
  async function worker() {
    while (next < relatives.length) {
      const relative = relatives[next++];
      const target = path.join(folder, relative);
      try {
        if (await exists(target)) {
          // rm unlinks junctions and symbolic links instead of following them.
          await removeFolder(target);
          removed += 1;
        }
      } catch (error) {
        failures.push(`${relative}: ${error.code ?? error.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL_REMOVALS, relatives.length) }, worker));
  return removed;
}

/** Remove folders the removed files left empty, deepest first; a folder with anything left stays. */
async function pruneEmptyFolders(folder, files) {
  const folders = new Set();
  for (const file of files) {
    for (let current = path.dirname(file); current !== '.' && current !== ''; current = path.dirname(current)) folders.add(current);
  }
  for (const relative of [...folders].sort((a, b) => b.length - a.length)) {
    try { await rmdir(path.join(folder, relative)); } catch { /* still holds files, or already gone */ }
  }
}

async function outputEntries(folder) {
  const entries = [...OUTPUT_DIRECTORIES, ...OUTPUT_FILES, ...BUNDLED_MCP_ENTRIES.map(name => `mcp-servers/${name}`)];
  try {
    for (const name of await readdir(path.join(folder, '.next'))) {
      if (name.toLowerCase() !== NEXT_DATA) entries.push(`.next/${name}`);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return entries;
}

export async function retireSourceCheckout(folder, { git = runGit, keep = [] } = {}) {
  const root = path.resolve(folder);
  let plan = await readPlan(root);
  if (!plan) {
    let decision;
    try { decision = await planRetirement(root, { git, keep }); } catch (error) {
      decision = { state: 'kept', reason: `Git could not inspect it (${error.message}).` };
    }
    if (decision.state !== 'planned') return { ...decision, removed: 0, failures: [], failureCount: 0 };
    plan = decision.plan;
    await writeFile(path.join(root, PLAN_FILE), JSON.stringify(plan));
  }
  const failures = [];
  let removed = await removeEach(root, plan.files, failures);
  removed += await removeEach(root, await outputEntries(root), failures);
  await pruneEmptyFolders(root, plan.files);
  try { await rmdir(path.join(root, '.next')); } catch { /* keeps legacy data, or absent */ }
  try { await rmdir(path.join(root, 'mcp-servers')); } catch { /* keeps user-installed servers, or absent */ }
  if (failures.length === 0) removed += await removeEach(root, ['.git'], failures);
  if (failures.length === 0) await rm(path.join(root, PLAN_FILE), { force: true });
  return { state: failures.length === 0 ? 'retired' : 'incomplete', removed, failures: failures.slice(0, 20), failureCount: failures.length,
    ownFiles: (plan.ownFiles ?? []).slice(0, 20) };
}

function parseArguments(argv) {
  const keep = [];
  let folder;
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--keep' && argv[index + 1] && !/[\\/]/.test(argv[index + 1])) keep.push(argv[++index]);
    else if (!folder && !argv[index].startsWith('--')) folder = argv[index];
    else throw new Error('Usage: node scripts/retire-source-checkout.mjs <install folder> [--keep <name>]...');
  }
  if (!folder || !path.isAbsolute(folder)) throw new Error('Give the install folder as an absolute path.');
  return { folder, keep };
}

const MESSAGES = {
  none: 'No program files from an earlier setup were found.',
  retired: 'Removed the program files of the earlier setup. Your data stayed in place.',
  incomplete: 'Some program files of the earlier setup could not be removed yet. Your data is untouched; the next setup run removes the rest.',
};

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  let options;
  try { options = parseArguments(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  let result;
  try { result = await retireSourceCheckout(options.folder, { keep: options.keep }); } catch (error) {
    result = { state: 'incomplete', removed: 0, failures: [error.message], failureCount: 1 };
  }
  console.log(result.state === 'kept'
    ? `Kept the files of the earlier setup in place: ${result.reason} FLUJO now runs from the new program files; you can delete the old ones yourself.`
    : MESSAGES[result.state]);
  if (result.ownFiles?.length) console.log(`Your own files stayed in place: ${result.ownFiles.join(', ')}`);
  for (const failure of result.failures) console.log(`  could not remove ${failure}`);
  console.log(`RETIRE_RESULT ${JSON.stringify(result)}`);
}
