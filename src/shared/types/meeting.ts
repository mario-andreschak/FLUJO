import type { Person } from './accounts';
import type { RunOwner, UsageTotals } from './execution/events';
import type { ModelMediaPart } from './model/media';
import type { FleetRunInfo } from '../fleetModels';
import type { FileReference } from './chatPage';

/** Persisted schema version for the first multi-agent meeting runtime. */
export const MEETING_SCHEMA_VERSION = 1 as const;

/** One alone is no meeting. */
export const MIN_MEETING_PARTICIPANTS = 2;
export const ARCHIVED_MEETING_PARTICIPANT_NAME = 'Archived participant' as const;

export type MeetingStatus =
  | 'draft'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'error';

export type MeetingPhase =
  | 'draft'
  | 'opening'
  | 'discussion'
  | 'ballot'
  | 'breakout'
  | 'closing'
  | 'completed';

export type MeetingParticipantRole = 'participant' | 'moderator';

export type MeetingParticipantStatus =
  | 'idle'
  | 'waiting'
  | 'running'
  | 'breakout'
  | 'left'
  | 'error';

export interface MeetingFleetParticipantTarget {
  machineId: string;
  machineName?: string;
  /** The offer's `callAs` name on that machine. */
  target: string;
  targetKind: 'agent' | 'model';
}

export interface MeetingA2AParticipantTarget {
  peerId: string;
  peerName?: string;
  skillId?: string;
}

export interface MeetingChatOrigin {
  conversationId: string;
  upToMessageId?: string;
  /** The last message of the chat when the person let it go on again. The guests also read what came since they were asked. */
  wentOnToMessageId?: string;
  ask?: string;
  /** The person put the finished second opinion away, so the chat no longer shows its line. */
  putAway?: true;
}

export type MeetingMode = 'meeting' | 'consult';

/** The title of a second opinion that was asked without a question. */
export const SECOND_OPINION_TITLE = 'Second opinion';

/** What stands behind a saved English `error`, so the page can say it in the reader's language. */
export type MeetingErrorCode =
  | 'answer-cut-off' | 'round-cut-off' | 'waiting-for-guests' | 'gone' | 'switched-off' | 'one-failed' | 'all-failed';

/** Why nobody works in the chat of a meeting. `rests`: nothing is wrong, it waits until the person lets it go on. */
export type MeetingRestCode = MeetingErrorCode | 'rests';

export interface MeetingParticipant {
  id: string;
  name: string;
  /** Legacy direct-Flow target; absent for a Persona/Model/Fleet/A2A participant. */
  flowId?: string;
  /** Trusted Persona target. Absence means intentionally Persona-less. */
  personaId?: string;
  /** The saved model that answers. For a model or agent of a linked machine: its Fleet model here; for an outside agent: its model. */
  modelId?: string;
  /** Where that Fleet model runs. */
  fleet?: MeetingFleetParticipantTarget;
  /** The connected outside agent that answers, by its saved model (`modelId`). */
  a2a?: MeetingA2AParticipantTarget;
  /** The picture of an agent that has one. The API adds it. */
  picture?: string;
  /**
   * Nonidentifying tombstone for a participant whose Persona attribution was
   * erased. Archived participants are retained as meeting evidence but cannot
   * be scheduled for another turn.
  */
  personaArchived?: true;
  /** Permanent runtime fence when a deleted Persona id remains as evidence. */
  personaRetired?: true;
  /** Optional Role Behavior slot used when reserving the Persona. */
  behaviorSlotKey?: string;
  /** Friendly Behavior name frozen for meeting display; never used for execution. */
  behaviorName?: string;
  /** Safe attribution for the currently owned meeting Activity lease. */
  activityId?: string;
  /**
   * Durable immutable BehaviorRevision admitted for this participant. New
   * meetings persist it at creation; legacy snapshots backfill it once before
   * reservation so pause/crash recovery cannot adopt a changed binding.
   */
  behaviorRevisionId?: string;
  /** A participant owns a private, durable flow conversation. */
  conversationId: string;
  role: MeetingParticipantRole;
  status: MeetingParticipantStatus;
  /** Last public/private meeting event delivered to this participant. */
  lastDeliveredSeq: number;
  /** Stable id of the participant's most recently scheduled turn. */
  lastTurnId?: string;
  error?: string;
  errorCode?: MeetingErrorCode;
  /** Its AI did not answer. From this time on it gets a turn again. */
  triesAgainAt?: number;
  /** Its machine or program does not answer at the moment; FLUJO keeps trying. */
  unreachable?: true;
  /** It left by itself, so a setup that still names it does not bring it back. */
  leftByItself?: true;
  /** The event with which it came back after it had left. */
  cameBackSeq?: number;
}

export type MeetingModeratorMode = 'none' | 'bookends' | 'facilitated';

export interface MeetingPolicy {
  roundMode: 'barrier';
  entryMode: 'start-each-round';
  maxRounds: number;
  /** How many may answer at the same time. Without it, as many as the machine can do. */
  concurrencyLimit?: number;
  errorStrategy: 'collect-all' | 'fail-fast';
  moderatorMode: MeetingModeratorMode;
  finishThreshold: 'majority' | 'unanimous';
  allSilentBehavior: 'finish' | 'continue';
  /** 'none' disables formal motions/votes/breakout tools for lightweight chat consults. */
  controlsMode?: 'full' | 'none';
  /** 'on' enables Ultracode workflow scripts during meeting participant turns. */
  ultracode?: 'off' | 'on';
}

export const DEFAULT_MEETING_POLICY: Readonly<MeetingPolicy> = Object.freeze({
  roundMode: 'barrier',
  entryMode: 'start-each-round',
  maxRounds: 6,
  errorStrategy: 'collect-all',
  moderatorMode: 'none',
  finishThreshold: 'majority',
  allSilentBehavior: 'finish',
});

export type MeetingRoundPhase = Exclude<MeetingPhase, 'draft' | 'completed'>;
export type MeetingRoundStatus = 'pending' | 'running' | 'completed' | 'cancelled' | 'error';

export interface MeetingRound {
  id: string;
  number: number;
  /** How many rounds of the talk there are with this one, as people count them: without the turns of who leads and of small groups. */
  talked?: number;
  phase: MeetingRoundPhase;
  status: MeetingRoundStatus;
  /** Last committed meeting event visible when this round was frozen. */
  snapshotSeq: number;
  eligibleParticipantIds: string[];
  /** Stable participant -> turn mapping used for crash reconciliation. */
  participantTurnIds: Record<string, string>;
  startedAt?: number;
  completedAt?: number;
  error?: string;
  /** Some of them talk among themselves about this. Nobody else who takes part hears it. */
  group?: { participantIds: string[]; topic: string };
}

/**
 * Durable owner/fence for a Persona meeting runtime. The generation is never
 * reused: a successor that observes an expired intent advances it before it
 * routes any new Persona mailbox work.
 */
export interface MeetingPersonaReservationIntent {
  generation: number;
  attemptId: string;
  ownerId: string;
  owner?: RunOwner;
  state: 'reserving' | 'running';
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

export type MeetingMotionKind = 'finish' | 'cancel' | 'followup' | 'commission-team';
export type MeetingVoteChoice = 'yes' | 'no' | 'abstain';
export type MeetingMotionStatus = 'open' | 'accepted' | 'rejected' | 'cancelled';

export interface MeetingVote {
  participantId: string;
  choice: MeetingVoteChoice;
  rationale?: string;
  castAt: number;
}

export interface MeetingMotion {
  id: string;
  kind: MeetingMotionKind;
  proposal?: string;
  reason?: string;
  /** Unset when the person at this machine asks for it. */
  proposedByParticipantId?: string;
  roundId: string;
  status: MeetingMotionStatus;
  votes: MeetingVote[];
  createdAt: number;
  resolvedAt?: number;
  /** The team an accepted `commission-team` motion started, or why it did not start. Neither: still to be started. */
  teamId?: string;
  teamError?: string;
}

export interface MeetingRecord {
  version: typeof MEETING_SCHEMA_VERSION;
  id: string;
  title: string;
  openingPrompt: string;
  /** Optional files delivered with the opening brief on each participant's first turn. */
  openingMedia?: ModelMediaPart[];
  /** The same for files the person added in the chat of this meeting. */
  openingFiles?: FileReference[];
  /** The message of the chat of this meeting that says what it is about. */
  openingMessageId?: string;
  /** 'consult' for lightweight Talk second-opinion / meeting-chat sessions; default 'meeting'. */
  mode?: MeetingMode;
  /** Talk conversation this consult or meeting originated from. */
  origin?: MeetingChatOrigin;
  /** Ultrateam ids commissioned into this meeting or consult. */
  teamIds?: string[];
  /** Internal: the linked machine that started this meeting; all of its work stays that machine's work. */
  startedByMachine?: string;
  /** Internal: the linked machine whose call set the current run of this machine's own meeting going. */
  runsForMachine?: string;
  /** Internal: the person the current run of the meeting is for; it goes on for them after a restart. */
  startedBy?: string;
  /** Internal: whoever made this draft wanted it to start at once, so FLUJO starts it when a restart came first. */
  startsByItself?: true;
  /** Internal: the last event whose answer is saved in the origin chat. */
  mirroredSeq?: number;
  status: MeetingStatus;
  phase: MeetingPhase;
  parentMeetingId?: string;
  participants: MeetingParticipant[];
  moderatorParticipantId?: string;
  policy: MeetingPolicy;
  /** Number of the latest round created, of every phase; zero before execution starts. People read `talked` of the round. */
  roundNumber: number;
  /** The rounds the person asked for when the meeting last went on. Without them, as many as the policy says. */
  roundsNow?: number;
  activeRound?: MeetingRound;
  motions: MeetingMotion[];
  usage?: UsageTotals;
  /** Snapshot high-water mark in the append-only meeting event log. */
  lastEventSeq: number;
  /** Highest durable start/reservation generation ever allocated for this meeting. */
  personaReservationGeneration?: number;
  /** Internal live start/runtime ownership fence (also identifies Persona reservations). */
  personaReservationIntent?: MeetingPersonaReservationIntent;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
  error?: string;
  errorCode?: MeetingErrorCode;
  /** The participant it waits for before it begins. */
  waitsFor?: string;
}

export interface CreateMeetingParticipantInput {
  id?: string;
  name: string;
  /** Exactly one of flowId, personaId, modelId, fleet, or a2a is required. `fleet` adds that machine's offer to the model list here. */
  flowId?: string;
  personaId?: string;
  modelId?: string;
  fleet?: MeetingFleetParticipantTarget;
  a2a?: MeetingA2AParticipantTarget;
  behaviorSlotKey?: string;
  /** Friendly display snapshot for a selected specialist Behavior. */
  behaviorName?: string;
  /** An id for the participant's own chat. If that chat exists already, the participant starts from a copy of it. */
  conversationId?: string;
  role?: MeetingParticipantRole;
}

export interface CreateMeetingInput {
  /** Optional for import/recovery and deterministic tests; generated otherwise. */
  id?: string;
  title: string;
  openingPrompt: string;
  openingMedia?: ModelMediaPart[];
  openingFiles?: FileReference[];
  openingMessageId?: string;
  mode?: MeetingMode;
  origin?: MeetingChatOrigin;
  teamIds?: string[];
  participants: CreateMeetingParticipantInput[];
  moderatorParticipantId?: string;
  policy?: Partial<MeetingPolicy>;
  parentMeetingId?: string;
}

/** Who takes part in a meeting and how it goes, as the person sets it up in the chat of the meeting. */
export interface MeetingPlan {
  participants: Array<CreateMeetingParticipantInput & { id: string }>;
  moderatorParticipantId?: string;
  /** What is not named here goes as usual. */
  policy?: Partial<Omit<MeetingPolicy, 'roundMode' | 'entryMode'>>;
  /** The meeting this one goes on from. */
  parentMeetingId?: string;
}

export interface MeetingSummary {
  id: string;
  title: string;
  mode?: MeetingMode;
  origin?: MeetingChatOrigin;
  teamIds?: string[];
  status: MeetingStatus;
  phase: MeetingPhase;
  roundNumber: number;
  participantCount: number;
  activeParticipantCount: number;
  participantNames: string[];
  moderatorParticipantId?: string;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  completedAt?: number;
}

/** Actions accepted from the fixed synthetic meeting tool block. */
export type MeetingToolAction =
  | {
      type: 'control';
      action: 'silent' | 'leave';
      reason?: string;
    }
  | {
      type: 'private-message';
      to: string[];
      content: string;
    }
  | {
      type: 'propose-motion';
      kind: MeetingMotionKind;
      proposal?: string;
      reason?: string;
    }
  | {
      type: 'cast-vote';
      motionId: string;
      choice: MeetingVoteChoice;
      rationale?: string;
    }
  | {
      type: 'request-breakout';
      participants: string[];
      topic: string;
      maxRounds?: number;
    };

/** `public` is visible to the whole meeting; an array is an explicit ACL. */
export type MeetingEventAudience = 'public' | string[];

export type MeetingEventType =
  | 'meeting:created'
  | 'meeting:started'
  | 'meeting:resumed'
  | 'meeting:paused'
  | 'meeting:closing'
  | 'meeting:completed'
  | 'meeting:cancelled'
  | 'meeting:error'
  | 'round:started'
  | 'round:completed'
  | 'participant:joined'
  | 'participant:started'
  | 'participant:spoke'
  | 'participant:silent'
  | 'participant:left'
  | 'participant:error'
  | 'private-message'
  | 'private-note'
  | 'moderator:intervention'
  | 'motion:opened'
  | 'vote:cast'
  | 'motion:resolved'
  | 'breakout:queued'
  | 'breakout:started'
  | 'breakout:completed';

export interface MeetingEventBase {
  version: typeof MEETING_SCHEMA_VERSION;
  meetingId: string;
  /** Stable producer idempotency key. */
  eventId: string;
  /** Durable, zero-based, monotonically increasing sequence per meeting. */
  seq: number;
  timestamp: number;
  type: MeetingEventType;
  audience: MeetingEventAudience;
  roundId?: string;
}

export interface MeetingCreatedEvent extends MeetingEventBase {
  type: 'meeting:created';
  title: string;
}

export interface MeetingStartedEvent extends MeetingEventBase {
  type: 'meeting:started';
  openingPrompt: string;
}

export interface MeetingResumedEvent extends MeetingEventBase {
  type: 'meeting:resumed';
  /** Optional human direction that starts the next continuation segment. */
  direction?: string;
  /** The event beside this one says why the meeting goes on: what the person wrote or asked for, or who left. */
  quiet?: true;
  /** Only this participant is asked, for one answer. */
  only?: string;
  /** This round was stopped or cut off. Whoever did not answer in it is asked, and the rounds before it still count. */
  finishes?: string;
}

export interface MeetingPausedEvent extends MeetingEventBase {
  type: 'meeting:paused';
  reason?: string;
}

export interface MeetingClosingEvent extends MeetingEventBase {
  type: 'meeting:closing';
  reason?: string;
}

export interface MeetingCompletedEvent extends MeetingEventBase {
  type: 'meeting:completed';
  reason?: string;
  /** Only this participant was asked, and has answered. */
  only?: string;
  /** Set when neither a vote nor a person ended it: all rounds were held, or nobody had anything to add. */
  endedBy?: 'rounds' | 'silence';
}

export interface MeetingCancelledEvent extends MeetingEventBase {
  type: 'meeting:cancelled';
  reason?: string;
}

export interface MeetingErrorEvent extends MeetingEventBase {
  type: 'meeting:error';
  error: string;
  errorCode?: MeetingErrorCode;
}

export interface MeetingRoundStartedEvent extends MeetingEventBase {
  type: 'round:started';
  round: MeetingRound;
}

export interface MeetingRoundCompletedEvent extends MeetingEventBase {
  type: 'round:completed';
  roundNumber: number;
  participantTurnIds: Record<string, string>;
}

interface MeetingParticipantEventBase extends MeetingEventBase {
  participantId: string;
  participantName: string;
  turnId?: string;
}

export interface MeetingParticipantJoinedEvent extends MeetingParticipantEventBase {
  type: 'participant:joined';
  role: MeetingParticipantRole;
}

export interface MeetingParticipantStartedEvent extends MeetingParticipantEventBase {
  type: 'participant:started';
  turnId: string;
}

export interface MeetingParticipantSpokeEvent extends MeetingParticipantEventBase {
  type: 'participant:spoke';
  turnId: string;
  content: string;
  media?: ModelMediaPart[];
  /** Set when another machine of the fleet answered. */
  fleetRun?: FleetRunInfo;
}

export interface MeetingParticipantSilentEvent extends MeetingParticipantEventBase {
  type: 'participant:silent';
  turnId: string;
  reason?: string;
}

export interface MeetingParticipantLeftEvent extends MeetingParticipantEventBase {
  type: 'participant:left';
  reason?: string;
}

export interface MeetingParticipantErrorEvent extends MeetingParticipantEventBase {
  type: 'participant:error';
  turnId?: string;
  error: string;
  errorCode?: MeetingErrorCode;
  fleetRun?: FleetRunInfo;
}

export interface MeetingPrivateMessageEvent extends MeetingEventBase {
  type: 'private-message';
  fromParticipantId: string;
  /** Set when the participant's own Ultrateam wrote this, so the participant reads it too. */
  fromTeamId?: string;
  toParticipantIds: string[];
  content: string;
  media?: ModelMediaPart[];
}

/** Human-authored note retained in the log but never delivered to an agent. */
export interface MeetingPrivateNoteEvent extends MeetingEventBase {
  type: 'private-note';
  content: string;
}

/** Human user message fanned out to every active participant conversation. */
export interface MeetingModeratorInterventionEvent extends MeetingEventBase {
  type: 'moderator:intervention';
  content: string;
  files?: FileReference[];
  /** The message of the chat of this meeting that says it. */
  messageId?: string;
  /** The one participant who is to answer. Everybody reads it. */
  to?: string;
  /** The person, where several people sign in. */
  writtenBy?: Person;
  /** Set when a team of the meeting wrote it, not the person. */
  fromTeam?: { name: string; conversationId: string };
}

export interface MeetingMotionOpenedEvent extends MeetingEventBase {
  type: 'motion:opened';
  motion: MeetingMotion;
}

export interface MeetingVoteCastEvent extends MeetingEventBase {
  type: 'vote:cast';
  motionId: string;
  participantId: string;
  choice: MeetingVoteChoice;
  rationale?: string;
}

export interface MeetingMotionResolvedEvent extends MeetingEventBase {
  type: 'motion:resolved';
  motionId: string;
  outcome: Exclude<MeetingMotionStatus, 'open'>;
  tally: Record<MeetingVoteChoice, number>;
}

export interface MeetingBreakoutQueuedEvent extends MeetingEventBase {
  type: 'breakout:queued';
  /** Unset when the person at this machine asks for it. */
  requestParticipantId?: string;
  participantIds: string[];
  topic: string;
  maxRounds: number;
}

export interface MeetingBreakoutStartedEvent extends MeetingEventBase {
  type: 'breakout:started';
  childMeetingId: string;
  childKind?: 'meeting' | 'ultrateam';
  teamId?: string;
  participantIds: string[];
  topic: string;
}

export interface MeetingBreakoutCompletedEvent extends MeetingEventBase {
  type: 'breakout:completed';
  childMeetingId: string;
  childKind?: 'meeting' | 'ultrateam';
  teamId?: string;
  /** The conversation of the team's lead, to open it. */
  leadConversationId?: string;
  participantIds: string[];
  summary: string;
}

export type MeetingEvent =
  | MeetingCreatedEvent
  | MeetingStartedEvent
  | MeetingResumedEvent
  | MeetingPausedEvent
  | MeetingClosingEvent
  | MeetingCompletedEvent
  | MeetingCancelledEvent
  | MeetingErrorEvent
  | MeetingRoundStartedEvent
  | MeetingRoundCompletedEvent
  | MeetingParticipantJoinedEvent
  | MeetingParticipantStartedEvent
  | MeetingParticipantSpokeEvent
  | MeetingParticipantSilentEvent
  | MeetingParticipantLeftEvent
  | MeetingParticipantErrorEvent
  | MeetingPrivateMessageEvent
  | MeetingPrivateNoteEvent
  | MeetingModeratorInterventionEvent
  | MeetingMotionOpenedEvent
  | MeetingVoteCastEvent
  | MeetingMotionResolvedEvent
  | MeetingBreakoutQueuedEvent
  | MeetingBreakoutStartedEvent
  | MeetingBreakoutCompletedEvent;

/** An event as the chat of the meeting shows it, with the names of those it only knows by their ids. */
export type MeetingNews = MeetingEvent & { names?: Record<string, string> };

/** Something the person wrote down in a meeting. Nobody who takes part reads it. */
export interface MeetingNote {
  id: string;
  content: string;
  at: number;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The log/bus stamps these fields; a caller may supply eventId to dedupe retries. */
export type RawMeetingEvent = DistributiveOmit<
  MeetingEvent,
  'version' | 'meetingId' | 'eventId' | 'seq' | 'timestamp'
> & { eventId?: string };

