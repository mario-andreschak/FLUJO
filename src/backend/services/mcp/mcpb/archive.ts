/**
 * Opening and unpacking an MCP bundle file (#1230) without trusting it. The
 * file is read from the disk piece by piece, so its size does not matter.
 *
 * - Every name in the zip is checked before anything is written: no absolute
 *   paths, no `..`, no drive letters, no names Windows cannot store. A bad
 *   name refuses the whole bundle ("zip slip").
 * - What the zip says it unpacks to must fit on the disk, and unpacking stops
 *   at the first byte a file has more than that, so an archive that blows up
 *   ends early.
 * - Files are streamed to disk, a few at a time, and never executed here.
 */
import path from 'path';
import fs from 'fs/promises';
import { createWriteStream } from 'fs';
import { createHash } from 'crypto';
import { text } from 'stream/consumers';
import { pipeline } from 'stream/promises';
import { openZipInput } from '@/backend/utils/zip/zipFile';
import { readZipMembers, ZipFormatError, zipMemberChunks, type StoredZipMember, type ZipInput } from '@/backend/utils/zip/zipReader';
import type { McpbSignature } from '@/shared/types/mcp/mcpb';
import { McpbError } from './manifest';
import { checkMcpbSignature, signatureProblemText, splitMcpbSignature } from './signature';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const WRITE_CONCURRENCY = 8;
const MANIFEST_BYTES = 4 * MIB;
const LEFT_FREE_BYTES = 64 * MIB;

function formatBytes(bytes: number): string {
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  if (bytes >= MIB) return `${(bytes / MIB).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

async function digestOf(file: ZipInput): Promise<string> {
  const hash = createHash('sha256');
  for await (const bytes of file.range(0, file.size)) hash.update(bytes);
  return hash.digest('hex');
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/**
 * Check one name from the zip and return it with `/` separators. Throws for
 * names that would land outside the bundle folder or that some computers
 * cannot store, so a bundle unpacks the same on Windows, macOS and Linux.
 */
export function checkEntryPath(name: string): string {
  const portable = name.replace(/\\/g, '/').replace(/\/+$/, '');
  const refuse = () => new McpbError(
    `This bundle tries to put a file outside its own folder, or uses a file name computers cannot store ("${name.slice(0, 160)}"). FLUJO will not install it.`,
    'unsafe-path',
  );
  if (!portable || /[\u0000-\u001f]/.test(portable) || portable.startsWith('/') || portable.includes(':')) throw refuse();
  const segments = portable.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..'
    || WINDOWS_RESERVED.test(segment) || /[. ]$/.test(segment) || /[<>"|?*]/.test(segment))) {
    throw refuse();
  }
  return segments.join('/');
}

export interface McpbFile {
  path: string;
  executable: boolean;
  member: StoredZipMember;
}

export interface McpbContents {
  manifestText: string;
  entries: McpbFile[];
  files: ReadonlySet<string>;
  unpackedBytes: number;
}

export interface OpenedMcpbArchive extends McpbContents {
  digest: string;
  packedBytes: number;
  signature: McpbSignature;
}

const SYMLINK_TYPE = 0o120000;
const FILE_TYPE_MASK = 0o170000;

/** Newer `mcpb sign` versions make the signature a part of the zip, older ones leave it behind the zip. */
async function membersOf(file: ZipInput, contentLength: number): Promise<StoredZipMember[]> {
  try {
    return await readZipMembers(file).catch((error: unknown) => {
      if (contentLength === file.size) throw error;
      return readZipMembers({ ...file, size: contentLength });
    });
  } catch (error) {
    if (!(error instanceof ZipFormatError)) throw error;
    throw new McpbError('This file is not an MCP bundle: it is not a readable zip file.', 'not-a-bundle');
  }
}

async function manifestTextOf(file: ZipInput, member: StoredZipMember | undefined): Promise<string> {
  if (!member) throw new McpbError('This file has no manifest.json at its top level, so it is not an MCP bundle.', 'not-a-bundle');
  if (member.size > MANIFEST_BYTES) throw new McpbError('The bundle’s manifest.json is too large to be real.', 'invalid-manifest');
  try {
    return await text(zipMemberChunks(file, member));
  } catch (error) {
    if (!(error instanceof ZipFormatError)) throw error;
    throw new McpbError('The bundle’s manifest.json cannot be read; the file may be damaged.', 'not-a-bundle');
  }
}

/** Read the zip's table of contents and manifest.json. Nothing is written. */
async function readContents(file: ZipInput, contentLength: number): Promise<McpbContents> {
  const entries: McpbFile[] = [];
  for (const member of await membersOf(file, contentLength)) {
    const entryPath = checkEntryPath(member.name);
    if (member.directory || (member.mode & FILE_TYPE_MASK) === SYMLINK_TYPE) continue;
    entries.push({ path: entryPath, executable: (member.mode & 0o111) !== 0, member });
  }
  return {
    entries,
    manifestText: await manifestTextOf(file, entries.find((entry) => entry.path === 'manifest.json')?.member),
    files: new Set(entries.map((entry) => entry.path)),
    unpackedBytes: entries.reduce((sum, { member }) => sum + member.size, 0),
  };
}

/** Read what is in a bundle, and who signed it. Nothing is written. */
export async function openMcpbArchive(filename: string): Promise<OpenedMcpbArchive> {
  const file = await openZipInput(filename);
  try {
    if (file.size < 22 || (await file.read(0, 2)).toString('latin1') !== 'PK') {
      throw new McpbError('This file is not an MCP bundle: it is not a zip file.', 'not-a-bundle');
    }
    const split = await splitMcpbSignature(file);
    if (split.damaged) throw new McpbError(`This file is not complete. ${signatureProblemText({ status: 'invalid', problem: 'damaged' })}`, 'invalid-signature');
    const contents = await readContents(file, split.contentLength);
    const [digest, signature] = await Promise.all([digestOf(file), checkMcpbSignature(file, split)]);
    return { ...contents, digest, packedBytes: file.size, signature };
  } finally {
    await file.close();
  }
}

/** Free space where the bundle goes, or undefined when the system cannot tell. */
async function freeBytes(directory: string): Promise<number | undefined> {
  try {
    const stats = await fs.statfs(directory);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return undefined;
  }
}

export async function assertFreeSpace(directory: string, neededBytes: number): Promise<void> {
  const available = await freeBytes(directory);
  if (available !== undefined && available < neededBytes + LEFT_FREE_BYTES) {
    throw new McpbError(
      `Not enough free disk space: the bundle needs about ${formatBytes(neededBytes)}, and ${formatBytes(available)} is free.`,
      'disk-full',
      507,
    );
  }
}

function placeOf(entry: McpbFile, root: string): string {
  const target = path.resolve(root, ...entry.path.split('/'));
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new McpbError(`This bundle tries to put a file outside its own folder ("${entry.path}"). FLUJO will not install it.`, 'unsafe-path');
  }
  return target;
}

async function writeEntry(file: ZipInput, entry: McpbFile, target: string, signal: AbortSignal): Promise<void> {
  const mode = process.platform === 'win32' ? undefined : entry.executable ? 0o755 : 0o644;
  try {
    await pipeline(zipMemberChunks(file, entry.member), createWriteStream(target, { flags: 'wx', ...(mode ? { mode } : {}) }), { signal });
  } catch (error) {
    if (error instanceof ZipFormatError) {
      throw new McpbError(`"${entry.path}" in this bundle is not what the bundle says. The file is damaged or unsafe; FLUJO stopped unpacking it.`, 'unsafe-path');
    }
    const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
    if (code === 'EEXIST' || code === 'ENOTDIR' || code === 'EISDIR') {
      throw new McpbError(`This bundle lists "${entry.path}" twice, or as both a file and a folder. FLUJO will not install it.`, 'unsafe-path');
    }
    if (code === 'ENOSPC') throw new McpbError('The disk ran out of space while unpacking the bundle.', 'disk-full', 507);
    throw error;
  }
}

/** Write every file of a bundle into `targetDir`, which must be new. */
export async function unpackMcpbArchive(filename: string, targetDir: string, signal?: AbortSignal): Promise<void> {
  const root = path.resolve(targetDir);
  const file = await openZipInput(filename);
  try {
    const { entries, unpackedBytes } = await readContents(file, (await splitMcpbSignature(file)).contentLength);
    await fs.mkdir(root, { recursive: true });
    await assertFreeSpace(root, unpackedBytes);
    for (const folder of new Set(entries.map((entry) => path.dirname(placeOf(entry, root))))) await fs.mkdir(folder, { recursive: true });
    const failed = new AbortController();
    const ending = AbortSignal.any([failed.signal, ...(signal ? [signal] : [])]);
    const queue = entries.values();
    const worker = async (): Promise<void> => {
      for (const entry of queue) {
        ending.throwIfAborted();
        await writeEntry(file, entry, placeOf(entry, root), ending);
      }
    };
    await Promise.all(Array.from({ length: WRITE_CONCURRENCY }, () => worker().catch((error: unknown) => failed.abort(error))));
    signal?.throwIfAborted();
    failed.signal.throwIfAborted();
  } finally {
    await file.close();
  }
}
