import type { BringInProblem, BroughtIn, OtherApp } from '@/shared/types/broughtChats';

/** A picture or file somebody gave, or that a step brought. */
export interface TalkFile {
  name?: string;
  mimeType: string;
  data: Buffer | AsyncIterable<Buffer>;
}

export interface Step {
  id: string;
  name: string;
  arguments: string;
}

interface Said {
  /** The same each time the chat is read. */
  id: string;
  at?: number;
  text: string;
  files?: TalkFile[];
}

/** One piece of a talk, in the one form every reader gives. */
export type TalkPart =
  | Said & { by: 'person' }
  | Said & { by: 'ai'; ai?: string; steps: Step[] }
  /** What a step brought. */
  | Said & { by: 'step'; step: string; failed?: true }
  /** A helper that worked beside the talk says that it is ready. */
  | Said & { by: 'helper'; helper: string; name?: string }
  /** What the other app put in place of everything before it. */
  | Said & { by: 'summary' };

/** How the reading of a chat goes: how far it is, and how many lines it passed over. */
export interface Reading {
  bytes: number;
  damaged: number;
  unknown: number;
}

export const startReading = (): Reading => ({ bytes: 0, damaged: 0, unknown: 0 });

/** What a brought in chat keeps to find out whether it went on here, and over there. */
export interface BroughtInAs extends BroughtIn {
  /** How many parts of the talk came, not counting the results of steps, and what is the same as long as those before the last are. */
  parts: number;
  check: string;
  /** The last part with the results of its steps, and how many messages it made. The other app may still have been writing it. */
  last: string;
  lastMessages: number;
  /** How many messages came, and the last of them. */
  messages: number;
  lastMessage: string;
}

/** A chat somewhere else that can be read, as often as it takes. */
export interface ChatSource {
  app: OtherApp;
  /** What the other app calls it. */
  session: string;
  title: string;
  folder?: string;
  startedAt?: number;
  at: number;
  /** Changes whenever the chat does. */
  mark: string;
  bytes: number;
  /** The version of the other app that wrote it. */
  version?: string;
  talk(reading: Reading): AsyncIterable<TalkPart>;
  /** The chats of its helpers, once the talk was read. */
  helpers?(): Promise<ChatSource[]>;
}

/** Nothing comes in, for a reason the person can do something about. */
export class BringInError extends Error {
  constructor(readonly problem: BringInProblem) {
    super(`No chats come in: ${problem}`);
    this.name = 'BringInError';
  }
}

/** The chat is written in a way this FLUJO does not know. */
export class UnknownFormatError extends Error {
  constructor(readonly app: OtherApp, readonly version?: string) {
    super(`This version of the app writes its chats in a way FLUJO cannot read yet: ${app} ${version ?? ''}`);
    this.name = 'UnknownFormatError';
  }
}
