import type { ReactNode } from 'react';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun, MessagePage } from '@/shared/types/chatPage';

export interface WorkStep {
  id: string;
  toolName: string;
  app?: string;
  appShownAs?: string;
  appBaseName?: string;
  arguments?: string;
  startedAt: number;
  endedAt?: number;
  state: 'working' | 'paused' | 'done' | 'failed' | 'stopped';
  helpers: readonly { chat: string; name?: string }[];
  /** What the tool answered, as it is written in the chat. */
  result?: string;
}

export interface WorkTurn {
  key: string;
  /** The message of the person that started it. */
  request?: { message: FlujoChatMessage; text: string };
  startedAt: number;
  endedAt: number;
  live: boolean;
  steps: readonly WorkStep[];
}

/** What the panel shows with parts of the page it does not own. The page puts them together. */
export interface TalkForDetails {
  /** The talk of another chat, to be read in the panel. */
  renderChat: (chatId: string) => ReactNode;
  /** Asks what goes back before the chat returns to a message of the person. */
  renderGoBack: (message: FlujoChatMessage, onClose: () => void) => ReactNode;
  /** What comes next in work that is held before each step, with the ways to let it go on. */
  renderHeld: (chatId: string) => ReactNode;
  /** Makes the work of messages, again and again for one chat. */
  createWorkReader: () => (pages: readonly MessagePage[], run: ChatRun | undefined) => readonly WorkTurn[];
  /** Who answers in the opened chat, and how. */
  openSetup: () => void;
  /** Begins a new meeting of the same people that knows this one. */
  followUp: (chatId: string) => Promise<void>;
}

/** Something opened inside a part. */
export interface ItemProps {
  chatId: string;
  id: string;
}

export interface PartProps {
  chatId: string;
  talk: TalkForDetails;
}
