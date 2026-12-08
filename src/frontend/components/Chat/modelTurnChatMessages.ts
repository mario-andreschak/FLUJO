import type { ArchivedMediaParameter, ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import { ArchivedModelTurnValue } from '@/frontend/services/chat/modelTurnInspection';
import type { ChatMessage } from './index';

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

/** Put the archive's media links back where the archive left placeholders, so images show as images. */
function restoreMedia(value: unknown, mediaUrl: (mediaId: string) => string): unknown {
  if (Array.isArray(value)) return value.map(item => restoreMedia(item, mediaUrl));
  if (!isRecord(value)) return value;
  if (isArchivedMedia(value)) {
    const media = value.__flujoArchivedMedia;
    return media.encoding === 'data-url' || media.encoding === 'file' ? mediaUrl(media.id) : value;
  }
  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) result[key] = restoreMedia(child, mediaUrl);
  return result;
}

/**
 * Turn the messages stored with a model turn into the messages the chat renders.
 * Every message is parsed once from its archived JSON and its text is shown as
 * written: nothing is stringified again on the way to the screen.
 */
export function modelTurnChatMessages(
  source: ArchivedModelTurnValue | ReadonlyArray<unknown> | undefined,
  turn: Pick<ModelTurnIndexEntry, 'id' | 'timestamp'>,
  mediaUrl: (mediaId: string) => string,
): ModelTurnChat {
  const items = source instanceof ArchivedModelTurnValue
    ? (source.isArray ? source.items() : [])
    : source ?? [];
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
    // Provider wire messages carry no id or time; the bubbles need both.
    const message = restoreMedia(item, mediaUrl) as ChatMessage;
    messages.push({
      ...message,
      id: typeof message.id === 'string' && message.id ? message.id : `${turn.id}-message-${position}`,
      timestamp: typeof message.timestamp === 'number' ? message.timestamp : turn.timestamp,
    });
  }
  return { system, messages };
}
