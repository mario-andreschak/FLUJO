import type { FlujoChatMessage } from '@/shared/types/chat';

type SavedState = Record<string, unknown> & { messages?: FlujoChatMessage[]; messageSegments?: Array<{ file: string }> };

/** A chat as `saveItem` received it, with the messages for the AI from the message files it names. */
export function chatInOnePiece<T>(key: string, saved: SavedState, messageFiles: ReadonlyMap<string, FlujoChatMessage[]>): T {
  if (!saved.messageSegments) return saved as T;
  const folder = key.replace(/^conversations\//, 'conversation-messages/');
  const shown = saved.messageSegments.flatMap(({ file }) => messageFiles.get(`${folder}/${file.replace(/\.json$/, '')}`)!);
  return { ...saved, messages: shown.filter(message => !message.outOfContext && !message.depth) } as T;
}
