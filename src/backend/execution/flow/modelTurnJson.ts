import { types } from 'node:util';
import {
  isArchivePlainObject,
  isArchiveSchema,
  isOwnedArchiveDescriptor,
  projectArchiveSchema,
} from '@/backend/services/model/adapters/ownedArchiveSchema';
import { mediaTypeFromMime } from '@/shared/types/model/media';
import type { ModelTurnMediaDescriptor } from '@/shared/types/modelTurn';
import { nameOfPiece } from './modelTurnFrames';

/** A picture, sound or file of a request: its bytes, or where they lie. */
export type RequestMedia = { data: Buffer } | { file: string };
/** `undefined` for a file that cannot be read any more. */
export type KeptMedia = { sha256: string; byteLength: number } | undefined;

/** One part of a request: text, or an element of a list. */
export type RequestPart = { text: string } | { element: string } | { media: RequestMedia };

interface Member { lead: string; key: string; path: string; value: unknown; parent?: Record<string, unknown> }

const NESTED_LISTS = 3;
const MIME_TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf',
};

function leftOut(key: string): string | undefined {
  if (/(api[_-]?key|authorization|cookie|(?:^|[_-])(?:access[_-]?|refresh[_-]?|oauth[_-]?)?token$|secret|password|signature)/i.test(key)) return '[redacted]';
  if (key === 'env') return '[environment omitted]';
  if (key === 'abortController') return '[AbortController]';
  if (key === 'signal' || key === 'abortSignal') return '[AbortSignal]';
}

function withoutSecrets(text: string): string {
  if (!/^https?:\/\//i.test(text)) return text;
  try {
    const url = new URL(text);
    if (url.username) url.username = '[redacted]';
    if (url.password) url.password = '[redacted]';
    for (const key of [...url.searchParams.keys()]) {
      if (/(token|key|signature|credential|auth|secret|password)/i.test(key)) url.searchParams.set(key, '[redacted]');
    }
    return url.toString();
  } catch {
    return text;
  }
}

function mimeTypeBeside(parent: Record<string, unknown>): string | undefined {
  for (const key of ['mimeType', 'mime_type', 'media_type']) {
    const value = parent[key];
    if (typeof value === 'string' && value.includes('/')) return value;
  }
  const format = typeof parent.format === 'string' ? parent.format.toLowerCase() : undefined;
  if (format && ['wav', 'mp3', 'flac', 'm4a', 'aac', 'ogg'].includes(format)) return `audio/${format === 'mp3' ? 'mpeg' : format}`;
}

function dataUrl(text: string): { mimeType: string; base64: string } | undefined {
  if (!/^data:/i.test(text)) return undefined;
  const comma = text.indexOf(',');
  const [head, mimeType] = /^data:([^;,]+)?(?:;[^,]*)?;base64$/i.exec(text.slice(0, Math.max(0, comma))) ?? [];
  const base64 = text.slice(comma + 1);
  if (head === undefined || !base64 || /[^A-Za-z0-9+/=\r\n]/.test(base64)) return undefined;
  return { mimeType: mimeType || 'application/octet-stream', base64 };
}

const fileName = (file: string) => file.split(/[\\/]/).at(-1)!;

/**
 * The JSON of a request as it is archived: without credentials and without what only runs, and with every picture, sound
 * and file in a file of its own. Whoever iterates keeps each medium and answers with its hash.
 */
export class RequestJson {
  readonly media: ModelTurnMediaDescriptor[] = [];
  private readonly around = new Set<object>();
  private readonly kept = new Map<string, KeptMedia>();

  /** Lists are given element by element, so that each one can be stored once. */
  *parts(value: unknown, path: string, nested = NESTED_LISTS): Generator<RequestPart, void, KeptMedia> {
    if (nested === 0 || !this.isContainer(value)) {
      yield { text: yield* this.json(value, path) };
      return;
    }
    const isList = Array.isArray(value);
    this.around.add(value);
    yield { text: isList ? '[' : '{' };
    for (const member of this.membersOf(value, path)) {
      if (!isList && this.isContainer(member.value) && leftOut(member.key) === undefined) {
        yield { text: member.lead };
        yield* this.parts(member.value, member.path, nested - 1);
      } else {
        const text = member.lead + (yield* this.member(member));
        yield isList ? { element: text } : { text };
      }
    }
    yield { text: isList ? ']' : '}' };
    this.around.delete(value);
  }

  *json(value: unknown, path: string, key = '', parent?: Record<string, unknown>): Generator<RequestPart, string, KeptMedia> {
    if (typeof value === 'string') return yield* this.string(value, path, key, parent);
    if (typeof value === 'function') return '"[function omitted]"';
    if (typeof value === 'bigint' || typeof value === 'symbol') return JSON.stringify(String(value));
    if (value === undefined) return 'null';
    if (value === null || typeof value !== 'object' || isOwnedArchiveDescriptor(value)) return JSON.stringify(value);
    if (this.around.has(value)) return '"[circular]"';
    if (!types.isProxy(value) && isArchiveSchema(value)) {
      let schema: unknown;
      try { schema = projectArchiveSchema(value); }
      catch { return '"[schema could not be serialized]"'; }
      return yield* this.json(schema, path, key, parent);
    }
    if (!this.isContainer(value)) return '"[object omitted]"';
    this.around.add(value);
    let text = '';
    for (const member of this.membersOf(value, path)) text += member.lead + (yield* this.member(member));
    this.around.delete(value);
    return Array.isArray(value) ? `[${text}]` : `{${text}}`;
  }

  private isContainer(value: unknown): value is object {
    return typeof value === 'object' && value !== null && !types.isProxy(value) && !this.around.has(value)
      && !isOwnedArchiveDescriptor(value) && (Array.isArray(value) || isArchivePlainObject(value));
  }

  private *membersOf(value: object, path: string): Generator<Member> {
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        yield { lead: index ? ',' : '', key: String(index), path: `${path}[${index}]`, value: value[index] };
      }
      return;
    }
    const parent = value as Record<string, unknown>;
    let first = true;
    for (const key of Object.keys(parent)) {
      if (parent[key] === undefined && leftOut(key) === undefined) continue;
      yield { lead: `${first ? '' : ','}${JSON.stringify(key)}:`, key, path: `${path}.${key}`, value: parent[key], parent };
      first = false;
    }
  }

  private *member({ key, path, value, parent }: Member): Generator<RequestPart, string, KeptMedia> {
    if (!parent) return yield* this.json(value, path, key);
    const instead = leftOut(key);
    if (instead !== undefined) return JSON.stringify(instead);
    if (key === 'path' && parent.type === 'local_image' && typeof value === 'string') {
      const name = fileName(value);
      const mimeType = MIME_TYPES[name.split('.').at(-1)!.toLowerCase()] ?? 'application/octet-stream';
      const kept = yield* this.medium(value, path, mimeType, 'file', name);
      if (kept) return kept;
    }
    return yield* this.json(value, path, key, parent);
  }

  private *string(value: string, path: string, key: string, parent?: Record<string, unknown>): Generator<RequestPart, string, KeptMedia> {
    const url = dataUrl(value);
    if (url) return (yield* this.medium(url.base64, path, url.mimeType, 'data-url')) ?? JSON.stringify(value);
    if (parent && (key === 'data' || key === 'file_data')) {
      const mimeType = mimeTypeBeside(parent);
      if (mimeType || ['base64', 'input_audio', 'inline_data', 'inlineData'].includes(String(parent.type))) {
        const name = typeof parent.filename === 'string' ? parent.filename : undefined;
        const kept = yield* this.medium(value, path, mimeType ?? 'application/octet-stream', 'base64', name);
        if (kept) return kept;
      }
    }
    return JSON.stringify(withoutSecrets(value));
  }

  /** The same picture often stands in several parts of one request; it is unpacked once. */
  private *medium(
    source: string, parameterPath: string, mimeType: string, encoding: ModelTurnMediaDescriptor['encoding'], filename?: string,
  ): Generator<RequestPart, string | undefined, KeptMedia> {
    if (!this.kept.has(source)) {
      if (encoding === 'file') this.kept.set(source, yield { media: { file: source } });
      else {
        const data = Buffer.from(source.replace(/\s/g, ''), 'base64');
        this.kept.set(source, data.length ? yield { media: { data } } : undefined);
      }
    }
    const kept = this.kept.get(source);
    if (!kept) return undefined;
    const { byteLength, sha256 } = kept;
    // Named by what it is: the same medium leaves the text of its message the same in every request.
    const id = nameOfPiece(JSON.stringify([sha256, mimeType, encoding, filename]));
    this.media.push({ id, parameterPath, kind: mediaTypeFromMime(mimeType), mimeType, byteLength, sha256, encoding, ...(filename ? { filename } : {}) });
    return JSON.stringify({ __flujoArchivedMedia: { id, mimeType, byteLength, sha256, encoding } });
  }
}
