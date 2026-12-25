import type { MessageEvent } from './replay';

export interface Thread { message: MessageEvent; replies: MessageEvent[] }

/** Answers go under the message they answer (an answer to an answer joins the same thread). */
export function threadsOf(messages: MessageEvent[]): Thread[] {
  const byId = new Map<string, MessageEvent>();
  for (const message of messages) {
    byId.set(message.messageId, message);
    if (message.groupId) byId.set(message.groupId, message);
  }
  const rootOf = (message: MessageEvent): MessageEvent => {
    let current = message;
    const seen = new Set<string>();
    while (current.replyTo && byId.has(current.replyTo) && !seen.has(current.replyTo)) {
      seen.add(current.replyTo);
      current = byId.get(current.replyTo)!;
    }
    return current;
  };
  const threads = new Map<MessageEvent, Thread>();
  const order: Thread[] = [];
  for (const message of messages) {
    const root = rootOf(message);
    let thread = threads.get(root);
    if (!thread) {
      thread = { message: root, replies: [] };
      threads.set(root, thread);
      order.push(thread);
    }
    if (root !== message) thread.replies.push(message);
  }
  return order;
}
