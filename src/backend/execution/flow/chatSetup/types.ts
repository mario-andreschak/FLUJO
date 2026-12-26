import type { ChatProjectBinding } from '@/backend/services/projects/chatProjectBindings';
import type { ApprovalLevel } from '@/shared/types/approval';
import type { AnsweredBy, ChatSetup } from '@/shared/types/chatPage';
import type { SharedState } from '../types';

export interface ChosenForChat {
  level?: Exclude<ApprovalLevel, 'ask' | 'never'>;
  /** For an agent: what it gets on top of its own. For an AI: the apps and tools as they were picked. */
  apps?: ChatSetup['apps'];
  /** On top of what the agent says itself. */
  instructions?: string;
  startAt?: string;
  /** The agent does only the step `startAt`. */
  alone?: true;
  /**
   * The next answer takes the newest version of the agent, and the chat keeps that one. `always`: every answer does, and
   * the copy is only there so that the work knows its agent until it ends.
   */
  newest?: true | 'always';
}

export const SETUP_FIELDS = [
  'flowId', 'flowSnapshot', 'modelOverrides', 'requireApproval', 'personaTargetId', 'personaBehaviorSlotKey', 'chosen',
] as const;

/** The part of a saved chat that says who and what answers. */
export type SetupFields = Pick<SharedState, typeof SETUP_FIELDS[number]>;

export interface NextSetup {
  fields: SetupFields;
  /** `null` is no folder at all. Not set when the folder stays. */
  folder?: ChatProjectBinding | null;
}

export interface AnswerBeingWritten {
  by: AnsweredBy;
  /** The message that carries the record. */
  messageId?: string;
}

export class ChatSetupError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ChatSetupError';
  }

  get details() {
    return { message: this.message, type: 'invalid_request_error', code: this.code, status: this.status };
  }
}

const WORDS_FOR_MISSING = {
  ai: 'The AI of this chat is not connected here any more.',
  agent: 'The agent of this chat was deleted.',
};

export const memoryAgentIsDeleted = (): ChatSetupError =>
  new ChatSetupError('This agent with memory was deleted. Choose who answers.', 409, 'answerer_missing');

export const agentWasDeleted = (name: string): string =>
  `The agent "${name}" was deleted. Choose another agent, or restore it under "Recently deleted" on the Agents page.`;

/** A helper cannot go on. `name`: when its agent can still be restored. */
export const helperIsMissing = (name?: string): ChatSetupError =>
  new ChatSetupError(name ? agentWasDeleted(name) : 'The agent of a helper was deleted. Choose another agent for it on the Agents page.', 404, 'answerer_missing');

/** Nobody is there to answer. The chat goes on as soon as somebody else is chosen. */
export const answererIsMissing = (who: keyof typeof WORDS_FOR_MISSING): ChatSetupError =>
  new ChatSetupError(`${WORDS_FOR_MISSING[who]} Choose who answers, then send the message again.`, 404, 'answerer_missing');
