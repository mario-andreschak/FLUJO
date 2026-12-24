import type { ChatSetup, OutboxEntry } from '@/shared/types/chatPage';
import type { ExecutionEvent } from '@/shared/types/execution/events';

/** A change of what stands beside the talk of a chat. It counts in the numbers of the chat like an event of its work. */
export type ChatChange = { conversationId: string; seq: number } & (
  | { type: 'outbox'; entries: OutboxEntry[] }
  | { type: 'setup'; setup: ChatSetup }
  /** So much changed at once that whoever shows the chat reads it again. */
  | { type: 'rewrite' }
);

/** Everything that changes a chat, in the order of its numbers. */
export type FollowedEvent = ExecutionEvent | ChatChange;

declare global {
  var __flujoChatReaders: Map<string, (event: FollowedEvent) => void> | undefined;
  var __flujoLogLineReader: ((event: FollowedEvent) => void) | undefined;
}

const readers = globalThis.__flujoChatReaders ??= new Map();

/** Hears of every change of every chat. One reader by each name, also when a module is loaded twice. */
export function readChatNews(name: string, reader: (event: FollowedEvent) => void): void {
  readers.set(name, reader);
}

export function tellChatReaders(event: FollowedEvent): void {
  for (const reader of readers.values()) reader(event);
}

/** The event bus takes over the lines that somebody writes straight into the log of a chat. */
export function readLogLines(reader: (event: FollowedEvent) => void): void {
  globalThis.__flujoLogLineReader = reader;
}

export function tellLogLine(event: FollowedEvent): void {
  globalThis.__flujoLogLineReader?.(event);
}
