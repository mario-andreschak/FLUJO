import type { ReactNode, Ref } from 'react';
import type { ShownWork } from '@/frontend/hooks/useShownWork';
import type { FleetRunInfo } from '@/shared/fleetModels';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChangedFileInTalk, TurnFile } from '@/shared/types/earlierFiles';
import type { MeetingNews } from '@/shared/types/meeting';
import type {
  ChatRun, ChatVersion, Matter, MessagePage, SeenMessage, SetupChange, StepLine,
} from '@/shared/types/chatPage';
import type { OwnMessage, ReadingPlace } from '../store';
import type { Answered } from './cards/answered';

/** A chat of its own in which a helper did its part. */
export interface TalkHelper {
  chat: string;
  name?: string;
  /** Which one of several that were asked together, where its step stands for it alone. */
  place?: { at: number; of: number };
}

export interface TalkStep extends Omit<StepLine, 'state' | 'helperChat' | 'helperName'> {
  /** `stopped`: the work ended before this step had a result. `waits`: the person had the work held before it. */
  state: StepLine['state'] | 'stopped' | 'paused';
  /** The app runs on this other machine. */
  machine?: string;
  /** The chat it was done in, when it is the one of a helper. */
  chat?: string;
  /** The message the AI asked for it in. */
  messageId?: string;
  helpers: readonly TalkHelper[];
  /** The step of the agent the work was passed on to, as the person called it. */
  goesTo?: string;
  result?: FlujoChatMessage;
}

/** Places for the cards that are built on top of the plain parts. A card is never folded away. */
export type TalkSlot =
  /** A question, a form, an approval or a decision, for example after an error. */
  | { kind: 'matter'; id: string; matter: Matter }
  | { kind: 'files'; id: string; files: readonly TurnFile[]; saved: readonly SavedFile[] }
  /** Files left changed by an answer that the person asked for again. */
  | { kind: 'answer-again-files'; id: string; files: readonly ChangedFileInTalk[] }
  | { kind: 'workflow'; id: string; step: TalkStep }
  | { kind: 'team'; id: string; teamId: string }
  /** Another machine answered, `since` its first message in this turn. */
  | { kind: 'machine'; id: string; run: FleetRunInfo; since: number }
  /** The view of an app: a tool result with `ui`. */
  | { kind: 'app'; id: string; message: FlujoChatMessage; step: TalkStep }
  /** A step the person decided about: their answer to a question, or their no. */
  | { kind: 'answered'; id: string; step: TalkStep; answered: Answered }
  /** The person asked for something to be remembered, and it is. */
  | { kind: 'kept-note'; id: string; note: { id: string; personaId: string } }
  | { kind: 'checklist'; id: string; items: readonly ChecklistItem[] }
  /** Stands for the older messages once they were summarized for the AI. */
  | { kind: 'summary'; id: string; message: FlujoChatMessage }
  /** The person changed who answers, or with what. */
  | { kind: 'setup'; id: string; change: SetupChange }
  /** The AI that should answer could not, and another one did. */
  | { kind: 'stand-in'; id: string; standIn: NonNullable<FlujoChatMessage['standIn']> }
  /** What happened in the meeting without anybody saying it. */
  | { kind: 'meeting'; id: string; news: MeetingNews };

/** A file the agent keeps with the chat. */
export interface SavedFile {
  name: string;
  id: string;
  /** The chat it was saved with. A copy of that chat has it too. */
  chat: string;
}

export interface ChecklistItem {
  text: string;
  state: 'open' | 'now' | 'done' | 'left-out';
}

/** Which page to ask for: the one before or after a message, or the one around it. */
export interface PageWish {
  side: 'before' | 'after' | 'around';
  messageId: string;
}

/** Messages are missing here. What to read depends on the side the person comes from. */
export interface TalkGap {
  fromAbove?: PageWish;
  fromBelow?: PageWish;
}

/** Messages are missing in the work, before the step with the index `at`. */
export interface StepGap extends TalkGap {
  at: number;
  /** How many steps are in them. */
  steps: number;
  /** The messages that say or do something in the loaded page above them, and in the one below. */
  beside: ReadonlyArray<readonly string[]>;
}

/** `by`: the name of who says it, when it is known. */
export type TalkPart =
  | { kind: 'text'; id: string; message: FlujoChatMessage; by?: string }
  /** What FLUJO, a goal or another agent said into the work. */
  | { kind: 'note'; id: string; message: FlujoChatMessage }
  | { kind: 'steps'; id: string; steps: readonly TalkStep[]; gaps?: readonly StepGap[] }
  | { kind: 'slot'; id: string; slot: TalkSlot };

/** Somebody asks, the agent works and answers. */
export interface TalkTurn {
  /** Stays the same while the turn grows at either end. Its work is opened by this id. */
  key: string;
  messages: readonly FlujoChatMessage[];
  request?: FlujoChatMessage;
  parts: readonly TalkPart[];
  /** Whether its first and its last message are loaded. */
  hasBegin: boolean;
  hasEnd: boolean;
  /** The agent works on it now. */
  live: boolean;
  gapBefore?: TalkGap;
  /** Only behind the last loaded turn. */
  gapAfter?: TalkGap;
  /** `stepCount`, `files`, `tokens` and both times are the ones of the whole turn, loaded or not. */
  isCounted: boolean;
  stepCount: number;
  files: readonly TurnFile[];
  /** What the AI used for it. Missing when nobody counted it. */
  tokens?: number;
  startedAt: number;
  endedAt: number;
}

export type MessageAction =
  | 'copy'
  | 'edit'
  | 'go-back'
  /** Of an own message: it gets another answer. */
  | 'again'
  | 'again-with'
  | 'branch'
  | 'leave-out'
  | 'take-in'
  | 'copy-link'
  | 'read-aloud'
  | 'stop-reading'
  | 'compare'
  | 'open-request'
  | 'try-again'
  | 'take-back';

/** Something of the talk that is shown in full beside it. */
export type TalkTarget =
  | { kind: 'file'; path: string }
  /** All files the chat changed. */
  | { kind: 'files' }
  /** All helpers of the chat. */
  | { kind: 'helpers' }
  | { kind: 'workflow'; runId: string }
  | { kind: 'team'; teamId: string }
  | { kind: 'meeting'; id: string }
  /** Who takes part in this meeting. */
  | { kind: 'people' }
  /** A new meeting of the same people that knows this one. */
  | { kind: 'follow-up' }
  | { kind: 'chat'; id: string; title: string }
  /** What the AI was sent for this message. */
  | { kind: 'request'; messageId: string }
  /** Everything about the step the work is held before. */
  | { kind: 'test' }
  | { kind: 'app'; serverName: string; uri: string; toolName?: string; messageId: string };

export interface TalkHandle {
  /** Shows this message at the top, for a moment with a colour. Loads it first when it is far away. */
  goTo(messageId: string): void;
  goToBeginning(): void;
  goToEnd(): void;
}

export interface ReadingColumnProps {
  ref?: Ref<TalkHandle>;
  chatId: string;
  pages: readonly MessagePage[];
  /** The message being written. */
  open?: FlujoChatMessage;
  run?: ChatRun;
  stopping?: boolean;
  /** Own messages at the end of the talk that the server has not placed yet. */
  own?: readonly OwnMessage[];
  matters?: readonly Matter[];
  /** Where the person was last time. Counts as it is when the column appears. */
  seen?: SeenMessage;
  /** How far the talk was when the person came. */
  openedAt?: number;
  /** What happened since then may still be on its way. */
  isCatchingUp?: boolean;
  /** Where the talk stood when the person left it. Nothing means at the end. */
  place?: ReadingPlace;
  /** Ids of the turns, blocks of steps, groups of steps and steps the person opened. */
  unfolded: ReadonlySet<string>;
  /** How much of the work the person wants to see. */
  shownWork?: ShownWork;
  /** The folder of the chat. Files in it are named by their path inside it. */
  folder?: string;
  /** The messages of helpers, by the id of their chat. */
  helpers?: ReadonlyMap<string, readonly FlujoChatMessage[]>;
  /** Stands instead of this message while the person changes it. */
  editor?: { messageId: string; element: ReactNode };
  /** The message that is read aloud now. */
  readAloud?: string;
  /** The message that was copied just now. */
  copied?: string;
  /** The own message that is being answered again. */
  askingAgain?: string;
  /** The past of this chat cannot be changed or branched: its agent remembers it. */
  onlyForward?: boolean;
  /** The messages the person corrected in this chat, in all its versions. */
  versions?: readonly ChatVersion[];
  /** This chat is a meeting: several speak in it, and what was said stays said. */
  meeting?: { pictureOf: (name: string) => string | undefined };
  /** Cards at the end of the talk, below what waits for the person. */
  end?: ReactNode;
  renderSlot?: (slot: TalkSlot) => ReactNode;
  /** What an opened step shows below its line, for example its result. */
  renderStep?: (step: TalkStep) => ReactNode;
  onShowHelpers?: () => void;
  onReadBefore: (messageId: string) => void;
  onReadAfter: (messageId: string) => void;
  onReadAround: (messageId: string) => void;
  onReadFirst: () => void;
  onReadNewest: () => void;
  onReadHelper?: (chatId: string) => void;
  /** Another version of a message stands in another version of the chat. `answerAt`: where its answer is to stand on the screen. */
  onOpenVersion?: (chatId: string, messageId: string, answerAt?: number) => void;
  /** These messages are far from what the person reads. */
  onLetGo: (messageIds: ReadonlySet<string>) => void;
  onPlace: (place: ReadingPlace | undefined) => void;
  /** The newest message the person has seen. */
  onSeen: (messageId: string) => void;
  onUnfold: (ids: string | readonly string[], open: boolean) => void;
  onAction: (action: MessageAction, messageId: string) => void;
}
