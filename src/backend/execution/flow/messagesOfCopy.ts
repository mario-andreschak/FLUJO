import { setImmediate as nextTurn } from 'node:timers/promises';
import { buildRunResourceUri, parseRunResourceUri } from '@/backend/services/runResources/address';
import type { FlujoChatMessage, LazyToolCallPayloads, LazyToolPayloadRef } from '@/shared/types/chat';
import type { ModelMediaPart } from '@/shared/types/model/media';

const MEDIA_PART_TYPES = new Set([
  'image_url', 'input_image', 'audio_url', 'input_audio', 'video_url', 'input_video', 'file', 'input_file',
]);
const CONTENT_URL = /^\/v1\/chat\/conversations\/([^/?#]+)\/resources\/([^/?#]+)\/content([?#][\s\S]*)?$/;

function uriForCopy(uri: string, conversationId: string, known: ReadonlySet<string>): string {
  const parsed = parseRunResourceUri(uri);
  return parsed && parsed.conversationId !== conversationId && known.has(parsed.id)
    ? buildRunResourceUri(conversationId, parsed.id)
    : uri;
}

function urlForCopy(url: string, conversationId: string, known: ReadonlySet<string>): string {
  const asUri = uriForCopy(url, conversationId, known);
  if (asUri !== url) return asUri;
  const match = CONTENT_URL.exec(url);
  if (!match) return url;
  try {
    const chat = decodeURIComponent(match[1]);
    const id = decodeURIComponent(match[2]);
    if (chat !== conversationId && known.has(id)) {
      return `/v1/chat/conversations/${encodeURIComponent(conversationId)}/resources/${encodeURIComponent(id)}/content${match[3] ?? ''}`;
    }
  } catch {
    return url;
  }
  return url;
}

function contentPartForCopy<T>(part: T, conversationId: string, known: ReadonlySet<string>): T {
  if (!part || typeof part !== 'object') return part;
  const record = part as Record<string, unknown>;
  if (typeof record.type !== 'string' || !MEDIA_PART_TYPES.has(record.type)) return part;
  let next: Record<string, unknown> | undefined;
  const set = (key: string, value: unknown) => {
    if (value === record[key]) return;
    next ??= { ...record };
    next[key] = value;
  };
  for (const key of ['image_url', 'audio_url', 'video_url', 'file'] as const) {
    const nested = record[key];
    if (typeof nested === 'string') {
      set(key, urlForCopy(nested, conversationId, known));
    } else if (nested && typeof nested === 'object') {
      const obj = nested as Record<string, unknown>;
      let nextNested: Record<string, unknown> | undefined;
      for (const field of ['url', 'file_data', 'file_url'] as const) {
        const value = obj[field];
        if (typeof value === 'string') {
          const updated = urlForCopy(value, conversationId, known);
          if (updated !== value) {
            nextNested ??= { ...obj };
            nextNested[field] = updated;
          }
        }
      }
      if (nextNested) set(key, nextNested);
    }
  }
  for (const field of ['url', 'file_data', 'file_url'] as const) {
    const value = record[field];
    if (typeof value === 'string') set(field, urlForCopy(value, conversationId, known));
  }
  return (next ?? part) as T;
}

function mediaForCopy(part: ModelMediaPart, conversationId: string, known: ReadonlySet<string>): ModelMediaPart {
  const resourceUri = part.resourceUri ? uriForCopy(part.resourceUri, conversationId, known) : undefined;
  const url = part.url ? urlForCopy(part.url, conversationId, known) : undefined;
  if (resourceUri === part.resourceUri && url === part.url && part.localPath === undefined) return part;
  const { localPath: _localPath, ...rest } = part;
  return {
    ...rest,
    ...(resourceUri !== undefined ? { resourceUri } : {}),
    ...(url !== undefined ? { url } : {}),
  };
}

function payloadRefForCopy(ref: LazyToolPayloadRef, conversationId: string, known: ReadonlySet<string>): LazyToolPayloadRef {
  const uri = uriForCopy(ref.uri, conversationId, known);
  const href = urlForCopy(ref.href, conversationId, known);
  return uri === ref.uri && href === ref.href ? ref : { ...ref, uri, href };
}

function toolPayloadsForCopy(
  toolPayloads: NonNullable<FlujoChatMessage['toolPayloads']>,
  conversationId: string,
  known: ReadonlySet<string>,
): NonNullable<FlujoChatMessage['toolPayloads']> {
  let changed = false;
  const next: Record<string, LazyToolCallPayloads> = {};
  for (const [callId, payloads] of Object.entries(toolPayloads)) {
    const args = payloads.arguments ? payloadRefForCopy(payloads.arguments, conversationId, known) : undefined;
    const result = payloads.result ? payloadRefForCopy(payloads.result, conversationId, known) : undefined;
    if (args !== payloads.arguments || result !== payloads.result) {
      changed = true;
      next[callId] = {
        ...payloads,
        ...(args ? { arguments: args } : {}),
        ...(result ? { result } : {}),
      };
    } else {
      next[callId] = payloads;
    }
  }
  return changed ? next : toolPayloads;
}

/** The words stay as they are, so what the AI has read before stays the same. Pictures, files and long results of a tool lead to the files of the copy. */
export function messageForCopy(message: FlujoChatMessage, conversationId: string, known: ReadonlySet<string>): FlujoChatMessage {
  let content = message.content;
  if (known.size > 0 && Array.isArray(message.content)) {
    let contentChanged = false;
    const parts = message.content.map(part => {
      const updated = contentPartForCopy(part, conversationId, known);
      if (updated !== part) contentChanged = true;
      return updated;
    });
    if (contentChanged) content = parts as typeof message.content;
  }
  let media = message.media;
  if (message.media) {
    let mediaChanged = false;
    const parts = message.media.map(part => {
      const updated = mediaForCopy(part, conversationId, known);
      if (updated !== part) mediaChanged = true;
      return updated;
    });
    if (mediaChanged) media = parts;
  }
  const toolPayloads = known.size > 0 && message.toolPayloads
    ? toolPayloadsForCopy(message.toolPayloads, conversationId, known)
    : message.toolPayloads;
  if (content === message.content && media === message.media && toolPayloads === message.toolPayloads) {
    return message;
  }
  return {
    ...message,
    content,
    ...(media ? { media } : {}),
    ...(toolPayloads ? { toolPayloads } : {}),
  } as FlujoChatMessage;
}

/** So many messages are read at a time. Other chats go on in between. */
const MESSAGES_AT_ONCE = 200;
const FILE_ADDRESS = /(?:flujo:\/\/run\/[\w-]+|\/resources)\/([\w-]{1,64})/g;

/** The ids of the stored files these messages speak of or show. */
export async function filesNamedIn(messages: readonly FlujoChatMessage[]): Promise<Set<string>> {
  const ids = new Set<string>();
  for (const [index, { content, tool_calls: calls, media, toolPayloads }] of messages.entries()) {
    if (index > 0 && index % MESSAGES_AT_ONCE === 0) await nextTurn();
    for (const [, id] of JSON.stringify([content, calls, media, toolPayloads]).matchAll(FILE_ADDRESS)) ids.add(id);
  }
  return ids;
}
