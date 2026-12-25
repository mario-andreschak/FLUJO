import type { ArchivedMediaParameter, ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import { ArchivedModelTurnValue } from '@/frontend/services/chat/modelTurnInspection';
import type { ChatMessage } from '@/shared/chatAttachments/apiContent';

export interface ModelTurnChat {
  /** System prompt text, shown apart from the bubbles like the live debugger does. */
  system: string[];
  messages: ChatMessage[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isArchivedMedia = (value: Record<string, unknown>): value is Record<string, unknown> & ArchivedMediaParameter =>
  isRecord(value.__flujoArchivedMedia) && typeof value.__flujoArchivedMedia.id === 'string';

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(part => isRecord(part) && typeof part.text === 'string' ? part.text : '').filter(Boolean).join('\n');
}

/**
 * Put the archive's media links back where the archive left placeholders, so
 * images show as images. Values without placeholders are returned as they are.
 */
function restoreMedia(value: unknown, mediaUrl: (mediaId: string) => string): unknown {
  if (Array.isArray(value)) {
    const items = value.map(item => restoreMedia(item, mediaUrl));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  if (!isRecord(value)) return value;
  if (isArchivedMedia(value)) return mediaUrl(value.__flujoArchivedMedia.id);
  let result: Record<string, unknown> | undefined;
  for (const [key, child] of Object.entries(value)) {
    // A media part keeps raw base64 in `data`; its stored copy is a link, so it goes in `url`.
    if (key === 'data' && isRecord(child) && isArchivedMedia(child) && child.__flujoArchivedMedia.encoding === 'base64') {
      result ??= { ...value };
      delete result.data;
      result.url = mediaUrl(child.__flujoArchivedMedia.id);
      continue;
    }
    const restored = restoreMedia(child, mediaUrl);
    if (restored !== child) {
      result ??= { ...value };
      result[key] = restored;
    }
  }
  return result ?? value;
}

/**
 * Turn the messages stored with a model turn into the messages the chat renders.
 * Every message is parsed once from its archived JSON and its text is shown as
 * written: nothing is stringified again on the way to the screen. Returns
 * undefined when the stored value is not a list of messages.
 */
export function modelTurnChatMessages(
  source: ArchivedModelTurnValue | ReadonlyArray<unknown> | undefined,
  turn: Pick<ModelTurnIndexEntry, 'id' | 'timestamp'>,
  mediaUrl: (mediaId: string) => string,
): ModelTurnChat | undefined {
  const items = source instanceof ArchivedModelTurnValue
    ? (source.isArray ? source.items() : undefined)
    : source === undefined ? [] : Array.isArray(source) ? source : undefined;
  if (!items) return undefined;
  const system: string[] = [];
  const messages: ChatMessage[] = [];
  let index = 0;
  for (const item of items) {
    const position = index++;
    if (!isRecord(item) || typeof item.role !== 'string') continue;
    if (item.role === 'system' || item.role === 'developer') {
      const text = contentText(item.content);
      if (text.trim()) system.push(text);
      continue;
    }
    const message = restoreMedia(item, mediaUrl) as ChatMessage;
    messages.push({
      ...message,
      id: typeof message.id === 'string' && message.id ? message.id : `${turn.id}-message-${position}`,
      timestamp: typeof message.timestamp === 'number' ? message.timestamp : turn.timestamp,
    });
  }
  return { system, messages };
}
