import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import {
  canonicalGithubRepository, fetchGithubReviewSource, GithubLimitReached, validateReviewPath,
} from '@/backend/services/mcp/securityReview/githubSource';
import { scannerSourceArchive, SOURCE_LIMITS } from '@/backend/services/mcp/securityReview/runner';

const revision = 'a'.repeat(40), treeSha = 'b'.repeat(40);
const signal = () => new AbortController().signal;
const content = Buffer.from('console.log("untrusted source is never executed")\n');
const shaOf = (bytes: Buffer) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');

interface Project {
  files: Record<string, Buffer>;
  /** What the archive holds. Left out: the same files. */
  archived?: Record<string, Buffer>;
  /** Entries of the list that are no plain files, or differ from them. */
  more?: Array<Record<string, unknown>>;
  truncated?: boolean;
  /** The project's name today. */
  name?: string;
}
const originalFetch = global.fetch;
let fetchMock: jest.Mock;
beforeEach(() => { fetchMock = jest.fn(); global.fetch = fetchMock; });
afterAll(() => { global.fetch = originalFetch; });
const asked = (): string[] => fetchMock.mock.calls.map(([address]) => address as string);

/** GitHub as the check meets it: the newest commit, the list of its files, the archive and single files. */
function github({ files, archived = files, more = [], truncated = false, name = 'owner/repo' }: Project): void {
  fetchMock.mockImplementation(async (address: string) => {
    const url = new URL(address);
    if (url.hostname === 'codeload.github.com') {
      if (url.pathname !== `/${name}/tar.gz/${revision}`) return new Response(null, { status: 404 });
      const root = Object.fromEntries(Object.entries(archived).map(([path, bytes]) => [`repo-${revision}/${path}`, bytes]));
      return new Response(gzipSync(scannerSourceArchive(Object.entries(root).map(([path, bytes]) => ({ path, content: bytes })))));
    }
    const [, repository, rest] = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(url.pathname)!;
    if (repository !== name) return new Response(null, { status: 301, headers: { location: `https://api.github.com/repos/${name}/${rest}${url.search}` } });
    if (rest.startsWith('commits/')) {
      return Response.json({ sha: revision, url: `https://api.github.com/repos/${name}/commits/${revision}`, commit: { tree: { sha: treeSha } } });
    }
    if (rest.startsWith('git/trees/')) {
      const tree = Object.entries(files).map(([path, bytes]) => ({ path, type: 'blob', mode: '100644', sha: shaOf(bytes), size: bytes.length }));
      return Response.json({ sha: treeSha, truncated, tree: [...tree, ...more] });
    }
    const single = Object.values(files).find(bytes => rest === `git/blobs/${shaOf(bytes)}`);
    return single && !truncated
      ? Response.json({ sha: shaOf(single), encoding: 'base64', size: single.length, content: single.toString('base64') })
      : new Response(null, { status: 502 });
  });
}
const read = (address = 'https://github.com/owner/repo') => fetchGithubReviewSource(address, undefined, signal());

it('reads a whole project with three requests, whatever the number of its files, and sends no credentials', async () => {
  const files = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`src/file${index}.js`, Buffer.from(`${index}\n`)]));
  github({ files });
  const first = await read('https://github.com/Owner/Repo.git/');
  expect(first.files).toHaveLength(300);
  expect(first.leftOut).toEqual([]);
  expect(first.source).toMatchObject({ repositoryUrl: 'https://github.com/owner/repo', revision, fileCount: 300, digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(asked()).toEqual([
    'https://api.github.com/repos/owner/repo/commits/HEAD?per_page=1',
    `https://api.github.com/repos/owner/repo/git/trees/${treeSha}?recursive=1`,
    `https://codeload.github.com/owner/repo/tar.gz/${revision}`,
  ]);
  for (const [, options] of fetchMock.mock.calls) {
    expect(options).toMatchObject({ redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    expect(options.headers.authorization).toBeUndefined();
  }
  expect(await read()).toEqual(first);
});

it('reads what it can and names every file it leaves out', async () => {
  const lfs = Buffer.from('version https://git-lfs.github.com/spec/v1\noid sha256:x\n');
  const odd = { type: 'blob', mode: '100644', sha: shaOf(content), size: content.length };
  github({
    files: { 'index.js': content, 'model.bin': lfs },
    more: [
      { path: 'AGENTS.md', type: 'blob', mode: '120000', sha: 'c'.repeat(40), size: 9 },
      { path: 'vendor', type: 'commit', mode: '160000', sha: 'd'.repeat(40) },
      { path: 'docs', type: 'tree', mode: '040000', sha: treeSha },
      { ...odd, path: 'demo.gif', size: SOURCE_LIMITS.fileBytes + 1 },
      { ...odd, path: 'what?.md' },
      { ...odd, path: '../secret' },
      { ...odd, path: 'INDEX.js' },
      { ...odd, path: 'index.js/inside' },
    ],
  });
  const { files, leftOut, source } = await read();
  expect(files).toEqual([{ path: 'index.js', content }]);
  expect(source).toMatchObject({ fileCount: 1, bytes: content.length });
  expect(leftOut).toEqual([
    { path: 'AGENTS.md', why: 'link' }, { path: 'vendor', why: 'link' }, { path: 'demo.gif', why: 'too-large' },
    { path: 'what?.md', why: 'name' }, { path: '../secret', why: 'name' }, { path: 'INDEX.js', why: 'name' }, { path: 'index.js/inside', why: 'name' },
    { path: 'model.bin', why: 'kept-elsewhere' },
  ]);
});

it('stops at the size the scanner reads, and says so', async () => {
  const large = (path: string) => ({ path, type: 'blob', mode: '100644', sha: shaOf(content), size: SOURCE_LIMITS.fileBytes });
  github({ files: { 'index.js': content }, more: Array.from({ length: 9 }, (_, index) => large(`large${index}`)), truncated: true });
  const { files, leftOut } = await read();
  expect(files).toHaveLength(1);
  expect(leftOut.filter(({ why }) => why === 'too-many').map(({ path }) => path)).toEqual(['large7', 'large8', '…']);
  expect(leftOut.filter(({ why }) => why === 'not-delivered')).toHaveLength(7);
});

it('asks for the files the archive leaves out or changes, and takes only the bytes Git names', async () => {
  const version = Buffer.from('$Format:%H$\n'), hidden = Buffer.from('left out of archives\n');
  github({
    files: { 'index.js': content, 'version.txt': version, 'tests/hidden.js': hidden },
    archived: { 'index.js': content, 'version.txt': Buffer.from(`${revision.slice(0, 11)}\n`) },
  });
  const { files, leftOut } = await read();
  expect(files).toEqual([
    { path: 'index.js', content }, { path: 'tests/hidden.js', content: hidden }, { path: 'version.txt', content: version },
  ]);
  expect(leftOut).toEqual([]);
  expect(asked()).toHaveLength(5);
});

it('never takes a file whose bytes are not those of the Git list', async () => {
  github({ files: { 'index.js': content, 'other.js': Buffer.from('other') }, archived: { 'index.js': Buffer.alloc(content.length), 'other.js': Buffer.from('other') } });
  const good = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (address: string) => (address.includes('/git/blobs/')
    ? Response.json({ sha: shaOf(content), encoding: 'base64', size: content.length, content: Buffer.alloc(content.length).toString('base64') })
    : good(address)));
  const { files, leftOut } = await read();
  expect(files.map(({ path }) => path)).toEqual(['other.js']);
  expect(leftOut).toEqual([{ path: 'index.js', why: 'not-delivered' }]);
});

it('follows a project to its new name, but nobody out of GitHub', async () => {
  github({ files: { 'index.js': content }, name: 'new-owner/new-name' });
  expect(await read()).toMatchObject({ source: { repositoryUrl: 'https://github.com/owner/repo' }, files: [{ path: 'index.js' }] });
  expect(asked().at(-1)).toBe(`https://codeload.github.com/new-owner/new-name/tar.gz/${revision}`);
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://evil.test/repos/a/b' } }));
  await expect(read()).rejects.toThrow('GitHub answered 302');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('says when GitHub answers again, and that a project does not exist', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1798441200' } }));
  await expect(read()).rejects.toEqual(expect.objectContaining({ until: 1_798_441_200_000 }));
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'x-ratelimit-remaining': '0' } }));
  await expect(read()).rejects.toBeInstanceOf(GithubLimitReached);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(read()).rejects.toThrow('no public project');
});

it.each(['not a URL', 'https://github.com/a/private/../b', 'http://github.com/a/b', 'https://github.com/a/b/tree/main', 'https://github.com/a/b?token=x', 'https://user@github.com/a/b', 'https://github.com.evil.test/a/b', 'https://github.com/a/b#x', 'https://github.com/a/b%2fprivate'])('rejects unsupported URL %s', value => {
  expect(() => canonicalGithubRepository(value)).toThrow();
});
it.each(['../secret', '/absolute', 'a\\b', 'a/.git/config', 'CON.js', 'a/./b', 'a//b', 'a:b', 'dir/file.', 'dir/file ', 'a\0b'])('rejects unsupported path %s', value => {
  expect(() => validateReviewPath(value)).toThrow();
});
it('checks archive limits in UTF-8 bytes rather than characters', () => {
  expect(validateReviewPath('é'.repeat(50))).toBe('é'.repeat(50));
  expect(() => validateReviewPath('é'.repeat(51))).toThrow(/archive byte limits/);
  expect(validateReviewPath(`${'é'.repeat(77)}/a`)).toBe(`${'é'.repeat(77)}/a`);
  expect(() => validateReviewPath(`${'é'.repeat(78)}/a`)).toThrow(/archive byte limits/);
  expect(() => validateReviewPath(`a/${'é'.repeat(51)}`)).toThrow(/archive byte limits/);
});
it('rejects different commit identity', async () => {
  github({ files: { 'index.js': content } });
  await expect(fetchGithubReviewSource('https://github.com/owner/repo', 'c'.repeat(40), signal())).rejects.toThrow(/different revision/);
});
it('bounds actual streamed API bytes and cancels the reader', async () => {
  const cancel = jest.fn();
  fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1)); }, cancel })));
  await expect(read()).rejects.toThrow(/response exceeds/);
  expect(cancel).toHaveBeenCalledTimes(1);
});
it('does not fetch after cancellation', async () => {
  const controller = new AbortController(); controller.abort();
  await expect(fetchGithubReviewSource('https://github.com/a/b', revision, controller.signal)).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});
