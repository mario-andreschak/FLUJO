import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { createGunzip } from 'node:zlib';
import { collect } from '@/backend/utils/collect';
import { tarEntries } from '@/backend/utils/tarEntries';
import type { McpSecurityReview, SourceLeftOut } from '@/shared/mcpSecurityReview';
import { createLogger } from '@/utils/logger';
import { SOURCE_LIMITS } from './runner';

const log = createLogger('backend/services/mcp/securityReview/githubSource');

const COMMIT_BYTES = 4 * 1024 * 1024;
const LIST_BYTES = 64 * 1024 * 1024;
/** Files the archive of GitHub does not hold as they are in Git. Each of them takes one of the few requests GitHub allows in an hour. */
const SINGLE_FILES = 20;

export class UnsupportedReviewSource extends Error {}
/** GitHub answers only so many requests an hour. */
export class GithubLimitReached extends Error {
  constructor(readonly until?: number) {
    super('GitHub allows no further requests at the moment.');
  }
}
export interface ReviewSource {
  source: NonNullable<McpSecurityReview['source']>;
  files: Array<{ path: string; content: Buffer }>;
  leftOut: SourceLeftOut[];
}
interface Blob { path: string; sha: string; size: number }

export function canonicalGithubRepository(value: string): { repositoryUrl: string; apiPath: string } {
  let url: URL;
  try { url = new URL(value); } catch { throw new UnsupportedReviewSource('Use a public https://github.com/owner/repository URL.'); }
  const match = /^\/([A-Za-z0-9][A-Za-z0-9_-]{0,38})\/([A-Za-z0-9_.-]{1,100}?)(?:\.git)?\/?$/.exec(url.pathname);
  if (!/^https:\/\/github\.com\/[^?#%\s]+$/i.test(value) || url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password || url.search || url.hash || !match || ['.', '..'].includes(match[2]) || value.split('/').some(part => part === '.' || part === '..')) {
    throw new UnsupportedReviewSource('Use a public https://github.com/owner/repository URL.');
  }
  const owner = match[1].toLowerCase(), repo = match[2].toLowerCase();
  return { repositoryUrl: `https://github.com/${owner}/${repo}`, apiPath: `/repos/${owner}/${repo}` };
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UnsupportedReviewSource('GitHub source metadata is invalid.');
  return value as Record<string, unknown>;
}
function sha(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/i.test(value)) throw new UnsupportedReviewSource('GitHub did not provide an immutable source identity.');
  return value.toLowerCase();
}

const API = 'https://api.github.com';

/** No ambient credentials, git checkout, filters, hooks, or source execution. Only a project with a new name leads elsewhere, and only inside GitHub's API. */
async function ask(address: string, signal: AbortSignal, moves = 3): Promise<ReadableStream<Uint8Array>> {
  signal.throwIfAborted();
  const response = await fetch(address, {
    signal, redirect: 'manual', credentials: 'omit', cache: 'no-store',
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'FLUJO-optional-source-review' },
  });
  if (response.ok && response.body) return response.body as ReadableStream<Uint8Array>;
  await response.body?.cancel().catch(() => undefined);
  const newAddress = response.headers.get('location');
  if (newAddress?.startsWith(`${API}/`) && address.startsWith(`${API}/`) && moves > 0) return ask(newAddress, signal, moves - 1);
  if ((response.status === 403 || response.status === 429) && response.headers.get('x-ratelimit-remaining') === '0') {
    throw new GithubLimitReached(Number(response.headers.get('x-ratelimit-reset')) * 1000 || undefined);
  }
  if (response.status === 404) throw new UnsupportedReviewSource('GitHub has no public project at this address.');
  throw new Error(`GitHub answered ${response.status} for ${address}`);
}

async function apiJson(apiPath: string, maximum: number, signal: AbortSignal): Promise<unknown> {
  const body = await collect(await ask(`${API}${apiPath}`, signal), maximum);
  if (!body) throw new UnsupportedReviewSource('GitHub source response exceeds review limits.');
  return JSON.parse(body.toString('utf8'));
}

export function validateReviewPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512 || value.normalize('NFC') !== value || value.split('/').some(part =>
    !part || part === '.' || part === '..' || part.toLowerCase() === '.git' || /[\\\x00-\x1f\x7f:*?"<>|]/.test(part)
    || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new UnsupportedReviewSource('The repository contains an unsupported source path.');
  }
  if (Buffer.byteLength(value) > 100) {
    const split = value.lastIndexOf('/');
    if (split < 0 || Buffer.byteLength(value.slice(split + 1)) > 100 || Buffer.byteLength(value.slice(0, split)) > 155) {
      throw new UnsupportedReviewSource('A source path exceeds the supported archive byte limits.');
    }
  }
  return value;
}

/** The files that can be read, and what stays out. Names that differ only in capital letters cannot stand side by side everywhere. */
function choose(entries: unknown[]): { blobs: Map<string, Blob>; leftOut: SourceLeftOut[] } {
  const blobs = new Map<string, Blob>();
  const leftOut: SourceLeftOut[] = [];
  const names = new Map<string, string>();
  const isFree = (path: string): boolean => {
    const parts = path.split('/');
    const folders = parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'));
    if (names.has(path.toLowerCase()) || folders.some(folder => (names.get(folder.toLowerCase()) ?? `${folder}/`) !== `${folder}/`)) return false;
    for (const folder of folders) names.set(folder.toLowerCase(), `${folder}/`);
    names.set(path.toLowerCase(), path);
    return true;
  };
  let total = 0;
  for (const raw of entries) {
    const entry = record(raw);
    if (entry.type === 'tree') continue;
    const path = String(entry.path);
    const size = Number(entry.size);
    const why = ((): SourceLeftOut['why'] | undefined => {
      if (entry.type !== 'blob' || !['100644', '100755'].includes(String(entry.mode))) return 'link';
      if (!Number.isSafeInteger(size) || size < 0 || size > SOURCE_LIMITS.fileBytes) return 'too-large';
      try { validateReviewPath(entry.path); } catch { return 'name'; }
      if (blobs.size >= SOURCE_LIMITS.files || total + size > SOURCE_LIMITS.bytes) return 'too-many';
      return isFree(path) ? undefined : 'name';
    })();
    if (why) leftOut.push({ path, why });
    else {
      total += size;
      blobs.set(path, { path, sha: sha(entry.sha), size });
    }
  }
  return { blobs, leftOut };
}

const isContentOf = (blob: Blob, content: Buffer): boolean => content.length === blob.size
  && createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex') === blob.sha;

/** One download for the whole project. Its files count only when they are byte for byte those of the Git tree. */
async function readArchive(address: string, blobs: Map<string, Blob>, signal: AbortSignal): Promise<Map<string, Buffer>> {
  const found = new Map<string, Buffer>();
  const packed = Readable.fromWeb(await ask(address, signal));
  const unpacked = createGunzip();
  packed.once('error', error => unpacked.destroy(error));
  try {
    for await (const entry of tarEntries(packed.pipe(unpacked))) {
      const blob = blobs.get(entry.path.slice(entry.path.indexOf('/') + 1));
      if (!blob || entry.size !== blob.size || found.has(blob.path)) continue;
      const content = await collect(entry.content, blob.size);
      if (content && isContentOf(blob, content)) found.set(blob.path, content);
    }
  } finally {
    packed.destroy();
    unpacked.destroy();
  }
  signal.throwIfAborted();
  return found;
}

async function readSingleFile(apiPath: string, blob: Blob, signal: AbortSignal): Promise<Buffer | undefined> {
  const body = record(await apiJson(`${apiPath}/git/blobs/${blob.sha}`, 2 * SOURCE_LIMITS.fileBytes, signal));
  const content = Buffer.from(String(body.content), 'base64');
  return isContentOf(blob, content) ? content : undefined;
}

const isKeptElsewhere = (content: Buffer): boolean => content.subarray(0, 200).toString('utf8').startsWith('version https://git-lfs.github.com/spec/v1');

export async function fetchGithubReviewSource(repositoryUrl: string, revision: string | undefined, signal: AbortSignal): Promise<ReviewSource> {
  const repository = canonicalGithubRepository(repositoryUrl);
  if (revision !== undefined && !/^[a-f0-9]{40}$/i.test(revision)) throw new UnsupportedReviewSource('The revision must be a complete Git commit SHA.');
  const commit = record(await apiJson(`${repository.apiPath}/commits/${revision ?? 'HEAD'}?per_page=1`, COMMIT_BYTES, signal));
  const resolvedRevision = sha(commit.sha);
  if (revision && resolvedRevision !== revision.toLowerCase()) throw new UnsupportedReviewSource('GitHub returned a different revision.');
  const apiPath = /^https:\/\/api\.github\.com(\/repos\/[\w.-]+\/[\w.-]+)\/commits\//.exec(String(commit.url))?.[1] ?? repository.apiPath;
  const treeSha = sha(record(record(commit.commit).tree).sha);
  const tree = record(await apiJson(`${apiPath}/git/trees/${treeSha}?recursive=1`, LIST_BYTES, signal));
  if (sha(tree.sha) !== treeSha || !Array.isArray(tree.tree)) throw new UnsupportedReviewSource('GitHub source metadata is invalid.');
  const { blobs, leftOut } = choose(tree.tree);
  if (tree.truncated !== false) leftOut.push({ path: '…', why: 'too-many' });
  if (!blobs.size) throw new UnsupportedReviewSource('The repository has no reviewable files.');

  const archive = `https://codeload.github.com${apiPath.slice('/repos'.length)}/tar.gz/${resolvedRevision}`;
  const contents = await readArchive(archive, blobs, signal);
  const missing = [...blobs.values()].filter(({ path }) => !contents.has(path));
  for (const blob of missing.slice(0, SINGLE_FILES)) {
    const content = await readSingleFile(apiPath, blob, signal).catch((error: unknown) => {
      signal.throwIfAborted();
      log.warn('GitHub did not give out a file that its archive leaves out', { path: blob.path, error });
      return undefined;
    });
    if (content) contents.set(blob.path, content);
  }

  const files: ReviewSource['files'] = [];
  const digest = createHash('sha256');
  let bytes = 0;
  for (const { path } of [...blobs.values()].sort((left, right) => (left.path < right.path ? -1 : 1))) {
    const content = contents.get(path);
    if (!content || isKeptElsewhere(content)) {
      leftOut.push({ path, why: content ? 'kept-elsewhere' : 'not-delivered' });
      continue;
    }
    files.push({ path, content });
    bytes += content.length;
    digest.update(JSON.stringify([path, content.length, createHash('sha256').update(content).digest('hex')]) + '\n');
  }
  if (!files.length) throw new Error('None of the files of the project came from GitHub.');
  return { source: { repositoryUrl: repository.repositoryUrl, revision: resolvedRevision, digest: digest.digest('hex'), fileCount: files.length, bytes }, files, leftOut };
}
