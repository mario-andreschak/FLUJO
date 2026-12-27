import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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
    for (const match of line.matchAll(/!?\[[^\]]*\]\(\s*(?:<([^>]+)>|((?:\\.|[^\s)])+))(?:\s+["'][^)]*["'])?\s*\)/g)) {
      found.push({ target: match[1] ?? match[2], line: index + 1 });
    }
    const definition = /^\s{0,3}\[[^\]]+\]:\s*(?:<([^>]+)>|(\S+))/.exec(line);
    if (definition) found.push({ target: definition[1] ?? definition[2], line: index + 1 });
  });
  return found;
}

function localTarget(file, target) {
  if (!target || target.startsWith('#') || target.startsWith('//')) return undefined;
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('/')) return undefined;
  const withoutFragment = target.split('#')[0].split('?')[0];
  if (!withoutFragment || /[{}$]/.test(withoutFragment)) return undefined;
  let decoded;
  try {
    decoded = decodeURIComponent(withoutFragment);
  } catch {
    decoded = withoutFragment;
  }
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), decoded.replaceAll('\\', '/')));
  return resolved.replace(/\/$/, '');
}

export function checkLocalMarkdownLinks(files, repositoryPaths = new Set(Object.keys(files))) {
  const problems = [];
  for (const [file, body] of Object.entries(files)) {
    for (const link of linksInMarkdown(body)) {
      const resolved = localTarget(file, link.target);
      if (!resolved) continue;
      if (resolved === '..' || resolved.startsWith('../')) {
        problems.push({ file, line: link.line, target: link.target, detail: `${file}:${link.line} links outside the repository: ${link.target}` });
        continue;
      }
      if (repositoryPaths.has(resolved) || repositoryPaths.has(`${resolved}/README.md`)) continue;
      problems.push({ file, line: link.line, target: link.target, detail: `${file}:${link.line} links to ${link.target}, but that repository path does not exist.` });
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
