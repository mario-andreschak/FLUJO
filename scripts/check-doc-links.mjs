import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { withoutTags } from './withoutTags.mjs';

const IGNORED_FOLDERS = new Set(['.git', '.next', 'node_modules']);
const lines = (text) => String(text ?? '').split(/\r?\n/);

function linksInMarkdown(text) {
  const found = [];
  let fenced = false;
  let fenceMarker = '';
  lines(text).forEach((source, index) => {
    const fence = /^\s*([\`~]{3,})/.exec(source);
    if (fence) {
      if (!fenced) {
        fenced = true;
        fenceMarker = fence[1][0];
      } else if (fence[1][0] === fenceMarker) {
        fenced = false;
      }
      return;
    }
    if (fenced) return;
    const line = source.replace(/\`[^\`]*\`/g, '');
    for (const match of line.matchAll(/!?\[[^\]]*\]\(\s*(?:<([^>]+)>|((?:\\.|[^\s)\\])+))(?:\s+["'][^)]*["'])?\s*\)/g)) {
      found.push({ target: match[1] ?? match[2], line: index + 1 });
    }
    const definition = /^\s{0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/.exec(line);
    if (definition) found.push({ target: definition[1] ?? definition[2], line: index + 1 });
  });
  return found;
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function localTarget(file, target) {
  if (!target || target.startsWith('//')) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/')) return undefined;
  const [address, rawFragment] = target.split('#', 2);
  const withoutQuery = address.split('?')[0];
  if (/[{}$]/.test(withoutQuery)) return undefined;
  const decoded = decode(withoutQuery).replaceAll('\\', '/');
  const resolved = decoded
    ? path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded)).replace(/\/$/, '')
    : file;
  return { resolved, fragment: rawFragment === undefined ? undefined : decode(rawFragment) };
}

function headingSlugs(markdown) {
  const slugs = new Set();
  const counts = new Map();
  let fenced = false;
  let fenceMarker = '';
  for (const source of lines(markdown)) {
    const fence = /^\s*([\`~]{3,})/.exec(source);
    if (fence) {
      if (!fenced) {
        fenced = true;
        fenceMarker = fence[1][0];
      } else if (fence[1][0] === fenceMarker) {
        fenced = false;
      }
      continue;
    }
    if (fenced) continue;
    const heading = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(source);
    if (!heading) continue;
    const base = withoutTags(heading[1].replace(/`([^`]*)`/g, (_, code) => code.replace(/[<>]/g, '')))
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '')
      .trim()
      .toLocaleLowerCase('en')
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    slugs.add(count ? `${base}-${count}` : base);
  }
  return slugs;
}

export function checkLocalMarkdownLinks(files, repositoryPaths = new Set(Object.keys(files))) {
  const problems = [];
  for (const [file, body] of Object.entries(files)) {
    for (const link of linksInMarkdown(body)) {
      const local = localTarget(file, link.target);
      if (!local) continue;
      const { resolved, fragment } = local;
      if (resolved === '..' || resolved.startsWith('../')) {
        problems.push({ file, line: link.line, target: link.target, detail: `${file}:${link.line} links outside the repository: ${link.target}` });
        continue;
      }
      const resolvedFile = repositoryPaths.has(resolved) ? resolved : `${resolved}/README.md`;
      if (!repositoryPaths.has(resolvedFile)) {
        problems.push({ file, line: link.line, target: link.target, detail: `${file}:${link.line} links to ${link.target}, but that repository path does not exist.` });
        continue;
      }
      if (fragment && files[resolvedFile] && !headingSlugs(files[resolvedFile]).has(fragment)) {
        problems.push({
          file, line: link.line, target: link.target,
          detail: `${file}:${link.line} links to ${link.target}, but ${resolvedFile} has no heading with that address.`,
        });
      }
    }
  }
  return problems;
}

async function walk(folder, root, files, repositoryPaths) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory() && IGNORED_FOLDERS.has(entry.name)) continue;
    const absolute = path.join(folder, entry.name);
    const relative = path.relative(root, absolute).split(path.sep).join('/');
    repositoryPaths.add(relative);
    if (entry.isDirectory()) {
      await walk(absolute, root, files, repositoryPaths);
    } else if (entry.name.endsWith('.md')) {
      files[relative] = await readFile(absolute, 'utf8');
    }
  }
}

export async function readMarkdownRepository(root = process.cwd()) {
  const files = {};
  const repositoryPaths = new Set();
  await walk(root, root, files, repositoryPaths);
  return { files, repositoryPaths };
}

export async function main({ root = process.cwd(), log = console.log, error = console.error } = {}) {
  const { files, repositoryPaths } = await readMarkdownRepository(root);
  const problems = checkLocalMarkdownLinks(files, repositoryPaths);
  if (!problems.length) {
    log(`Markdown links: ${Object.keys(files).length} files point to paths that exist.`);
    return 0;
  }
  error(`Markdown links: ${problems.length} broken local link(s).`);
  for (const problem of problems) error(`- ${problem.detail}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
