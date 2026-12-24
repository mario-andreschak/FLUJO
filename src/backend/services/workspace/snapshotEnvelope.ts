import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { readExactly } from '@/backend/utils/zip/zipFile';
import type { ZipInput } from '@/backend/utils/zip/zipReader';
import { ANY_SIZE_VERSION, SNAPSHOT_ENCRYPTION, type EnvelopeVersion } from './snapshotTransfer';

/** How the bytes of a snapshot are wrapped on their way into its file. */
export interface SnapshotWrapping {
  open(): Iterable<Buffer>;
  add(bytes: Buffer): Iterable<Buffer>;
  close(): Iterable<Buffer>;
}

const { format: FORMAT, v2Aad: V2_AAD } = SNAPSHOT_ENCRYPTION;
const BLOCK = 1024 * 1024;
const TAG = 16;
const BASE64_BLOCK = 48 * 1024;
const HEADER_LIMIT = 1024;

const plain: SnapshotWrapping = { open: () => [], add: bytes => [bytes], close: () => [] };

/** Version 2: one JSON object around one encrypted text. */
function jsonWrapping(key: Buffer): SnapshotWrapping {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(V2_AAD));
  let carry: Buffer = Buffer.alloc(0);
  function* encode(bytes: Buffer, final = false) {
    const joined = carry.length ? Buffer.concat([carry, bytes]) : bytes;
    const end = final ? joined.length : joined.length - joined.length % 3;
    for (let at = 0; at < end; at += BASE64_BLOCK) yield Buffer.from(joined.subarray(at, Math.min(end, at + BASE64_BLOCK)).toString('base64'));
    carry = Buffer.from(joined.subarray(end));
  }
  return {
    open: () => [Buffer.from(`{"format":"${FORMAT}","version":2,"iv":"${iv.toString('base64')}","data":"`)],
    add: bytes => encode(cipher.update(bytes)),
    *close() {
      yield* encode(cipher.final(), true);
      yield Buffer.from(`","tag":"${cipher.getAuthTag().toString('base64')}"}`);
    },
  };
}

/** Every block has its own place in the nonce, and the last one says that it is the last. */
function blockNonce(index: number, last: boolean): Buffer {
  const nonce = Buffer.alloc(12);
  nonce.writeUInt8(last ? 1 : 0, 0);
  nonce.writeBigUInt64BE(BigInt(index), 4);
  return nonce;
}

const blockKey = (key: Buffer, salt: Buffer) => Buffer.from(hkdfSync('sha256', key, salt, `${FORMAT}:v${ANY_SIZE_VERSION}`, 32));

/** Version 3: one line that names the format, then blocks that are encrypted one by one, so any size can be read from any place. */
function blockWrapping(key: Buffer): SnapshotWrapping {
  const salt = randomBytes(32);
  const own = blockKey(key, salt);
  const header = Buffer.from(`${JSON.stringify({ format: FORMAT, version: ANY_SIZE_VERSION, salt: salt.toString('base64'), block: BLOCK })}\n`);
  let index = 0;
  let pending: Buffer = Buffer.alloc(0);
  const seal = (bytes: Buffer, last: boolean) => {
    const cipher = createCipheriv('aes-256-gcm', own, blockNonce(index++, last));
    cipher.setAAD(header);
    return Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  };
  return {
    open: () => [header],
    *add(bytes) {
      pending = pending.length ? Buffer.concat([pending, bytes]) : bytes;
      let at = 0;
      for (; pending.length - at > BLOCK; at += BLOCK) yield seal(pending.subarray(at, at + BLOCK), false);
      pending = Buffer.from(pending.subarray(at));
    },
    close: () => [seal(pending, true)],
  };
}

export function wrapSnapshot(key: Buffer | null, version: EnvelopeVersion): SnapshotWrapping {
  if (!key) return plain;
  return version === ANY_SIZE_VERSION ? blockWrapping(key) : jsonWrapping(key);
}

/** The version a wrapped snapshot names in its first bytes. Version 1 did not have to begin with it. */
export function namedEnvelopeVersion(start: Buffer): number | undefined {
  const named = new RegExp(`^\\{"format":"${FORMAT}","version":(\\d+)`).exec(start.toString('latin1'));
  return named ? Number(named[1]) : undefined;
}

/** Reads a version 3 snapshot where it lies; only the block that is needed is decrypted. */
export async function openSnapshotBlocks(file: FileHandle, fileSize: number, key: Buffer): Promise<ZipInput & { close(): Promise<void> }> {
  const start = await readExactly(file, 0, Math.min(HEADER_LIMIT, fileSize));
  const header = start.subarray(0, start.indexOf('\n') + 1);
  const { salt, block } = JSON.parse(header.toString('utf8')) as { salt: string; block: number };
  if (block !== BLOCK) throw new Error('Unknown block size.');
  const own = blockKey(key, Buffer.from(salt, 'base64'));
  const sealed = fileSize - header.length;
  const blocks = Math.ceil(sealed / (BLOCK + TAG));
  const size = sealed - blocks * TAG;
  let current: { index: number; bytes: Buffer } | undefined;
  const open = async (index: number): Promise<Buffer> => {
    if (current?.index === index) return current.bytes;
    const at = index * (BLOCK + TAG);
    const bytes = await readExactly(file, header.length + at, Math.min(BLOCK + TAG, sealed - at));
    const decipher = createDecipheriv('aes-256-gcm', own, blockNonce(index, index === blocks - 1));
    decipher.setAAD(header);
    decipher.setAuthTag(bytes.subarray(-TAG));
    current = { index, bytes: Buffer.concat([decipher.update(bytes.subarray(0, -TAG)), decipher.final()]) };
    return current.bytes;
  };
  await open(blocks - 1);
  async function* range(position: number, length: number) {
    for (let done = 0; done < length;) {
      const within = (position + done) % BLOCK;
      const bytes = await open(Math.floor((position + done) / BLOCK));
      const piece = bytes.subarray(within, within + Math.min(length - done, 256 * 1024));
      done += piece.length;
      yield Buffer.from(piece);
    }
  }
  return {
    size,
    range,
    async read(position, length) {
      if (position < 0 || position + length > size) throw new Error('Read beyond the end of the snapshot.');
      const pieces: Buffer[] = [];
      for await (const piece of range(position, length)) pieces.push(piece);
      return Buffer.concat(pieces);
    },
    async close() {
      own.fill(0);
      await file.close();
    },
  };
}
