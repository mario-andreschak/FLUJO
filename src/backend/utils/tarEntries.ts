import { collect } from './collect';

/** One file of an archive. Its content can only be read before the next one is asked for. */
export interface TarEntry {
  path: string;
  size: number;
  content: AsyncIterable<Buffer>;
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

export async function isTar(source: AsyncIterable<Buffer>): Promise<boolean> {
  const reader = new PieceReader(source);
  const block = await reader.block();
  await reader.close();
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

/** The plain files of a tar archive, one after the other. Folders and links are left out. */
export async function* tarEntries(tar: AsyncIterable<Buffer>): AsyncGenerator<TarEntry> {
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
