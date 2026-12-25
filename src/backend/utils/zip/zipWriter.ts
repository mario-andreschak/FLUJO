import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { crc32, createDeflateRaw, deflateRaw, deflateRawSync } from 'node:zlib';
import {
  CENTRAL, DEFLATED, DESCRIPTOR, DIRECTORY_TYPE, END, END64, FILE_TYPE, FULL16, FULL32, HAS_DESCRIPTOR, LARGE, LOCAL,
  LOCATOR64, STORED, UTF8_NAMES, type ZipMember,
} from './zipFormat';

export interface ZipOutput {
  /** How many bytes were written so far. */
  readonly position: number;
  write(bytes: Buffer): Promise<void>;
  /** Only where earlier bytes can still be changed: then no entry needs a trailer. */
  rewrite?(position: number, bytes: Buffer): Promise<void>;
  /** Forgets everything from there on. Without it, an entry that could not be read to its end leaves unused bytes. */
  rewind?(position: number): Promise<void>;
}

export interface ZipEntryOptions {
  /** How many bytes are coming, when that is known. */
  size?: number;
  mode?: number;
  modified?: Date;
}

const LEVEL = 3;
const SAMPLE = 256 * 1024;
/** Compressed data can be a little larger than its source. */
const MAY_BE_LARGE = 0xff000000;
const deflateInBackground = promisify<Buffer, { level: number }, Buffer>(deflateRaw);
/** Handing so few bytes to a background thread takes several times as long as packing them. */
const PACKED_AT_ONCE = 16 * 1024;

const deflateSample = async (sample: Buffer): Promise<Buffer> => sample.length <= PACKED_AT_ONCE
  ? deflateRawSync(sample, { level: LEVEL })
  : deflateInBackground(sample, { level: LEVEL });

function dosTime(date: Date): number {
  const year = Math.min(Math.max(date.getUTCFullYear(), 1980), 2107);
  const day = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
  const time = (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  return ((day << 16) | time) >>> 0;
}

function largeField(values: number[]): Buffer {
  const field = Buffer.alloc(values.length ? 4 + 8 * values.length : 0);
  if (!values.length) return field;
  field.writeUInt16LE(LARGE, 0);
  field.writeUInt16LE(8 * values.length, 2);
  values.forEach((value, index) => field.writeBigUInt64LE(BigInt(value), 4 + 8 * index));
  return field;
}

function localHeader(member: ZipMember, large: boolean): Buffer {
  const name = Buffer.from(member.name);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL, 0);
  header.writeUInt16LE(large ? 45 : 20, 4);
  header.writeUInt16LE(member.flags, 6);
  header.writeUInt16LE(member.method, 8);
  header.writeUInt32LE(member.time, 10);
  header.writeUInt32LE(member.crc, 14);
  header.writeUInt32LE(large ? FULL32 : member.compressed, 18);
  header.writeUInt32LE(large ? FULL32 : member.size, 22);
  const extra = largeField(large ? [member.size, member.compressed] : []);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, name, extra]);
}

function descriptor({ crc, compressed, size }: ZipMember, large: boolean): Buffer {
  const trailer = Buffer.alloc(large ? 24 : 16);
  trailer.writeUInt32LE(DESCRIPTOR, 0);
  trailer.writeUInt32LE(crc, 4);
  if (large) {
    trailer.writeBigUInt64LE(BigInt(compressed), 8);
    trailer.writeBigUInt64LE(BigInt(size), 16);
  } else {
    trailer.writeUInt32LE(compressed, 8);
    trailer.writeUInt32LE(size, 12);
  }
  return trailer;
}

function centralHeader(member: ZipMember): Buffer {
  const name = Buffer.from(member.name);
  const extra = largeField([member.size, member.compressed, member.offset].filter(value => value >= FULL32));
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL, 0);
  header.writeUInt16LE((3 << 8) | 45, 4);
  header.writeUInt16LE(extra.length ? 45 : 20, 6);
  header.writeUInt16LE(member.flags, 8);
  header.writeUInt16LE(member.method, 10);
  header.writeUInt32LE(member.time, 12);
  header.writeUInt32LE(member.crc, 16);
  header.writeUInt32LE(Math.min(member.compressed, FULL32), 20);
  header.writeUInt32LE(Math.min(member.size, FULL32), 24);
  header.writeUInt16LE(name.length, 28);
  header.writeUInt16LE(extra.length, 30);
  header.writeUInt32LE(((member.mode << 16) | (member.directory ? 0x10 : 0)) >>> 0, 38);
  header.writeUInt32LE(Math.min(member.offset, FULL32), 42);
  return Buffer.concat([header, name, extra]);
}

/** Splits a source into its first bytes and, when there are more, everything after them. */
async function sampled(source: AsyncIterable<Buffer>) {
  const chunks = source[Symbol.asyncIterator]();
  const first: Buffer[] = [];
  let length = 0;
  while (length < SAMPLE) {
    const next = await chunks.next();
    if (next.done) return { sample: Buffer.concat(first), whole: true as const };
    first.push(next.value);
    length += next.value.length;
  }
  const sample = Buffer.concat(first);
  return { sample, whole: false as const, all: (async function* () {
    yield sample;
    yield* { [Symbol.asyncIterator]: () => chunks };
  })() };
}

async function* once(bytes: Buffer) { yield bytes; }

/**
 * Writes a ZIP file of any size, one entry after the other, holding only its table of contents in
 * memory. Given the entries of a file that was left unfinished, it goes on after the last of them.
 */
export class ZipWriter {
  private readonly members: Map<string, ZipMember>;
  private fresh: ZipMember[] = [];

  constructor(private readonly output: ZipOutput, written: Iterable<ZipMember> = []) {
    this.members = new Map([...written].map(member => [member.name, member]));
  }

  get size(): number { return this.members.size; }
  has(name: string): boolean { return this.members.has(name); }
  member(name: string): ZipMember | undefined { return this.members.get(name); }
  names(): string[] { return [...this.members.keys()]; }

  /** Keeps what the writer wants to know about an entry when it goes on after an interruption. */
  note(member: ZipMember, note: ZipMember['note']): void {
    member.note = note;
    if (!this.fresh.includes(member)) this.fresh.push(member);
  }

  /** Forgets an entry and everything after it. */
  async dropFrom(name: string): Promise<void> {
    const { offset } = this.members.get(name)!;
    await this.output.rewind!(offset);
    for (const member of this.members.values()) if (member.offset >= offset) this.members.delete(member.name);
    this.fresh = this.fresh.filter(member => member.offset < offset);
  }

  /** The entries finished since the last call. */
  takeFinished(): ZipMember[] {
    const finished = this.fresh;
    this.fresh = [];
    return finished;
  }

  async folder(name: string, { mode = DIRECTORY_TYPE | 0o700, modified = new Date() }: ZipEntryOptions = {}): Promise<ZipMember> {
    return this.whole({ name: name.endsWith('/') ? name : `${name}/`, directory: true, method: STORED, mode, modified }, Buffer.alloc(0), Buffer.alloc(0));
  }

  async file(name: string, content: Buffer | AsyncIterable<Buffer>, { size, mode = FILE_TYPE | 0o600, modified = new Date() }: ZipEntryOptions = {}): Promise<ZipMember> {
    const source = await sampled(Buffer.isBuffer(content) ? once(content) : content);
    const packed = await deflateSample(source.sample);
    const method = packed.length < source.sample.length * 0.95 ? DEFLATED : STORED;
    const entry = { name, directory: false, method, mode, modified };
    if (source.whole) return this.whole(entry, source.sample, method === DEFLATED ? packed : source.sample);

    const large = size === undefined || size >= MAY_BE_LARGE;
    const member = this.start(entry);
    if (!this.output.rewrite) member.flags |= HAS_DESCRIPTOR;
    await this.output.write(localHeader(member, large));
    async function* counted(chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        member.crc = crc32(chunk, member.crc);
        member.size += chunk.length;
        yield chunk;
      }
    }
    const chunks = Readable.from(counted(source.all), { objectMode: false });
    const packing = method === DEFLATED ? chunks.pipe(createDeflateRaw({ level: LEVEL })) : chunks;
    if (packing !== chunks) chunks.on('error', error => packing.destroy(error));
    try {
      for await (const chunk of packing as AsyncIterable<Buffer>) {
        member.compressed += chunk.length;
        await this.output.write(chunk);
      }
    } catch (error) {
      await this.output.rewind?.(member.offset);
      throw error;
    } finally {
      chunks.destroy();
      packing.destroy();
    }
    if (this.output.rewrite) await this.output.rewrite(member.offset, localHeader(member, large));
    else await this.output.write(descriptor(member, large));
    return this.keep(member);
  }

  async finish(): Promise<void> {
    const start = this.output.position;
    let pending: Buffer[] = [];
    let length = 0;
    const flush = async () => {
      await this.output.write(Buffer.concat(pending));
      pending = [];
      length = 0;
    };
    for (const member of this.members.values()) {
      const header = centralHeader(member);
      pending.push(header);
      length += header.length;
      if (length >= SAMPLE) await flush();
    }
    await flush();
    const end = this.output.position;
    const count = this.members.size;
    if (count >= FULL16 || end >= FULL32) {
      const tail = Buffer.alloc(76);
      tail.writeUInt32LE(END64, 0);
      tail.writeBigUInt64LE(BigInt(44), 4);
      tail.writeUInt16LE((3 << 8) | 45, 12);
      tail.writeUInt16LE(45, 14);
      tail.writeBigUInt64LE(BigInt(count), 24);
      tail.writeBigUInt64LE(BigInt(count), 32);
      tail.writeBigUInt64LE(BigInt(end - start), 40);
      tail.writeBigUInt64LE(BigInt(start), 48);
      tail.writeUInt32LE(LOCATOR64, 56);
      tail.writeBigUInt64LE(BigInt(end), 64);
      tail.writeUInt32LE(1, 72);
      await this.output.write(tail);
    }
    const last = Buffer.alloc(22);
    last.writeUInt32LE(END, 0);
    last.writeUInt16LE(Math.min(count, FULL16), 8);
    last.writeUInt16LE(Math.min(count, FULL16), 10);
    last.writeUInt32LE(Math.min(end - start, FULL32), 12);
    last.writeUInt32LE(Math.min(start, FULL32), 16);
    await this.output.write(last);
  }

  private start({ name, directory, method, mode, modified }: Pick<ZipMember, 'name' | 'directory' | 'method' | 'mode'> & { modified: Date }): ZipMember {
    return {
      name, directory, method, mode, time: dosTime(modified), flags: UTF8_NAMES,
      size: 0, compressed: 0, crc: 0, offset: this.output.position, end: 0,
    };
  }

  private async whole(entry: Parameters<ZipWriter['start']>[0], content: Buffer, packed: Buffer): Promise<ZipMember> {
    const member = { ...this.start(entry), size: content.length, compressed: packed.length, crc: crc32(content) };
    await this.output.write(Buffer.concat([localHeader(member, false), packed]));
    return this.keep(member);
  }

  private keep(member: ZipMember): ZipMember {
    member.end = this.output.position;
    this.members.set(member.name, member);
    this.fresh.push(member);
    return member;
  }
}
