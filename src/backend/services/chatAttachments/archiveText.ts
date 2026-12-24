import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { classifyAttachment, formatBytes, looksLikeText, type AttachmentClassification } from '@/shared/chatAttachments/formats';
import { isCompoundFile } from './compoundFile';
import { extractLegacyOfficeText } from './legacyOffice';
import { detectOfficeKind, extractOfficeText } from './officeText';
import { extractPdfText } from './pdfText';
import type { TextBudget } from './textBudget';
import { collect, openZip, unpacked } from './zipEntries';

/**
 * ZIP, TAR, TAR.GZ and GZ files: a list of everything inside, then the text of
 * each readable file (text and code, Office documents, PDFs). Nested archives,
 * images and other binaries are only listed. The archive is read twice, once
 * for the list and once for the texts, so no unpacked file waits in memory.
 */

interface ArchiveEntry {
  path: string;
  size?: number;
  content: AsyncIterable<Buffer>;
}

/** What the first reading learned about one entry. */
interface ListedEntry {
  path: string;
  size?: number;
  kind: AttachmentClassification;
  /** The fence around a text file; undefined when it is no text after all. */
  fence?: string;
}

const PIECE_BYTES = 64 * 1024;
const TAR_BLOCK = 512;

class PieceReader {
  private rest: Buffer = Buffer.alloc(0);
  private readonly source: AsyncIterator<Buffer>;

  constructor(source: AsyncIterable<Buffer>) {
    this.source = source[Symbol.asyncIterator]();
  }

  /** Between 1 and `most` bytes; none at the end. */
  async piece(most: number): Promise<Buffer> {
    while (this.rest.length === 0) {
      const { value, done } = await this.source.next();
      if (done) return this.rest;
      this.rest = value;
    }
    const piece = this.rest.subarray(0, Math.min(most, PIECE_BYTES));
    this.rest = this.rest.subarray(piece.length);
    return piece;
  }

  async block(): Promise<Buffer> {
    const pieces: Buffer[] = [];
    for (let missing = TAR_BLOCK; missing > 0;) {
      const piece = await this.piece(missing);
      if (piece.length === 0) break;
      pieces.push(piece);
      missing -= piece.length;
    }
    return Buffer.concat(pieces);
  }

  async close(): Promise<void> {
    await this.source.return?.();
  }
}

function isTar(block: Buffer): boolean {
  return block.length === TAR_BLOCK && block.toString('latin1', 257, 262) === 'ustar';
}

function tarString(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end >= 0 ? end : raw.length).toString('utf8');
}

/** Sizes of 8 GB and more are stored as a binary number. */
function tarSize(header: Buffer): number {
  return header[124] & 0x80
    ? Number(header.readBigUInt64BE(128))
    : parseInt(tarString(header, 124, 12).trim() || '0', 8) || 0;
}

async function* tarEntries(tar: AsyncIterable<Buffer>): AsyncGenerator<ArchiveEntry> {
  const reader = new PieceReader(tar);
  let left = 0;
  async function* content(): AsyncGenerator<Buffer> {
    while (left > 0) {
      const piece = await reader.piece(left);
      if (piece.length === 0) return;
      left -= piece.length;
      yield piece;
    }
  }
  let longName: string | undefined;
  for (;;) {
    const header = await reader.block();
    if (header.length < TAR_BLOCK || header.every(byte => byte === 0)) return reader.close();
    const size = tarSize(header);
    const type = String.fromCharCode(header[156] || 48);
    const prefix = tarString(header, 345, 155);
    const path = longName ?? (prefix ? `${prefix}/${tarString(header, 0, 100)}` : tarString(header, 0, 100));
    longName = undefined;
    left = size;
    if (type === 'L' || type === 'x') {
      const text = (await collect(content(), PIECE_BYTES))?.toString('utf8') ?? '';
      longName = (type === 'L' ? text.replace(/\0+$/, '') : /(?:^|\n)\d+ path=([^\n]*)\n/.exec(text)?.[1]) || undefined;
    } else if (type === '0' || type === '7') {
      yield { path, size, content: content() };
    }
    left += (TAR_BLOCK - size % TAR_BLOCK) % TAR_BLOCK;
    for await (const _rest of content()) { /* what nobody read, and the padding */ }
  }
}

async function startsAsText(content: AsyncIterable<Buffer>): Promise<boolean> {
  for await (const piece of content) return looksLikeText(piece.subarray(0, 4096));
  return true;
}

async function openArchive(bytes: Uint8Array, name: string): Promise<() => Iterable<ArchiveEntry> | AsyncIterable<ArchiveEntry>> {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const zip = await openZip(bytes);
    const files = Object.values(zip.files).filter(file => !file.dir);
    return () => files.map(file => ({ path: file.name, content: unpacked(file) }));
  }
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const source = (): AsyncIterable<Buffer> => (gzipped ? Readable.from([buffer]).pipe(createGunzip()) : Readable.from([buffer]));
  const reader = new PieceReader(source());
  const tar = isTar(await reader.block());
  await reader.close();
  if (tar) return () => tarEntries(source());
  const inner = (name.split(/[\\/]/).pop() ?? name).replace(/\.(t?gz|gzip)$/i, '') || 'file';
  const path = classifyAttachment(inner).family === 'binary' && await startsAsText(source()) ? `${inner}.txt` : inner;
  return () => [{ path, content: source() }];
}

/** A fence longer than every run of backticks in the text, so the text cannot close it; undefined when it is no text. */
async function fenceAround(content: AsyncIterable<Buffer>): Promise<string | undefined> {
  let first = true;
  let longest = 2;
  let run = 0;
  for await (const piece of content) {
    if (first && !looksLikeText(piece.subarray(0, 4096))) return undefined;
    first = false;
    if (run > 0 && piece[0] !== 0x60) run = 0;
    for (let at = piece.indexOf(0x60); at >= 0; at = piece.indexOf(0x60, at + 1)) {
      run = at > 0 && piece[at - 1] !== 0x60 ? 1 : run + 1;
      longest = Math.max(longest, run);
    }
    if (piece[piece.length - 1] !== 0x60) run = 0;
  }
  return '`'.repeat(longest + 1);
}

async function addText(entry: ArchiveEntry, listed: ListedEntry, fence: string, out: TextBudget): Promise<void> {
  if (!out.push(`### ${entry.path}\n${fence}${listed.kind.language ?? ''}\n`)) return;
  const decoder = new TextDecoder('utf-8');
  for await (const piece of entry.content) {
    if (!out.push(decoder.decode(piece, { stream: true }))) return;
    await out.settled();
  }
  out.push(`${decoder.decode()}\n${fence}\n\n`);
}

async function addDocument(entry: ArchiveEntry, { kind }: ListedEntry, out: TextBudget): Promise<void> {
  const bytes = await collect(entry.content, out.maxHeld);
  if (!bytes) {
    out.push(`### ${entry.path}\n(too large to open inside the archive)\n\n`);
    return;
  }
  const heading = `### ${entry.path} (${kind.format}, text extracted)\n`;
  if (kind.family === 'pdf') {
    out.push(heading);
    await extractPdfText(bytes, out);
  } else if (isCompoundFile(bytes)) {
    out.push(heading);
    await extractLegacyOfficeText(bytes, out);
  } else if (kind.family === 'document') {
    const zip = await openZip(bytes);
    const office = await detectOfficeKind(zip, entry.path.split('.').pop()?.toLowerCase() ?? '');
    if (!office) return;
    out.push(heading);
    await extractOfficeText(zip, office, out);
  } else return;
  out.push('\n\n');
}

export async function extractArchiveText(bytes: Uint8Array, name: string, out: TextBudget): Promise<{ files: number }> {
  const entries = await openArchive(bytes, name);
  const listed: ListedEntry[] = [];
  for await (const { path, size, content } of entries()) {
    const kind = classifyAttachment(path);
    const fence = kind.family === 'text' ? await fenceAround(content).catch(() => '```') : undefined;
    listed.push({ path, size, kind, ...(fence ? { fence } : {}) });
  }

  out.push(`Files in this archive (${listed.length}):\n`);
  for (const { path, size } of listed) out.push(`- ${path}${size !== undefined ? ` (${formatBytes(size)})` : ''}\n`);
  out.push('\n');

  let index = 0;
  for await (const entry of entries()) {
    if (out.full) break;
    const about = listed[index++];
    try {
      if (about.fence) await addText(entry, about, about.fence, out);
      else if (['document', 'legacy-office', 'pdf'].includes(about.kind.family)) await addDocument(entry, about, out);
    } catch {
      out.push(`\n\n### ${entry.path}\n(could not be read)\n\n`);
    }
    await out.settled();
  }
  return { files: listed.length };
}
