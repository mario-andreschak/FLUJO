import type { FlujoChatMessage } from '@/shared/types/chat';
import { groupToolCallsByAnchor } from './toolCallPairing';

const wordsOf = ({ role, content }: FlujoChatMessage) =>
  `${role} ${typeof content === 'string' ? content.trim() : JSON.stringify(content)}`;

/**
 * The messages the person disabled, for each chat, for as long as this page is open. The server does not store the
 * mark, and a second opinion leaves out exactly the messages that carry it. So the marks live here and not only on the
 * messages, which FLUJO replaces by itself: when it reads the chat again, when a run ends, and when a read failed.
 */
export class DisabledMessages<T extends FlujoChatMessage> {
  private readonly chats = new Map<string, Map<string, T>>();

  /** Turns the mark of one message on or off; `page` is what the page shows of the chat. */
  toggle(chatId: string, message: T, page: readonly T[]): void {
    const marks = this.chats.get(chatId) ?? new Map<string, T>();
    this.chats.set(chatId, marks);
    if (!message.disabled) {
      marks.set(message.id, message);
      return;
    }
    // The message may have been marked under an earlier id, see `mark`.
    const pageIds = new Set(page.map(({ id }) => id));
    for (const [id, marked] of marks) {
      if (id === message.id || (!pageIds.has(id) && wordsOf(marked) === wordsOf(message))) marks.delete(id);
    }
  }

  /**
   * Puts the marks on messages that just came from the server. A message saved without an id gets another one at every
   * read, so when an id is gone its mark goes to every message with the same role and words. `cut` says that only the
   * newest messages came: a disabled one that is not among them stays on the page, even when a newer one has the same
   * words, because it is still in the saved chat.
   */
  mark(chatId: string, messages: readonly T[], cut = false): T[] {
    const marks = this.chats.get(chatId);
    if (!marks?.size) return [...messages];
    const ids = new Set(messages.map(({ id }) => id));
    const gone = [...marks.values()].filter(({ id }) => !ids.has(id));
    const goneWords = new Set(gone.map(wordsOf));
    return [
      ...(cut ? gone : []).sort((a, b) => a.timestamp - b.timestamp).map((message) => ({ ...message, disabled: true })),
      ...messages.map((message) => (marks.has(message.id) || goneWords.has(wordsOf(message)) ? { ...message, disabled: true } : message)),
    ];
  }

  /**
   * The ids a second opinion leaves out. The page draws the tool calls of a whole group on one row, and which of its
   * messages is that row depends on how much of the chat is drawn. So one disabled message of a group takes all along.
   */
  leftOut(chatId: string, page: readonly T[]): string[] {
    const marked = this.mark(chatId, page);
    const ids = new Set(marked.filter(({ disabled }) => disabled).map(({ id }) => id));
    for (const { memberIds } of groupToolCallsByAnchor(marked).groups) {
      if (memberIds.some((id) => ids.has(id))) memberIds.forEach((id) => ids.add(id));
    }
    return [...ids];
  }
}
