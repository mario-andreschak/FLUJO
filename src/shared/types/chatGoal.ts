/**
 * A goal in a chat with an agent (#1225): FLUJO keeps sending the agent a new
 * turn after each reply until the agent says the goal is met. One goal per chat.
 */

export type ChatGoalState = 'active' | 'paused' | 'achieved';

/**
 * Why a goal waits. Only `person` (typed `/goal pause`) needs `/goal resume`;
 * after any other reason the person's next message lets the goal go on.
 */
export type ChatGoalPauseReason = 'person' | 'stopped' | 'nobody' | 'no_progress' | 'blocked' | 'error';

export interface ChatGoalPause {
  reason: ChatGoalPauseReason;
  /** The agent's or the error's own words, when there are any. */
  detail?: string;
  at: number;
}

/** A goal turn FLUJO started and has not looked at since. */
export interface ChatGoalTurn {
  messageId: string;
  round: number;
  startedAt: number;
  /** The agent with memory that has the turn in its inbox. */
  inboxOf?: string;
}

export interface ChatGoal {
  id: string;
  conversationId: string;
  text: string;
  /** The person who set it, and the linked machine if one did. */
  startedBy?: string;
  linkedMachine?: string;
  state: ChatGoalState;
  createdAt: number;
  updatedAt: number;
  /** Turns FLUJO started for this goal. */
  rounds: number;
  /** Goal turns in a row that used no tool and gave no verdict. */
  quietRounds: number;
  /** The previous no-action answer, used to recognise a real circle. */
  quietFingerprint?: string;
  /** Failed turns in a row. */
  failedRounds: number;
  /** FLUJO starts no turn before this time (after a failed turn or while FLUJO is busy). */
  retryAt?: number;
  pause?: ChatGoalPause;
  achievedAt?: number;
  /** The start of the agent's last reply, so the chat can show progress. */
  lastNote?: string;
  /** The last chat message FLUJO has already looked at for this goal. */
  reviewedMessageId?: string;
  turn?: ChatGoalTurn;
}

export interface ChatGoalResponse {
  goal: ChatGoal | null;
}

/** After setting or resuming: `running` says a reply is in progress, so the goal goes on after it. */
export interface ChatGoalUpdate extends ChatGoalResponse {
  running: boolean;
}

export type ChatGoalAction = 'pause' | 'resume';

/** Why the goal route refused, so the chat can say it in its own words. */
export type ChatGoalRefusal = 'protected' | 'not_found' | 'invalid_text' | 'no_goal';
