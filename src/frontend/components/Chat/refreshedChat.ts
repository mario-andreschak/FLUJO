import isEqual from 'lodash/isEqual';

interface LoadedChat {
  status?: string;
  messages: { id: string }[];
  transcriptWindow?: {
    truncated: boolean;
    loadedCount: number;
    totalCount: number;
    source: 'snapshot' | 'durable-log';
  };
}

/** Messages the server has before the first one it sent. */
const messagesBefore = (chat: LoadedChat): number =>
  chat.transcriptWindow ? chat.transcriptWindow.totalCount - chat.transcriptWindow.loadedCount : 0;

/** The loaded messages that are older than everything in a refresh. */
function olderMessages<Chat extends LoadedChat>(loaded: Chat, refreshed: Chat): Chat['messages'] {
  const sent = new Set(refreshed.messages.map(message => message.id));
  return loaded.messages.slice(0, Math.max(0, loaded.messages.findIndex(message => sent.has(message.id))));
}

/**
 * Whether the older messages on screen and the newest ones in a refresh do not
 * fit together: messages between them are missing, or older ones are gone.
 */
export function refreshLeavesGap<Chat extends LoadedChat>(loaded: Chat, refreshed: Chat): boolean {
  const expected = Math.max(0, messagesBefore(refreshed) - messagesBefore(loaded));
  return olderMessages(loaded, refreshed).length !== expected;
}

/**
 * The chat on screen with a refresh from the server put into it. Older messages
 * stay, unchanged messages stay the same objects, and messages the server could
 * not send yet stay at the end: those a running answer is still writing, and
 * those that came in after the refresh was asked for (`loadedWhenAsked`).
 */
export function mergeRefreshedChat<Chat extends LoadedChat>(
  loaded: Chat,
  refreshed: Chat,
  loadedWhenAsked: Chat | null,
): Chat {
  const older = refreshed.transcriptWindow?.truncated ? olderMessages(loaded, refreshed) : [];
  const loadedById = new Map(loaded.messages.map(message => [message.id, message]));
  const sent = new Set(refreshed.messages.map(message => message.id));
  const known = new Set(loadedWhenAsked?.messages.map(message => message.id));
  const newer = loaded.messages
    .slice(loaded.messages.findIndex(message => sent.has(message.id)) + 1)
    .filter(message => !sent.has(message.id) && (refreshed.status === 'running' || !known.has(message.id)));
  const loadedCount = older.length + refreshed.messages.length;
  return {
    ...refreshed,
    messages: [
      ...older,
      ...refreshed.messages.map(message => {
        const shown = loadedById.get(message.id);
        return isEqual(shown, message) ? shown! : message;
      }),
      ...newer,
    ],
    ...(refreshed.transcriptWindow ? {
      transcriptWindow: {
        ...refreshed.transcriptWindow,
        loadedCount,
        truncated: loadedCount < refreshed.transcriptWindow.totalCount,
      },
    } : {}),
  };
}
