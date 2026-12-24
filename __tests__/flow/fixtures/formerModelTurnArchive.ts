import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  isArchivePlainObject,
  isArchiveSchema,
  isOwnedArchiveDescriptor,
  projectArchiveSchema,
} from '@/backend/services/model/adapters/ownedArchiveSchema';
import { mediaTypeFromMime } from '@/shared/types/model/media';
import type { ModelTurnMediaDescriptor } from '@/shared/types/modelTurn';
import type { ArchiveModelDispatchInput } from '@/backend/execution/flow/modelTurnArchive';

/** How requests were archived until version 2: each one completely, in a file of its own. The new way is compared with it. */
interface Written { media: ModelTurnMediaDescriptor[]; files: Map<string, Buffer> }

function omission(key: string): string | undefined {
  if (/(api[_-]?key|authorization|cookie|(?:^|[_-])(?:access[_-]?|refresh[_-]?|oauth[_-]?)?token$|secret|password|signature)/i.test(key)) return '[redacted]';
  if (key === 'env') return '[environment omitted]';
  if (key === 'abortController') return '[AbortController]';
  if (key === 'signal' || key === 'abortSignal') return '[AbortSignal]';
}

function inferredMime(parent?: Record<string, unknown>): string | undefined {
  if (!parent) return undefined;
  for (const key of ['mimeType', 'mime_type', 'media_type']) {
    const value = parent[key];
    if (typeof value === 'string' && value.includes('/')) return value;
  }
  if (typeof parent.format === 'string') {
    const format = parent.format.toLowerCase();
    if (['wav', 'mp3', 'flac', 'm4a', 'aac', 'ogg'].includes(format)) return `audio/${format === 'mp3' ? 'mpeg' : format}`;
  }
}

function redactRemoteUrl(value: string): string {
  if (!/^https?:\/\//i.test(value)) return value;
  try {
    const url = new URL(value);
    if (url.username) url.username = '[redacted]';
    if (url.password) url.password = '[redacted]';
    for (const key of [...url.searchParams.keys()]) {
      if (/(token|key|signature|credential|auth|secret|password)/i.test(key)) url.searchParams.set(key, '[redacted]');
    }
    return url.toString();
  } catch {
    return value;
  }
}

function archiveBinary(
  written: Written, parameterPath: string, mimeType: string, data: Buffer, encoding: ModelTurnMediaDescriptor['encoding'], filename?: string,
) {
  const sha256 = createHash('sha256').update(data).digest('hex'), id = randomUUID();
  written.files.set(sha256, data);
  written.media.push({
    id, parameterPath, kind: mediaTypeFromMime(mimeType), mimeType, byteLength: data.byteLength, sha256, encoding, ...(filename ? { filename } : {}),
  });
  return { __flujoArchivedMedia: { id, mimeType, byteLength: data.byteLength, sha256, encoding } };
}

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf',
};

async function sanitize(
  value: unknown, at: string, written: Written, parent?: Record<string, unknown>, key = '', seen = new WeakSet<object>(),
): Promise<unknown> {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const url = /^data:([^;,]+)?(?:;[^,]*)?;base64,([A-Za-z0-9+/=\r\n]+)$/i.exec(value);
    if (url) return archiveBinary(written, at, url[1] || 'application/octet-stream', Buffer.from(url[2].replace(/\s/g, ''), 'base64'), 'data-url');
    const isMedia = parent && ['data', 'file_data'].includes(key)
      && (['base64', 'input_audio', 'inline_data', 'inlineData'].includes(String(parent.type)) || Boolean(inferredMime(parent)));
    if (isMedia) {
      const bytes = Buffer.from(value.replace(/\s/g, ''), 'base64');
      if (bytes.byteLength > 0) {
        return archiveBinary(written, at, inferredMime(parent) ?? 'application/octet-stream', bytes, 'base64',
          typeof parent.filename === 'string' ? parent.filename : undefined);
      }
    }
    return redactRemoteUrl(value);
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function') return '[function omitted]';
  if (typeof value !== 'object') return String(value);
  if (isOwnedArchiveDescriptor(value)) return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  try {
    if (isArchiveSchema(value)) {
      try {
        const projected = projectArchiveSchema(value);
        return isOwnedArchiveDescriptor(projected) ? projected : await sanitize(projected, at, written, parent, key, seen);
      } catch {
        return '[schema could not be serialized]';
      }
    }
    if (Array.isArray(value)) {
      const out = [];
      for (let index = 0; index < value.length; index++) out.push(await sanitize(value[index], `${at}[${index}]`, written, undefined, String(index), seen));
      return out;
    }
    if (!isArchivePlainObject(value)) return '[object omitted]';
    const source = value as Record<string, unknown>, out: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(source)) {
      const omitted = omission(name);
      if (omitted !== undefined) out[name] = omitted;
      else if (name === 'path' && source.type === 'local_image' && typeof child === 'string') {
        const bytes = await fs.readFile(child).catch(() => undefined);
        out[name] = bytes
          ? archiveBinary(written, `${at}.${name}`, MIME_BY_EXTENSION[path.extname(child).toLowerCase()] ?? 'application/octet-stream', bytes, 'file', path.basename(child))
          : await sanitize(child, `${at}.${name}`, written, source, name, seen);
      } else out[name] = await sanitize(child, `${at}.${name}`, written, source, name, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export async function formerRequest(input: Pick<ArchiveModelDispatchInput, 'canonicalMessages' | 'genericWire' | 'sdkRequest' | 'modelInput'>) {
  const written: Written = { media: [], files: new Map() };
  const canonicalMessages = await sanitize(input.canonicalMessages, 'canonicalMessages', written);
  const genericWire = await sanitize(input.genericWire, 'genericWire', written);
  const sdkRequest = await sanitize(input.sdkRequest, 'sdkRequest', written);
  const { provenance, counts, contextCompaction } = input.modelInput ?? {};
  return { request: { canonicalMessages, genericWire, sdkRequest, media: written.media, provenance, counts, contextCompaction }, files: written.files };
}

/** The names of media were drawn by lot. Here they are told by what they name, so that two archives can be compared. */
export function withPlainMedia(text: string): string {
  let plain = text;
  for (const { id, sha256, mimeType, encoding, filename } of (JSON.parse(text) as { media: ModelTurnMediaDescriptor[] }).media) {
    plain = plain.replaceAll(`"id":"${id}"`, `"id":${JSON.stringify([sha256, mimeType, encoding, filename].join(' '))}`);
  }
  return plain;
}

export interface FormerDispatch extends Omit<ArchiveModelDispatchInput, 'durableContext'> {
  id: string;
  timestamp: number;
  outcome?: 'completed' | 'error' | 'cancelled';
}

/** Writes a request as version 1 or 2 did. Long chats wrote their messages at the end of version 2. Returns its text. */
export async function writeFormerTurn(directory: string, dispatch: FormerDispatch, version: 1 | 2, isLong = false): Promise<string> {
  const { request, files } = await formerRequest(dispatch);
  const { id, conversationId, runId, nodeId, nodeName, modelId, modelName, adapter, operation, timestamp, attempt, outcome, modelInput } = dispatch;
  const entry = {
    id, conversationId, runId, node: { nodeId, nodeName }, modelId, modelName, adapter, operation, timestamp,
    outcome: version === 1 ? outcome ?? 'running' : 'running', attempt, inputMode: modelInput?.inputMode,
    canonicalMessageCount: dispatch.canonicalMessages.length, wireMessageCount: dispatch.genericWire.length,
    mediaCount: request.media.length, archiveVersion: version,
  };
  const { canonicalMessages, ...others } = request;
  const text = isLong
    ? `${JSON.stringify({ version, entry, ...others }).slice(0, -1)},"canonicalMessages":${JSON.stringify(canonicalMessages)}}`
    : JSON.stringify({ version, entry, ...request });
  const chat = path.join(directory, conversationId);
  await fs.mkdir(path.join(chat, 'media'), { recursive: true });
  for (const [sha256, bytes] of files) await fs.writeFile(path.join(chat, 'media', sha256), bytes);
  await fs.writeFile(path.join(chat, `${id}${version === 2 ? '.v2' : ''}.json.gz`), gzipSync(text));
  if (version === 2 && outcome) {
    await fs.writeFile(path.join(chat, `${id}.outcome.json`), JSON.stringify({ version: 1, archiveVersion: 2, conversationId, dispatchId: id, outcome }));
  }
  return text;
}
