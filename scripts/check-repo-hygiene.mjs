#!/usr/bin/env node
// Enforces the "Repository hygiene" rules in AGENTS.md on tracked files.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEBT_FILE = 'scripts/repo-hygiene-debt.json';
const MEDIA = /\.(?:png|jpe?g|gif|webp|avif|webm|mp4|mov|avi|mkv)$/i;
const MEDIA_HOMES = ['docs/images/', 'githubpages/', 'public/', 'src/app/', 'desktop/icons/'];
const PUBLISHED = ['docs/images/', 'githubpages/'];
const TEXT = /\.(?:md|mdx|html|css|js|mjs|cjs|json|ts|tsx|yml|yaml|webmanifest|xml|txt)$/i;
const RUN_RECORD = /\.(?:log|trace|har|heapsnapshot|cpuprofile|tsbuildinfo)$|(?:^|\/)jest-results[^/]*\.json$/i;
const RUN_FOLDER = /(?:^|\/)(?:[^/]+-artifacts|test-outputs|test-results|playwright-report)\//i;
const HANDOVER = /(?:^|\/)(?:[^/]*handover[^/]*|HANDOFF[^/]*)\.md$/i;
const PUBLISHED_SOURCE = /^(?:README\.md|docs\/.+\.mdx?|githubpages\/.+\.(?:html|css|js))$/i;

const publishedTarget = (file, target) => {
  const clean = target.split(/[?#]/)[0].trim().replace(/^<|>$/g, '');
  if (!clean || /^(?:[a-z]+:|\/\/|data:)/i.test(clean) || !MEDIA.test(clean)) return undefined;
  if (clean.startsWith('/') && file.startsWith('githubpages/')) return `githubpages${clean}`;
  if (clean.startsWith('/')) return clean.slice(1);
  return path.posix.normalize(path.posix.join(path.posix.dirname(file), clean));
};

export function findPublishedMediaReferences(sources) {
  const references = new Set();
  for (const { path: file, text } of sources) {
    if (!PUBLISHED_SOURCE.test(file)) continue;
    const targets = [
      ...String(text).matchAll(/!?\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))/g),
      ...String(text).matchAll(/(?:src|href)=["']([^"']+)["']/gi),
      ...String(text).matchAll(/\bimg:\s*["']([^"']+)["']/g),
      ...String(text).matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi),
    ];
    for (const match of targets) {
      const target = publishedTarget(file, match[1] ?? match[2]);
      if (target) references.add(target);
    }
  }
  return references;
}

/**
 * @param {{ path: string, blob: string }[]} files tracked files with their git blob ids
 * @param {(file: string) => boolean} isReferenced whether any page or guide mentions this media file
 * @param {{ unreferencedMedia?: string[] }} debt files that broke a rule before this check existed
 */
export function findProblems(files, isReferenced, debt = {}) {
  const problems = [];
  const known = new Set(debt.unreferencedMedia ?? []);
  const blobs = new Map();
  for (const { path: file, blob } of files) {
    if (RUN_RECORD.test(file) || RUN_FOLDER.test(file)) {
      problems.push({ file, problem: 'a run record, trace or test output. Keep those outside the repository.' });
    } else if (HANDOVER.test(file)) {
      problems.push({ file, problem: 'an agent handover. Put it in the issue or PR instead.' });
    }
    if (!MEDIA.test(file)) continue;
    if (!MEDIA_HOMES.some((home) => file.startsWith(home))) {
      problems.push({ file, problem: `media outside ${MEDIA_HOMES.join(', ')}. Proof screenshots belong outside the repository.` });
    } else if (PUBLISHED.some((home) => file.startsWith(home)) && !isReferenced(file) && !known.has(file)) {
      problems.push({ file, problem: 'media that no page or guide uses. Commit media only when a published page or guide shows it.' });
    }
    if (blobs.has(blob)) {
      problems.push({ file, problem: `an identical copy of ${blobs.get(blob)}. Reuse the existing file.` });
    } else {
      blobs.set(blob, file);
    }
  }
  for (const file of known) {
    if (!files.some((entry) => entry.path === file) || isReferenced(file)) {
      problems.push({ file, problem: `fixed, so remove it from ${DEBT_FILE}.` });
    }
  }
  return problems;
}

const CODE = /(?:\.d)?\.(?:[cm]?[jt]sx?|json)$/;

/**
 * Code files in one folder whose names differ only in capital letters. Windows and macOS see one name there, so an
 * import loads the wrong file and FLUJO cannot be built.
 * @param {string[]} paths
 */
export function findNamesThatDifferInCase(paths) {
  const names = new Map();
  const problems = [];
  for (const file of paths.filter((name) => CODE.test(name))) {
    const name = file.replace(CODE, '');
    const known = names.get(name.toLowerCase());
    if (!known) names.set(name.toLowerCase(), { name, file });
    else if (known.name !== name) {
      problems.push({ file, problem: `the same name as ${known.file} apart from capital letters. Windows and macOS cannot tell them apart, so give one of them another name.` });
    }
  }
  return problems;
}

const TEST_SCRIPT = /\.test\.[cm]?js$/;

/**
 * Tests that leave their folder behind in the temp folder of the person who runs them. Jest's own runs clean up
 * after themselves (scripts/private-test-temp.cjs); a `node --test` file has to do it.
 * @param {{ path: string, text: string }[]} sources
 */
export function findKeptTestFolders(sources) {
  return sources
    .filter(({ path: file, text }) => TEST_SCRIPT.test(file) && /\bmkdtemp(?:Sync)?\([^\n]*tmpdir\(\)/.test(text) && !/\b(?:rm(?:Sync)?|removeFolder)\(/.test(text))
    .map(({ path: file }) => ({ file, problem: 'a test that never removes the folder it makes in the temp folder. Remove it in t.after().' }));
}

const SCRIPT_FILE = /(?:^|[\s=])(?:\.\/)?((?:scripts|tooling|e2e)\/[^\s"'`;&|]+\.(?:mjs|cjs|js|ts))(?=$|[\s"'`;&|])/g;

/**
 * package.json scripts that run a repository file that is not there.
 * @param {Record<string, string>} scripts the "scripts" of package.json
 * @param {(file: string) => boolean} isTracked whether the repository has this file
 */
export function findMissingScriptFiles(scripts, isTracked) {
  const problems = [];
  for (const [name, command] of Object.entries(scripts ?? {})) {
    for (const [, file] of String(command).matchAll(SCRIPT_FILE)) {
      if (!isTracked(file)) {
        problems.push({ file: 'package.json', problem: `the "${name}" script runs ${file}, which the repository does not have. Add the file or remove the script.` });
      }
    }
  }
  return problems;
}

export function run({ cwd = process.cwd(), log = console.log, error = console.error } = {}) {
  const listing = execFileSync('git', ['ls-files', '-s', '-z'], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const files = listing.split('\0').filter(Boolean).map((line) => {
    const [meta, file] = line.split('\t');
    return { path: file, blob: meta.split(' ')[1] };
  });
  const sources = files
    .filter(({ path: file }) => TEXT.test(file) && file !== DEBT_FILE)
    .map(({ path: file }) => {
      try {
        return { path: file, text: readFileSync(path.join(cwd, file), 'utf8') };
      } catch {
        return { path: file, text: '' };
      }
    });
  const corpus = sources.map(({ text }) => text).join('\n');
  const publishedReferences = findPublishedMediaReferences(sources);
  const isReferenced = (file) => file.startsWith('githubpages/assets/screens/')
    ? publishedReferences.has(file)
    : corpus.includes(path.posix.basename(file));
  const debt = JSON.parse(readFileSync(path.join(cwd, DEBT_FILE), 'utf8'));
  const tracked = new Set(files.map(({ path: file }) => file));
  const { scripts } = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  const problems = [...findProblems(files, isReferenced, debt), ...findMissingScriptFiles(scripts, (file) => tracked.has(file)), ...findKeptTestFolders(sources),
    ...findNamesThatDifferInCase([...tracked])];
  if (problems.length) {
    error(['Repository hygiene (AGENTS.md) found tracked files that do not belong:', ...problems.map(({ file, problem }) => `  ${file}: ${problem}`)].join('\n'));
    return 1;
  }
  log(`Repository hygiene holds for ${files.length} tracked files.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run();
}
