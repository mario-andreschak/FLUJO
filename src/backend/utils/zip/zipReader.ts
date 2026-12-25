import { Readable } from 'node:stream';
import { crc32, createInflateRaw } from 'node:zlib';
import {
  CENTRAL, DEFLATED, DESCRIPTOR, END, END64, FULL16, FULL32, HAS_DESCRIPTOR, LARGE, LOCAL, LOCATOR64, STORED, type ZipMember,
} from './zipFormat';

export interface ZipInput {
  readonly size: number;
  read(position: number, length: number): Promise<Buffer>;
  range(position: number, length: number): AsyncIterable<Buffer>;
}

/** An entry together with the place where its content starts. */
export interface StoredZipMember extends ZipMember { data: number }

export class ZipFormatError extends Error {
  constructor(message = 'This ZIP file is damaged or incomplete.') {
    super(message);
    this.name = 'ZipFormatError';
  }
}

const TAIL = 22 + FULL16;
const DIRECTORY_WINDOW = 256 * 1024;
const HEADER_WINDOW = 4 * 1024;
const BLOB_BLOCK = 256 * 1024;
/** Large enough that a well packed file does not wait for a helper thread every 16 KB. */
const UNPACKED_BLOCK = 256 * 1024;

/** Reads small pieces that lie close together with few reads of the file. */
function windowed(input: ZipInput, limit: number, window: number) {
  let start = 0;
  let bytes: Buffer = Buffer.alloc(0);
  return async (position: number, length: number): Promise<Buffer> => {
    if (position + length > limit) throw new ZipFormatError();
    if (position < start || position + length > start + bytes.length) {
      start = position;
      bytes = await input.read(position, Math.min(Math.max(window, length), limit - position));
    }
    return bytes.subarray(position - start, position - start + length);
  };
}

function wide(bytes: Buffer, at: number): number {
  const value = Number(bytes.readBigUInt64LE(at));
  if (!Number.isSafeInteger(value)) throw new ZipFormatError();
  return value;
}

/** The large values an entry keeps in its extra field, in the order in which their small fields are full. */
function largeValues(extra: Buffer, wanted: number): number[] | undefined {
  for (let at = 0; at + 4 <= extra.length;) {
    const length = extra.readUInt16LE(at + 2);
    if (at + 4 + length > extra.length) throw new ZipFormatError();
    if (extra.readUInt16LE(at) === LARGE) {
      if (length < 8 * wanted) throw new ZipFormatError();
      return Array.from({ length: wanted }, (_, index) => wide(extra, at + 4 + 8 * index));
    }
    at += 4 + length;
  }
  return undefined;
}

export function blobZipInput(blob: Blob): ZipInput {
  const read = async (position: number, length: number) => {
    const bytes = Buffer.from(await blob.slice(position, position + length).arrayBuffer());
    if (bytes.length !== length) throw new ZipFormatError();
    return bytes;
  };
  return {
    size: blob.size,
    read,
    async *range(position, length) {
      for (let offset = 0; offset < length; offset += BLOB_BLOCK) yield await read(position + offset, Math.min(BLOB_BLOCK, length - offset));
    },
  };
}

async function findDirectory(input: ZipInput) {
  const tail = await input.read(Math.max(0, input.size - TAIL), Math.min(input.size, TAIL));
  let at = tail.length - 22;
  while (at >= 0 && !(tail.readUInt32LE(at) === END && at + 22 + tail.readUInt16LE(at + 20) === tail.length)) at--;
  if (at < 0 || tail.readUInt16LE(at + 4) || tail.readUInt16LE(at + 6) || tail.readUInt16LE(at + 8) !== tail.readUInt16LE(at + 10)) throw new ZipFormatError();
  const last = input.size - tail.length + at;
  const small = { count: tail.readUInt16LE(at + 10), size: tail.readUInt32LE(at + 12), start: tail.readUInt32LE(at + 16), end: last };
  const locator = last >= 20 ? await input.read(last - 20, 20) : undefined;
  if (locator?.readUInt32LE(0) !== LOCATOR64) return small;
  const end = wide(locator, 8);
  if (end + 56 > last) throw new ZipFormatError();
  const record = await input.read(end, 56);
  if (record.readUInt32LE(0) !== END64 || wide(record, 24) !== wide(record, 32) || end + 12 + wide(record, 4) !== last - 20) throw new ZipFormatError();
  return { count: wide(record, 32), size: wide(record, 40), start: wide(record, 48), end };
}

/**
 * Reads what a ZIP file of any size contains. Every entry is compared with its own header, and no
 * two may share bytes, so what the table of contents promises is what a later read finds.
 */
export async function readZipMembers(input: ZipInput): Promise<StoredZipMember[]> {
  const directory = await findDirectory(input);
  if (directory.start + directory.size !== directory.end) throw new ZipFormatError();
  const members: StoredZipMember[] = [];
  const look = windowed(input, directory.end, DIRECTORY_WINDOW);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let at = directory.start;
  for (let index = 0; index < directory.count; index++) {
    const entry = Buffer.from(await look(at, 46));
    const nameLength = entry.readUInt16LE(28);
    const extraLength = entry.readUInt16LE(30);
    const flags = entry.readUInt16LE(8);
    const method = entry.readUInt16LE(10);
    if (entry.readUInt32LE(0) !== CENTRAL || (flags & 1) || entry.readUInt16LE(34) !== 0 || ![STORED, DEFLATED].includes(method)) throw new ZipFormatError();
    const variable = await look(at + 46, nameLength + extraLength);
    let name: string;
    try { name = decoder.decode(variable.subarray(0, nameLength)); } catch { throw new ZipFormatError(); }
    const fields = [entry.readUInt32LE(24), entry.readUInt32LE(20), entry.readUInt32LE(42)];
    const large = largeValues(variable.subarray(nameLength), fields.filter(value => value === FULL32).length) ?? [];
    const [size, compressed, offset] = fields.map(value => value === FULL32 ? large.shift() ?? value : value);
    members.push({
      name, directory: name.endsWith('/'), size, compressed, crc: entry.readUInt32LE(16), method,
      mode: entry.readUInt32LE(38) >>> 16, time: entry.readUInt32LE(12), flags, offset, end: 0, data: 0,
    });
    at += 46 + nameLength + extraLength + entry.readUInt16LE(32);
  }
  if (at !== directory.end) throw new ZipFormatError();

  const inspect = windowed(input, directory.start, HEADER_WINDOW);
  let free = 0;
  for (const member of [...members].sort((a, b) => a.offset - b.offset)) {
    if (member.offset < free) throw new ZipFormatError();
    const header = Buffer.from(await inspect(member.offset, 30));
    const name = Buffer.from(member.name);
    if (header.readUInt32LE(0) !== LOCAL || header.readUInt16LE(6) !== member.flags || header.readUInt16LE(8) !== member.method
        || header.readUInt16LE(26) !== name.length || !(await inspect(member.offset + 30, name.length)).equals(name)) throw new ZipFormatError();
    const extra = await inspect(member.offset + 30 + name.length, header.readUInt16LE(28));
    const large = largeValues(extra, 2);
    member.data = member.offset + 30 + name.length + extra.length;
    member.end = member.data + member.compressed;
    if (member.end > directory.start) throw new ZipFormatError();
    const expected = [member.crc, member.compressed, member.size];
    if (member.flags & HAS_DESCRIPTOR) {
      const signed = (await inspect(member.end, 4)).readUInt32LE(0) === DESCRIPTOR;
      const length = large ? 20 : 12;
      const trailer = await inspect(member.end + (signed ? 4 : 0), length);
      const found = [trailer.readUInt32LE(0), ...(large ? [wide(trailer, 4), wide(trailer, 12)] : [trailer.readUInt32LE(4), trailer.readUInt32LE(8)])];
      if (found.some((value, index) => value !== expected[index])) throw new ZipFormatError();
      member.end += length + (signed ? 4 : 0);
    } else {
      const [small, smallSize] = [header.readUInt32LE(18), header.readUInt32LE(22)];
      const found = [header.readUInt32LE(14), small === FULL32 && large ? large[1] : small, smallSize === FULL32 && large ? large[0] : smallSize];
      if (found.some((value, index) => value !== expected[index])) throw new ZipFormatError();
    }
    free = member.end;
  }
  return members;
}

/** The content of one entry. It ends with an error when the bytes are not the ones that were packed. */
export async function* zipMemberChunks(input: Pick<ZipInput, 'range'>, member: StoredZipMember): AsyncGenerator<Buffer> {
  const packed = Readable.from(input.range(member.data, member.compressed), { objectMode: false, highWaterMark: 64 * 1024 });
  const inflater = member.method === DEFLATED ? createInflateRaw({ chunkSize: UNPACKED_BLOCK }) : undefined;
  const stream = inflater ? packed.pipe(inflater) : packed;
  if (inflater) packed.on('error', error => inflater.destroy(error));
  let size = 0;
  let crc = 0;
  try {
    for await (const value of stream) {
      const bytes = value as Buffer;
      size += bytes.length;
      if (size > member.size) throw new ZipFormatError();
      crc = crc32(bytes, crc);
      yield bytes;
    }
    if (size !== member.size || crc !== member.crc || (inflater && inflater.bytesWritten !== member.compressed)) throw new ZipFormatError();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code?.startsWith('Z_')) throw new ZipFormatError();
    throw error;
  } finally {
    packed.destroy();
    stream.destroy();
  }
}
