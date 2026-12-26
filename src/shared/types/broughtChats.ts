/** The apps whose chats FLUJO can bring in. */
export const OTHER_APPS = ['claude-code', 'codex', 'chatgpt', 'claude'] as const;
export type OtherApp = typeof OTHER_APPS[number];

/** Their names, which no language changes. */
export const NAMES_OF_APPS: Readonly<Record<OtherApp, string>> = {
  'claude-code': 'Claude Code', codex: 'Codex', chatgpt: 'ChatGPT', claude: 'Claude',
};

/** Where a chat was before. It is a copy: what happens to it never reaches the other app. */
export interface BroughtIn {
  app: OtherApp;
  /** When it came. */
  at: number;
  /** The folder it worked in over there, when that is not here any more. */
  goneFolder?: string;
  /** What the other app had then. As long as it says the same, there is nothing new. */
  mark: string;
}

/** A chat of another app on the computer FLUJO runs on. */
export interface OtherChat {
  id: string;
  app: OtherApp;
  title: string;
  folder?: string;
  at: number;
  bytes: number;
  /** The chat it is here already. `grown`: it went on over there since then. */
  here?: { chat: string; grown?: true };
}

/** A version whose chats FLUJO cannot read, and how many of them there are. */
export interface UnreadableChats {
  app: OtherApp;
  version?: string;
  count: number;
}

export interface OtherChats {
  chats: OtherChat[];
  unreadable: UnreadableChats[];
  /** There may be more of them: the rest is still being read. */
  isReading: boolean;
}

/**
 * `format`: this version writes its chats in a way FLUJO cannot read yet. `gone`: it is not there any more.
 * `not-allowed`: the person may not look into folders of this computer any more.
 */
export type NotReadReason = 'format' | 'gone' | 'not-allowed' | 'unreadable';

export interface NotRead {
  title: string;
  reason: NotReadReason;
  app?: OtherApp;
  version?: string;
}

/** Why nothing came: there are no chats in the file, or it is a backup and somebody else has to bring it back. */
export type BringInProblem = 'no-chats' | 'backup-not-allowed';

/** Chats on their way into FLUJO. It goes on after a restart. */
export interface BringingIn {
  id: string;
  createdAt: number;
  /** `disk-full`: it goes on by itself when there is room. */
  state: 'waiting' | 'running' | 'disk-full' | 'finished' | 'failed';
  /** Why it failed, when the person can do something about it. */
  problem?: BringInProblem;
  /** The file the chats come from. */
  fileName?: string;
  /** How far it is, from 0 to 1. */
  progress: number;
  /** The chat it is at. */
  title?: string;
  /** The chats that are new or that got something new, the newest last. */
  came: Array<{ chat: string; title: string; isNew: boolean }>;
  /** How many were here already, with nothing new. */
  alreadyHere: number;
  /** Damaged lines that were passed over in chats that came. */
  damaged: number;
  notRead: NotRead[];
}

/** What a person brings in or brought in, the newest first. */
export interface BringingInNow {
  imports: BringingIn[];
  /** The person may also bring back a backup of FLUJO. */
  mayBringBackBackups: boolean;
}

const AT_WORK: ReadonlySet<BringingIn['state']> = new Set(['waiting', 'running', 'disk-full']);
/** It goes on by itself. */
export const isAtWork = ({ state }: Pick<BringingIn, 'state'>): boolean => AT_WORK.has(state);
