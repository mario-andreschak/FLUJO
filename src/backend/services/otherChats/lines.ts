import { createReadStream, promises as fs } from 'node:fs';
import { pipeline } from 'node:stream';
import { createZstdDecompress } from 'node:zlib';
import { linesOf } from '@/backend/services/backups/chatFile';
import { isRecord } from '@/shared/utils/records';

export type Fields = Record<string, unknown>;

/** `value` is missing when the line is damaged. */
export interface ChatLine {
  number: number;
  /** Up to where the file is read with it. */
  end: number;
  value?: Fields;
}

function valueOf(line: Buffer): Fields | undefined {
  try {
    const value: unknown = JSON.parse(line.toString('utf8'));
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The lines of a chat, one after the other. What the other app writes right now comes with the next time. */
export async function* linesOfFile(file: string): AsyncGenerator<ChatLine> {
  const bytes = createReadStream(file, { highWaterMark: 256 * 1024 });
  const text = file.endsWith('.zst') ? pipeline(bytes, createZstdDecompress(), () => undefined) : bytes;
  let number = 0;
  let end = 0;
  let last: ChatLine | undefined;
  for await (const line of linesOf(text)) {
    if (last) yield last;
    end += line.length + 1;
    last = line.length > 0 ? { number, end, value: valueOf(line) } : undefined;
    number += 1;
  }
  if (last?.value) yield last;
}

const TAIL_BYTES = 64 * 1024;

/** The last lines of a file: at least one that is whole. */
export async function lastLines(file: string, size: number): Promise<Fields[]> {
  if (file.endsWith('.zst')) return [];
  const opened = await fs.open(file);
  try {
    for (let bytes = TAIL_BYTES; ; bytes *= 4) {
      const from = Math.max(0, size - bytes);
      const { buffer, bytesRead } = await opened.read(Buffer.alloc(size - from), 0, size - from, from);
      const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n').slice(from > 0 ? 1 : 0);
      const values = lines.map(line => valueOf(Buffer.from(line))).filter(value => value !== undefined);
      if (values.length > 0 || from === 0) return values;
    }
  } finally {
    await opened.close();
  }
}

export const textIn = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined;

export function timeIn(value: unknown): number | undefined {
  const time = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value * 1000 : NaN;
  return Number.isFinite(time) && time > 0 ? time : undefined;
}

export const recordsIn = (value: unknown): Fields[] => Array.isArray(value) ? value.filter(isRecord) : [];

/** A picture written as `data:image/png;base64,…`. */
export function fileOfDataUrl(url: unknown, name?: string) {
  const [, mimeType, data] = typeof url === 'string' ? /^data:([^;,]+);base64,([\s\S]*)$/.exec(url) ?? [] : [];
  return mimeType ? { name, mimeType, data: Buffer.from(data, 'base64') } : undefined;
}
