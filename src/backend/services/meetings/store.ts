import { randomUUID } from 'crypto';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { MeetingActionError, MeetingInputError } from '@/backend/execution/meeting/meetingAccess';
import type {
  CreateMeetingInput,
  CreateMeetingParticipantInput,
  MeetingA2AParticipantTarget,
  MeetingChatOrigin,
  MeetingFleetParticipantTarget,
  MeetingParticipant,
  MeetingPolicy,
  MeetingRecord,
  MeetingSummary,
} from '@/shared/types/meeting';
import {
  BehaviorSlotKeySchema,
  EnduringAgentIdSchema,
} from '@/shared/types/enduringAgent';
import {
  DEFAULT_MEETING_POLICY,
  MEETING_SCHEMA_VERSION,
  MIN_MEETING_PARTICIPANTS,
} from '@/shared/types/meeting';
import {
  assertSafeCollectionId,
  deleteCollectionItem,
  listCollectionItemEntriesStrict,
  loadCollectionItem,
  saveCollectionItem,
} from '@/utils/storage/backend';
import { HeldCollection } from '@/utils/storage/heldRecords';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FileReference } from '@/shared/types/chatPage';
import type { ModelMediaPart } from '@/shared/types/model/media';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import {
  anonymizeMeetingParticipantEvents,
  deleteMeetingEventLog,
  lastMeetingEventAt,
} from './eventLog';
import { withMeetingControlLock } from './controlLock';
import { ARCHIVED_MEETING_PARTICIPANT_NAME } from '@/shared/types/meeting';

const log = createLogger('backend/services/meetings/store');

export const MEETINGS_COLLECTION = 'meetings';
const meetingRecords = new HeldCollection<MeetingRecord>(MEETINGS_COLLECTION, 'meeting', (meeting) => meeting.id);

/** Removing a persona from a meeting counts only once it is stored; its owner tries again otherwise. */
async function storeErasure(meeting: MeetingRecord): Promise<void> {
  if (!await meetingRecords.save(meeting.id, meeting)) throw new Error(`Meeting ${meeting.id} could not be stored yet`);
}

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new MeetingInputError(`${label} is required`);
  }
  return value.trim();
}

function requireSafeId(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new MeetingInputError(`${label} is required`);
  try {
    assertSafeCollectionId(value);
  } catch {
    throw new MeetingInputError(`${label} is unsafe`);
  }
  return value;
}

function requirePositiveInteger(value: unknown, label: string): void {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new MeetingInputError(`${label} must be a whole number of at least 1`);
  }
}

function requireOneOf(value: unknown, allowed: readonly string[], label: string): void {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new MeetingInputError(`${label} must be ${allowed.map((one) => `"${one}"`).join(' or ')}`);
  }
}

function requireObject(value: unknown, label: string): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MeetingInputError(`${label} must be an object`);
}

function requireEach<Item>(items: Item[] | undefined, label: string, check: (item: Item, label: string) => void): void {
  if (items === undefined || items === null) return;
  if (!Array.isArray(items)) throw new MeetingInputError(`${label} must be an array`);
  items.forEach((item, index) => {
    requireObject(item, `${label}[${index}]`);
    check(item, `${label}[${index}]`);
  });
}

function requireMediaPart({ type, data, url, resourceUri }: ModelMediaPart, label: string): void {
  requireOneOf(type, ['image', 'audio', 'video', 'file'], `${label}.type`);
  if (!data && !url && !resourceUri) throw new MeetingInputError(`${label} needs data, url or resourceUri`);
}

function requireFileReference({ id, name }: FileReference, label: string): void {
  requireNonEmpty(id, `${label}.id`);
  requireNonEmpty(name, `${label}.name`);
}

export function normalizeMeetingPolicy(input: Partial<MeetingPolicy> = {}): MeetingPolicy {
  requireObject(input ?? {}, 'policy');
  const policy: MeetingPolicy = { ...DEFAULT_MEETING_POLICY, ...input };
  requireOneOf(policy.roundMode, ['barrier'], 'policy.roundMode');
  requireOneOf(policy.entryMode, ['start-each-round'], 'policy.entryMode');
  requirePositiveInteger(policy.maxRounds, 'policy.maxRounds');
  if (policy.concurrencyLimit !== undefined) requirePositiveInteger(policy.concurrencyLimit, 'policy.concurrencyLimit');
  requireOneOf(policy.errorStrategy, ['collect-all', 'fail-fast'], 'policy.errorStrategy');
  requireOneOf(policy.moderatorMode, ['none', 'bookends', 'facilitated'], 'policy.moderatorMode');
  requireOneOf(policy.finishThreshold, ['majority', 'unanimous'], 'policy.finishThreshold');
  requireOneOf(policy.allSilentBehavior, ['finish', 'continue'], 'policy.allSilentBehavior');
  if (policy.controlsMode !== undefined) requireOneOf(policy.controlsMode, ['full', 'none'], 'policy.controlsMode');
  if (policy.ultracode !== undefined) requireOneOf(policy.ultracode, ['off', 'on'], 'policy.ultracode');
  return policy;
}

function normalizeFleetTarget(
  fleet: MeetingFleetParticipantTarget,
  label: string,
): MeetingFleetParticipantTarget {
  requireObject(fleet, label);
  const machineId = requireNonEmpty(fleet.machineId, `${label}.machineId`);
  const target = requireNonEmpty(fleet.target, `${label}.target`);
  requireOneOf(fleet.targetKind, ['agent', 'model'], `${label}.targetKind`);
  return {
    machineId,
    target,
    targetKind: fleet.targetKind,
    ...(fleet.machineName ? { machineName: requireNonEmpty(fleet.machineName, `${label}.machineName`) } : {}),
  };
}

export function normalizeA2ATarget(
  a2a: MeetingA2AParticipantTarget,
  label: string,
): MeetingA2AParticipantTarget {
  requireObject(a2a, label);
  const peerId = requireSafeId(a2a.peerId, `${label}.peerId`);
  return {
    peerId,
    ...(a2a.peerName ? { peerName: requireNonEmpty(a2a.peerName, `${label}.peerName`) } : {}),
    ...(a2a.skillId ? { skillId: requireNonEmpty(a2a.skillId, `${label}.skillId`) } : {}),
  };
}

function normalizeOrigin(origin: MeetingChatOrigin | undefined): MeetingChatOrigin | undefined {
  if (origin === undefined) return undefined;
  requireObject(origin, 'origin');
  return {
    conversationId: requireSafeId(origin.conversationId, 'origin.conversationId'),
    ...(origin.upToMessageId
      ? { upToMessageId: requireNonEmpty(origin.upToMessageId, 'origin.upToMessageId') }
      : {}),
    ...(origin.ask ? { ask: requireNonEmpty(origin.ask, 'origin.ask') } : {}),
  };
}

export function normalizeSingleParticipantInput(
  candidate: CreateMeetingParticipantInput,
  label = 'participant',
): MeetingParticipant {
  requireObject(candidate, label);
  for (const target of ['flowId', 'personaId', 'modelId'] as const) {
    if (typeof (candidate[target] ?? '') !== 'string') throw new MeetingInputError(`${label}.${target} must be text`);
  }
  const hasFlow = typeof candidate.flowId === 'string' && candidate.flowId.length > 0;
  const hasPersona = typeof candidate.personaId === 'string' && candidate.personaId.length > 0;
  const hasModel = typeof candidate.modelId === 'string' && candidate.modelId.trim().length > 0;
  const hasFleet = candidate.fleet !== undefined && candidate.fleet !== null;
  const hasA2A = candidate.a2a !== undefined && candidate.a2a !== null;
  const targetCount =
    Number(hasFlow) + Number(hasPersona) + Number(hasModel) + Number(hasFleet) + Number(hasA2A);
  if (targetCount !== 1) {
    throw new MeetingInputError(`${label} must target exactly one Flow or Persona (or a Model, Fleet machine, or A2A agent)`);
  }
  if (candidate.behaviorSlotKey !== undefined && !hasPersona) {
    throw new MeetingInputError(`${label}.behaviorSlotKey requires a Persona target`);
  }
  if (candidate.behaviorName !== undefined && candidate.behaviorSlotKey === undefined) {
    throw new MeetingInputError(`${label}.behaviorName requires a Behavior selection`);
  }
  if (hasPersona && !EnduringAgentIdSchema.safeParse(candidate.personaId).success) throw new MeetingInputError(`${label}.personaId is unsafe`);
  const { behaviorSlotKey } = candidate;
  if (behaviorSlotKey !== undefined && !BehaviorSlotKeySchema.safeParse(behaviorSlotKey).success) {
    throw new MeetingInputError(`${label}.behaviorSlotKey is unsafe`);
  }
  requireOneOf(candidate.role ?? 'participant', ['participant', 'moderator'], `${label}.role`);
  const behaviorName =
    candidate.behaviorName === undefined
      ? undefined
      : requireNonEmpty(candidate.behaviorName, `${label}.behaviorName`);
  return {
    id: candidate.id === undefined ? randomUUID() : requireSafeId(candidate.id, `${label}.id`),
    name: requireNonEmpty(candidate.name, `${label}.name`),
    ...(hasFlow ? { flowId: requireSafeId(candidate.flowId!, `${label}.flowId`) } : {}),
    ...(hasPersona ? { personaId: candidate.personaId } : {}),
    ...(hasModel ? { modelId: requireNonEmpty(candidate.modelId!, `${label}.modelId`) } : {}),
    ...(hasFleet ? { fleet: normalizeFleetTarget(candidate.fleet!, `${label}.fleet`) } : {}),
    ...(hasA2A ? { a2a: normalizeA2ATarget(candidate.a2a!, `${label}.a2a`) } : {}),
    ...(behaviorSlotKey ? { behaviorSlotKey } : {}),
    ...(behaviorName ? { behaviorName } : {}),
    conversationId:
      candidate.conversationId === undefined
        ? randomUUID()
        : requireSafeId(candidate.conversationId, `${label}.conversationId`),
    role: candidate.role ?? 'participant',
    status: 'idle',
    lastDeliveredSeq: -1,
  };
}

function normalizeParticipants(
  input: CreateMeetingInput,
  moderatorIdFromInput?: string,
): { participants: MeetingParticipant[]; moderatorParticipantId?: string } {
  if (!Array.isArray(input.participants)) throw new MeetingInputError('participants must be an array');
  const minParticipants = input.mode === 'consult' || Boolean(input.origin) ? 1 : MIN_MEETING_PARTICIPANTS;
  if (input.participants.length < minParticipants) {
    throw new MeetingInputError(`A meeting requires at least ${minParticipants} participants`);
  }

  const participants = input.participants.map((candidate, index): MeetingParticipant =>
    normalizeSingleParticipantInput(candidate, `participants[${index}]`),
  );

  const participantIds = new Set<string>();
  const conversationIds = new Set<string>();
  const names = new Set<string>();
  const personaIds = new Set<string>();
  for (const participant of participants) {
    if (participantIds.has(participant.id)) throw new MeetingInputError(`Duplicate participant id: ${participant.id}`);
    if (conversationIds.has(participant.conversationId)) {
      throw new MeetingInputError(`Duplicate participant conversation id: ${participant.conversationId}`);
    }
    const foldedName = participant.name.toLocaleLowerCase();
    if (names.has(foldedName)) throw new MeetingInputError(`Duplicate participant name: ${participant.name}`);
    participantIds.add(participant.id);
    conversationIds.add(participant.conversationId);
    names.add(foldedName);
    if (participant.personaId) {
      if (personaIds.has(participant.personaId)) {
        throw new MeetingInputError(`Duplicate Persona participant: ${participant.personaId}`);
      }
      personaIds.add(participant.personaId);
    }
  }

  const roleModerators = participants.filter((participant) => participant.role === 'moderator');
  if (roleModerators.length > 1) throw new MeetingInputError('A meeting can have at most one moderator');

  const moderatorParticipantId = moderatorIdFromInput ?? roleModerators[0]?.id;
  if (moderatorParticipantId !== undefined) {
    requireSafeId(moderatorParticipantId, 'moderatorParticipantId');
    if (!participantIds.has(moderatorParticipantId)) {
      throw new MeetingInputError('moderatorParticipantId must reference a meeting participant');
    }
    if (roleModerators.length === 1 && roleModerators[0].id !== moderatorParticipantId) {
      throw new MeetingInputError('Participant role and moderatorParticipantId disagree');
    }
    for (const participant of participants) {
      participant.role = participant.id === moderatorParticipantId ? 'moderator' : 'participant';
    }
  }

  return { participants, moderatorParticipantId };
}

/** Pure, validated construction used by the service and import/recovery code. */
export function createMeetingRecord(input: CreateMeetingInput): MeetingRecord {
  const id = input.id === undefined ? randomUUID() : requireSafeId(input.id, 'meeting id');
  const title = requireNonEmpty(input.title, 'title');
  const openingPrompt = requireNonEmpty(input.openingPrompt, 'openingPrompt');
  const parentMeetingId = input.parentMeetingId === undefined
    ? undefined
    : requireSafeId(input.parentMeetingId, 'parentMeetingId');
  if (parentMeetingId === id) throw new MeetingInputError('A meeting cannot be its own parent');

  const mode = input.mode;
  if (mode !== undefined) requireOneOf(mode, ['meeting', 'consult'], 'mode');
  const origin = normalizeOrigin(input.origin);
  requireEach(input.openingMedia, 'openingMedia', requireMediaPart);
  requireEach(input.openingFiles, 'openingFiles', requireFileReference);
  if (input.openingMessageId) requireNonEmpty(input.openingMessageId, 'openingMessageId');
  if (input.teamIds && !Array.isArray(input.teamIds)) throw new MeetingInputError('teamIds must be an array');
  const teamIds = input.teamIds?.map((tid, idx) => requireSafeId(tid, `teamIds[${idx}]`));

  const policy = normalizeMeetingPolicy(input.policy);
  const { participants, moderatorParticipantId } = normalizeParticipants(
    input,
    input.moderatorParticipantId,
  );
  if (policy.moderatorMode !== 'none' && !moderatorParticipantId) {
    throw new MeetingInputError(`${policy.moderatorMode} moderator mode requires a moderator participant`);
  }

  const now = Date.now();
  return {
    version: MEETING_SCHEMA_VERSION,
    id,
    title,
    openingPrompt,
    ...(input.openingMedia?.length ? { openingMedia: input.openingMedia.map((part) => ({ ...part })) } : {}),
    ...(input.openingFiles?.length ? { openingFiles: input.openingFiles } : {}),
    ...(input.openingMessageId ? { openingMessageId: input.openingMessageId } : {}),
    ...(mode ? { mode } : {}),
    ...(origin ? { origin } : {}),
    ...(teamIds?.length ? { teamIds } : {}),
    status: 'draft',
    phase: 'draft',
    ...(parentMeetingId ? { parentMeetingId } : {}),
    participants,
    ...(moderatorParticipantId ? { moderatorParticipantId } : {}),
    policy,
    roundNumber: 0,
    motions: [],
    lastEventSeq: -1,
    createdAt: now,
    updatedAt: now,
  };
}

/** A damaged record is not something the caller sent wrong. */
function assertMeetingRecord(record: MeetingRecord): void {
  try {
    checkMeetingRecord(record);
  } catch (error) {
    throw error instanceof MeetingInputError ? new Error(`The saved meeting is damaged: ${error.message}`) : error;
  }
}

function checkMeetingRecord(record: MeetingRecord): void {
  if (!record || record.version !== MEETING_SCHEMA_VERSION) {
    throw new Error('Unsupported or missing meeting schema version');
  }
  requireSafeId(record.id, 'meeting id');
  requireNonEmpty(record.title, 'title');
  requireNonEmpty(record.openingPrompt, 'openingPrompt');
  if (record.openingMedia !== undefined && !Array.isArray(record.openingMedia)) {
    throw new Error('openingMedia must be an array');
  }
  if (record.mode !== undefined && record.mode !== 'meeting' && record.mode !== 'consult') {
    throw new Error('Unsupported meeting mode');
  }
  if (record.origin !== undefined) {
    normalizeOrigin(record.origin);
  }
  if (record.teamIds !== undefined) {
    if (!Array.isArray(record.teamIds)) throw new Error('teamIds must be an array');
    for (const tid of record.teamIds) requireSafeId(tid, 'teamId');
  }
  if (!Array.isArray(record.participants)) throw new Error('participants must be an array');
  const minParticipants =
    record.mode === 'consult' || Boolean(record.origin) ? 1 : MIN_MEETING_PARTICIPANTS;
  if (record.participants.length < minParticipants) {
    throw new Error(`A meeting requires at least ${minParticipants} participants`);
  }
  const ids = new Set<string>();
  const conversationIds = new Set<string>();
  const personaIds = new Set<string>();
  for (const participant of record.participants) {
    requireSafeId(participant.id, 'participant id');
    const hasFlow = typeof participant.flowId === 'string' && participant.flowId.length > 0;
    const hasPersona = typeof participant.personaId === 'string' && participant.personaId.length > 0;
    const hasModel = typeof participant.modelId === 'string' && participant.modelId.trim().length > 0;
    const hasFleet = participant.fleet !== undefined && participant.fleet !== null;
    const hasA2A = participant.a2a !== undefined && participant.a2a !== null;
    const hasArchivedPersona = participant.personaArchived === true;
    const hasRetiredPersona = participant.personaRetired === true;
    const targetCount =
      Number(hasFlow)
      + Number(hasPersona)
      + Number(hasModel || hasFleet || hasA2A)
      + Number(hasArchivedPersona);
    if (targetCount !== 1) {
      throw new Error(
        `Participant ${participant.id} must target exactly one Flow, Persona, Model, Fleet machine, A2A agent, or archived Persona`,
      );
    }
    if (hasModel) requireNonEmpty(participant.modelId!, 'participant model id');
    if (hasFleet) normalizeFleetTarget(participant.fleet!, `participant ${participant.id} fleet`);
    if (hasA2A) normalizeA2ATarget(participant.a2a!, `participant ${participant.id} a2a`);
    if (participant.personaArchived !== undefined && !hasArchivedPersona) {
      throw new Error(`Participant ${participant.id} has an invalid archived Persona marker`);
    }
    if (participant.personaRetired !== undefined && !hasRetiredPersona) {
      throw new Error(`Participant ${participant.id} has an invalid retired Persona marker`);
    }
    if (hasRetiredPersona && !hasPersona && !hasArchivedPersona) {
      throw new Error(`Retired participant ${participant.id} must retain or archive its Persona target`);
    }
    if ((hasArchivedPersona || hasRetiredPersona) && participant.status !== 'left') {
      throw new Error(`Archived or retired participant ${participant.id} must have left the meeting`);
    }
    if (hasFlow) requireSafeId(participant.flowId!, 'participant flow id');
    if (hasPersona) {
      EnduringAgentIdSchema.parse(participant.personaId);
      if (personaIds.has(participant.personaId!)) {
        throw new Error(`Duplicate Persona participant: ${participant.personaId}`);
      }
      personaIds.add(participant.personaId!);
    }
    if (participant.behaviorSlotKey !== undefined) {
      if (!hasPersona && !hasArchivedPersona) {
        throw new Error('A participant Behavior slot requires a Persona target');
      }
      BehaviorSlotKeySchema.parse(participant.behaviorSlotKey);
    }
    if (participant.behaviorName !== undefined) {
      if ((!hasPersona && !hasArchivedPersona) || participant.behaviorSlotKey === undefined) {
        throw new Error('A participant Behavior name requires a Persona Behavior target');
      }
      requireNonEmpty(participant.behaviorName, 'participant Behavior name');
    }
    if (participant.activityId !== undefined) EnduringAgentIdSchema.parse(participant.activityId);
    if (participant.behaviorRevisionId !== undefined) {
      if (!hasPersona) throw new Error('A participant Behavior revision pin requires a Persona target');
      EnduringAgentIdSchema.parse(participant.behaviorRevisionId);
    }
    requireSafeId(participant.conversationId, 'participant conversation id');
    requireNonEmpty(participant.name, 'participant name');
    if (ids.has(participant.id)) throw new Error(`Duplicate participant id: ${participant.id}`);
    if (conversationIds.has(participant.conversationId)) {
      throw new Error(`Duplicate participant conversation id: ${participant.conversationId}`);
    }
    ids.add(participant.id);
    conversationIds.add(participant.conversationId);
  }
  if (record.moderatorParticipantId && !ids.has(record.moderatorParticipantId)) {
    throw new Error('moderatorParticipantId must reference a meeting participant');
  }
  normalizeMeetingPolicy(record.policy);
  if (!Number.isSafeInteger(record.roundNumber) || record.roundNumber < 0) {
    throw new Error('roundNumber must be a non-negative integer');
  }
  if (!Number.isSafeInteger(record.lastEventSeq) || record.lastEventSeq < -1) {
    throw new Error('lastEventSeq must be -1 or a non-negative integer');
  }
  if (
    record.personaReservationGeneration !== undefined
    && (
      !Number.isSafeInteger(record.personaReservationGeneration)
      || record.personaReservationGeneration < 1
    )
  ) {
    throw new Error('personaReservationGeneration must be a positive safe integer');
  }
  const intent = record.personaReservationIntent;
  if (intent) {
    if (
      !Number.isSafeInteger(intent.generation)
      || intent.generation < 1
      || intent.generation !== record.personaReservationGeneration
    ) {
      throw new Error('Persona reservation intent generation must match the meeting generation');
    }
    requireNonEmpty(intent.attemptId, 'Persona reservation intent attemptId');
    requireNonEmpty(intent.ownerId, 'Persona reservation intent ownerId');
    if (intent.state !== 'reserving' && intent.state !== 'running') {
      throw new Error('Unsupported Persona reservation intent state');
    }
    for (const [label, timestamp] of [
      ['createdAt', intent.createdAt],
      ['updatedAt', intent.updatedAt],
      ['expiresAt', intent.expiresAt],
    ] as const) {
      if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
        throw new Error(`Persona reservation intent ${label} must be a non-negative safe integer`);
      }
    }
    if (intent.updatedAt < intent.createdAt || intent.expiresAt <= intent.updatedAt) {
      throw new Error('Persona reservation intent timestamps are inconsistent');
    }
  }
}

export interface MeetingPersonaAnonymizationResult {
  meetings: number;
  participants: number;
  events: number;
}

export interface MeetingPersonaRetirementResult {
  meetings: number;
  participants: number;
}

function isTerminalMeeting(meeting: MeetingRecord): boolean {
  return meeting.status === 'completed'
    || meeting.status === 'cancelled'
    || meeting.status === 'error';
}

/** Live and archived Persona meetings share the strict-local read boundary. */
export function isPersonaScopedMeeting(meeting: Pick<MeetingRecord, 'participants'>): boolean {
  return meeting.participants.some((participant) => Boolean(
    participant.personaId || participant.personaArchived || participant.personaRetired,
  ));
}

function fenceMeetingRuntime(meeting: MeetingRecord): void {
  meeting.personaReservationGeneration = (meeting.personaReservationGeneration ?? 0) + 1;
  meeting.personaReservationIntent = undefined;
}

/**
 * Stop exact Persona participants in live meetings without changing retained
 * attribution evidence. Terminal meeting snapshots are deliberately untouched.
 */
export async function retireMeetingPersonaParticipants(
  personaId: string,
): Promise<MeetingPersonaRetirementResult> {
  EnduringAgentIdSchema.parse(personaId);
  const result: MeetingPersonaRetirementResult = { meetings: 0, participants: 0 };
  const entries = await listCollectionItemEntriesStrict<MeetingRecord>(MEETINGS_COLLECTION);
  for (const { id, item } of entries) {
    assertMeetingRecord(item);
    if (item.id !== id) {
      throw new Error(`Meeting snapshot ${id} contains mismatched id ${item.id}`);
    }
    await withMeetingControlLock(id, async () => {
      const current = await meetingRecords.load(id);
      if (!current) return;
      assertMeetingRecord(current);
      if (current.id !== id || isTerminalMeeting(current)) return;
      const retired = structuredClone(current);
      let changed = 0;
      for (const participant of retired.participants) {
        if (participant.personaId !== personaId || participant.personaRetired) continue;
        participant.status = 'left';
        participant.personaRetired = true;
        changed += 1;
      }
      if (changed === 0) return;
      // Advancing and clearing the durable start intent makes every stale
      // MeetingEngine handle fail assertOwnedStartIntent before its next commit.
      fenceMeetingRuntime(retired);
      assertMeetingRecord(retired);
      await storeErasure(retired);
      result.meetings += 1;
      result.participants += changed;
    });
  }
  return result;
}

/**
 * Replace exact Persona participant references with a nonidentifying archival
 * marker. Event-log names are rewritten first so a retry can always recover
 * the participant-id association from the still-identifying snapshot.
 */
export async function anonymizeMeetingPersonaAttribution(
  personaId: string,
): Promise<MeetingPersonaAnonymizationResult> {
  EnduringAgentIdSchema.parse(personaId);
  const result: MeetingPersonaAnonymizationResult = {
    meetings: 0,
    participants: 0,
    events: 0,
  };
  const entries = await listCollectionItemEntriesStrict<MeetingRecord>(MEETINGS_COLLECTION);
  for (const { id, item } of entries) {
    assertMeetingRecord(item);
    if (item.id !== id) {
      throw new Error(`Meeting snapshot ${id} contains mismatched id ${item.id}`);
    }
    await withMeetingControlLock(id, async () => {
      const current = await meetingRecords.load(id);
      if (!current) return;
      assertMeetingRecord(current);
      if (current.id !== id) {
        throw new Error(`Meeting snapshot ${id} contains mismatched id ${current.id}`);
      }
      const targets = current.participants
        .filter((participant) => participant.personaId === personaId);
      if (targets.length === 0) return;
      const participantIds = targets.map((participant) => participant.id);

      // Keep the exact participant-id association durable until cached event
      // names have been scrubbed; a crash between writes remains retryable.
      result.events += await anonymizeMeetingParticipantEvents(id, participantIds);
      const archived = structuredClone(current);
      if (!isTerminalMeeting(archived) && targets.some((participant) => !participant.personaRetired)) {
        fenceMeetingRuntime(archived);
      }
      for (const participant of archived.participants) {
        if (participant.personaId !== personaId) continue;
        delete participant.personaId;
        delete participant.activityId;
        delete participant.behaviorRevisionId;
        delete participant.behaviorName;
        participant.personaRetired = true;
        participant.personaArchived = true;
        participant.name = ARCHIVED_MEETING_PARTICIPANT_NAME;
        participant.status = 'left';
        result.participants += 1;
      }
      assertMeetingRecord(archived);
      const { writeRoomAnew } = await import('@/backend/execution/meeting/room/meetingRoom');
      await writeRoomAnew(archived);
      await storeErasure(archived);
      result.meetings += 1;
    });
  }
  return result;
}

export function summarizeMeeting(meeting: MeetingRecord): MeetingSummary {
  return {
    id: meeting.id,
    title: meeting.title,
    ...(meeting.mode ? { mode: meeting.mode } : {}),
    ...(meeting.origin ? { origin: { ...meeting.origin } } : {}),
    ...(meeting.teamIds?.length ? { teamIds: [...meeting.teamIds] } : {}),
    status: meeting.status,
    phase: meeting.phase,
    roundNumber: meeting.roundNumber,
    participantCount: meeting.participants.length,
    activeParticipantCount: meeting.participants.filter(
      (participant) => participant.status !== 'left' && participant.status !== 'error',
    ).length,
    participantNames: meeting.participants.map((participant) => participant.name),
    ...(meeting.moderatorParticipantId
      ? { moderatorParticipantId: meeting.moderatorParticipantId }
      : {}),
    createdAt: meeting.createdAt,
    updatedAt: meeting.updatedAt,
    ...(meeting.startedAt === undefined ? {} : { startedAt: meeting.startedAt }),
    ...(meeting.completedAt === undefined ? {} : { completedAt: meeting.completedAt }),
  };
}

/** Remove internal owner/fencing metadata before serializing a meeting to an API client. */
export function sanitizeMeetingForApi(meeting: MeetingRecord): MeetingRecord {
  const {
    personaReservationGeneration: _generation,
    personaReservationIntent: _intent,
    startedByMachine: _startedByMachine,
    runsForMachine: _runsForMachine,
    startedBy: _startedBy,
    mirroredSeq: _mirroredSeq,
    ...visible
  } = meeting;
  return structuredClone(visible) as MeetingRecord;
}

/** What the coordinator adds to a request: who started the meeting, and each seat's saved model or agent (by seat order). */
export interface MeetingAdmission {
  startedByMachine?: string;
  startedBy?: string;
  startsByItself?: boolean;
  participantModels?: ReadonlyArray<Pick<MeetingParticipant, 'modelId' | 'fleet' | 'a2a'> | undefined>;
}

export async function createMeeting(
  input: CreateMeetingInput,
  personaBehaviorRevisionPins: ReadonlyMap<string, string> = new Map(),
  admission: MeetingAdmission = {},
): Promise<MeetingRecord> {
  const record = createMeetingRecord(input);
  if (admission.startedByMachine) record.startedByMachine = admission.startedByMachine;
  if (admission.startedBy) record.startedBy = admission.startedBy;
  if (admission.startsByItself) record.startsByItself = true;
  record.participants.forEach((participant, index) => Object.assign(participant, admission.participantModels?.[index]));
  const pinnedPersonaIds = new Set<string>();
  for (const participant of record.participants) {
    if (!participant.personaId) continue;
    const revisionId = personaBehaviorRevisionPins.get(participant.personaId);
    if (!revisionId) continue;
    participant.behaviorRevisionId = EnduringAgentIdSchema.parse(revisionId);
    pinnedPersonaIds.add(participant.personaId);
  }
  if (pinnedPersonaIds.size !== personaBehaviorRevisionPins.size) {
    throw new Error('A meeting Behavior revision pin must reference a Persona participant');
  }
  assertMeetingRecord(record);
  const existing = await meetingRecords.load(record.id);
  if (existing) throw new MeetingActionError(`Meeting already exists: ${record.id}`, 409);
  await meetingRecords.save(record.id, record);
  noteMeeting(record);
  return record;
}

/** True only when the meeting was deleted, not when its saved copy cannot be read. */
export async function isMeetingGone(meetingId: string): Promise<boolean> {
  return await meetingRecords.load(meetingId) === null;
}

export async function getMeeting(meetingId: string): Promise<MeetingRecord | null> {
  assertSafeCollectionId(meetingId);
  const meeting = await meetingRecords.load(meetingId);
  if (!meeting) return null;
  try {
    assertMeetingRecord(meeting);
    return meeting;
  } catch (error) {
    log.warn(`Ignoring invalid meeting snapshot ${meetingId}`, { error });
    return null;
  }
}

/**
 * Saves what is new about a meeting. Its date is that of the last thing that happened in it, whoever saves it and why;
 * when nothing is different nothing is written.
 */
export async function saveMeeting(record: MeetingRecord): Promise<MeetingRecord> {
  assertMeetingRecord(record);
  const happenedAt = await lastMeetingEventAt(record.id).catch((error) => {
    log.warn(`Meeting ${record.id} keeps its date: its events could not be read`, { error });
    return undefined;
  });
  const persisted = { ...record, updatedAt: happenedAt ?? record.updatedAt };
  const stored = await meetingRecords.load(record.id).catch(() => null);
  if (JSON.stringify(stored) === JSON.stringify(persisted)) return persisted;
  await meetingRecords.save(persisted.id, persisted);
  noteMeeting(persisted);
  return persisted;
}

/** What FLUJO has to know about every meeting without reading its file. */
interface MeetingNote {
  chat?: string;
  needsCare: boolean;
}

const globals = globalThis as typeof globalThis & { __flujoMeetingNotes?: Map<string, Promise<Map<string, MeetingNote>>> };

function noteOf(meeting: MeetingRecord): MeetingNote {
  const chat = meeting.origin?.conversationId;
  return {
    ...(chat ? { chat } : {}),
    needsCare: meeting.status === 'running' || Boolean(meeting.personaReservationIntent || meeting.startsByItself)
      || Boolean(chat && (meeting.mirroredSeq ?? -1) < meeting.lastEventSeq),
  };
}

/** Read from the files once, then kept up to date by every save and removal. */
function meetingNotes(): Promise<Map<string, MeetingNote>> {
  const all = (globals.__flujoMeetingNotes ??= new Map());
  const key = workspaceCacheKey('meeting-notes');
  let notes = all.get(key);
  if (!notes) {
    notes = listMeetings().then((meetings) => new Map(meetings.map((meeting) => [meeting.id, noteOf(meeting)])));
    all.set(key, notes);
    notes.catch(() => all.delete(key));
  }
  return notes;
}

/** The chat of a meeting, and the one it was asked from, show it anew. */
function noteMeeting(meeting: MeetingRecord): void {
  if (meeting.mode !== 'consult') void executionEventBus.announce(meeting.id, { type: 'meeting:update' });
  if (meeting.origin) void executionEventBus.announce(meeting.origin.conversationId, { type: 'opinion:update' });
  void globals.__flujoMeetingNotes?.get(workspaceCacheKey('meeting-notes'))?.then((notes) => notes.set(meeting.id, noteOf(meeting)));
}

/** The meetings that were asked from a chat, the newest change first. */
export async function meetingsOfChat(conversationId: string): Promise<MeetingRecord[]> {
  const ids = [...await meetingNotes()].filter(([, note]) => note.chat === conversationId).map(([id]) => id);
  const meetings = await Promise.all(ids.map(getMeeting));
  return meetings.filter((meeting): meeting is MeetingRecord => meeting !== null).sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The meetings that say they run or are about to start, and those with answers their chat does not have yet. */
export async function meetingsToHeal(): Promise<string[]> {
  return [...await meetingNotes()].filter(([, note]) => note.needsCare).map(([id]) => id);
}

export async function listMeetings(): Promise<MeetingRecord[]> {
  const meetings = await meetingRecords.list();
  const valid: MeetingRecord[] = [];
  for (const meeting of meetings) {
    try {
      assertMeetingRecord(meeting);
      valid.push(meeting);
    } catch (error) {
      log.warn('Ignoring invalid meeting snapshot while listing', {
        meetingId: meeting?.id,
        error,
      });
    }
  }
  return valid.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}

/** All meetings but those whose chat the person deleted. */
export async function shownMeetings(): Promise<MeetingRecord[]> {
  const { deletedConversations } = await import('@/backend/execution/flow/conversationTrash');
  const deleted = await deletedConversations();
  return (await listMeetings()).filter(({ id }) => !deleted.has(id));
}

export async function listMeetingSummaries(): Promise<MeetingSummary[]> {
  return (await shownMeetings()).map(summarizeMeeting);
}

const COPIED_CHATS_COLLECTION = 'meeting-copied-chats';

/** Messages a participant starts from, copied from another chat; kept until the participant has a chat of its own. */
export function keepCopiedChat(participantConversationId: string, messages: FlujoChatMessage[]): Promise<void> {
  return saveCollectionItem(COPIED_CHATS_COLLECTION, participantConversationId, messages);
}

export function loadCopiedChat(participantConversationId: string): Promise<FlujoChatMessage[]> {
  return loadCollectionItem(COPIED_CHATS_COLLECTION, participantConversationId, []);
}

export function deleteCopiedChat(participantConversationId: string): Promise<void> {
  return deleteCollectionItem(COPIED_CHATS_COLLECTION, participantConversationId);
}

/** Delete the projection snapshot, its lossless transcript and what its participants would have started from. */
export async function deleteMeeting(meetingId: string): Promise<void> {
  assertSafeCollectionId(meetingId);
  const participants = (await getMeeting(meetingId))?.participants ?? [];
  await Promise.all([
    ...participants.map((participant) => deleteCopiedChat(participant.conversationId)),
    meetingRecords.delete(meetingId),
    deleteMeetingEventLog(meetingId),
  ]);
  await globals.__flujoMeetingNotes?.get(workspaceCacheKey('meeting-notes'))?.then((notes) => notes.delete(meetingId));
}
