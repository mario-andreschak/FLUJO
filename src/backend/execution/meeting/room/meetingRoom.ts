import { getLink, linkName } from '@/backend/services/fleet/links';
import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting, isPersonaScopedMeeting, listMeetings } from '@/backend/services/meetings/store';
import type { MeetingOrigin } from '@/shared/types/conversationSummary';
import type { MeetingEvent, MeetingParticipant, MeetingRecord, MeetingRestCode } from '@/shared/types/meeting';
import type { StorageKey } from '@/shared/types/storage';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { createLogger } from '@/utils/logger';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';
import { workspaceCacheKey } from '@/utils/workspace';
import { isConversationDeleted } from '../../flow/cancellation';
import { hasRegisteredRun, registerCancellableRun } from '../../flow/cancellationCoordinator';
import { emptyChat } from '../../flow/chatSetup/createChat';
import { outsideConversationExecutionLock, withConversationExecutionLock } from '../../flow/conversationExecutionLock';
import { appendAsOne, appendRawForState, replaceConversationTranscript } from '../../flow/conversationLog';
import { markTerminal } from '../../flow/conversationStateCache';
import { openWholeConversationIndex } from '../../flow/conversationIndex';
import { getConversationStates } from '../../flow/conversationStateRegistry';
import { deletedConversations } from '../../flow/conversationTrash';
import { executionEventBus } from '../../flow/engine/ExecutionEventBus';
import { loadConversationState } from '../../flow/loadConversationState';
import { normalizeChatError } from '../../flow/normalizeError';
import { persistConversationState } from '../../flow/persistConversationState';
import { initializeRecovery, setRecoveryTransition } from '../../flow/recoveryCheckpoint';
import type { SharedState } from '../../flow/types';
import { roomMessageOf } from './roomMessages';

const log = createLogger('backend/execution/meeting/room/meetingRoom');

/**
 * The chat of a meeting. It has the id of the meeting and shows people what is said and what happens in it. The events
 * of the meeting stay the truth for whoever takes part; the chat remembers up to which of them it has heard.
 */

declare global {
  var __flujoMeetingRooms: Map<string, Promise<unknown>> | undefined;
  var __flujoMeetingRoomWork: Map<string, Promise<unknown>> | undefined;
}

const lanes = globalThis.__flujoMeetingRooms ??= new Map();
const works = globalThis.__flujoMeetingRoomWork ??= new Map();

/** One change of a room after the other. While a meeting works its room is held, and nothing here waits for that. */
const inLane = <Value>(meetingId: string, work: () => Promise<Value>): Promise<Value> =>
  oneAfterTheOther(lanes, workspaceCacheKey('meeting-room', meetingId), () => outsideConversationExecutionLock(work));

const roomOfWork = (meetingId: string): SharedState | undefined =>
  hasRegisteredRun(meetingId) ? getConversationStates().get(meetingId) : undefined;

const hasNoRoom = async (meeting: MeetingRecord): Promise<boolean> => meeting.mode === 'consult'
  || isConversationDeleted(meeting.id) || (await deletedConversations()).has(meeting.id);

const savedRoom = (meetingId: string) => loadConversationState(meetingId, { throwOnReadError: true });

async function beganIn({ origin, parentMeetingId, startedByMachine }: MeetingRecord): Promise<MeetingOrigin | undefined> {
  const chat = origin?.conversationId ?? parentMeetingId;
  if (!startedByMachine) return chat ? { chat } : undefined;
  const link = await getLink(startedByMachine).catch(() => null);
  return link ? { machine: linkName(link) } : undefined;
}

async function roomFor(meeting: MeetingRecord, saved: SharedState | undefined): Promise<SharedState> {
  const { plan: _begun, ...room } = saved?.meetingRoom ?? { heardUpTo: -1 };
  const from = room.from ?? await beganIn(meeting);
  return {
    ...(saved ?? { ...emptyChat(meeting.id, meeting.title), createdAt: meeting.createdAt, updatedAt: meeting.createdAt }),
    messages: [...saved?.messages ?? []],
    source: 'meeting',
    meetingRoom: { ...room, ...(isPersonaScopedMeeting(meeting) ? { withMemory: true } : {}), ...(from ? { from } : {}) },
  };
}

/** How the chat of a meeting stands that nobody works in. */
function comeToRest(room: SharedState, { status, error, errorCode }: Pick<MeetingRecord, 'status' | 'error' | 'errorCode'>): void {
  if (status === 'draft' || status === 'running') return;
  if (!room.recovery) initializeRecovery(room, room.conversationId!);
  room.lastError = undefined;
  room.lastResponse = undefined;
  if (status === 'completed') {
    room.status = 'completed';
    setRecoveryTransition(room, 'completed');
    return;
  }
  room.status = 'error';
  if (status === 'cancelled') {
    setRecoveryTransition(room, 'cancelled');
    return;
  }
  const code = errorCode ?? (error ? undefined : 'rests' satisfies MeetingRestCode);
  const lastError = { ...normalizeChatError(new Error(error ?? 'The meeting waits until you let it go on.')), ...(code ? { code } : {}) };
  Object.assign(room, { lastError, lastResponse: { success: false, error: lastError.message } });
  setRecoveryTransition(room, status === 'error' ? 'retryable_failure' : 'interrupted');
}

const RESTS: Partial<Record<MeetingEvent['type'], MeetingRecord['status']>> = {
  'meeting:completed': 'completed', 'meeting:cancelled': 'cancelled', 'meeting:error': 'error', 'meeting:paused': 'paused',
};

/** The end of a meeting is told before it is saved with the meeting. */
function restAfter(meeting: MeetingRecord, news: readonly MeetingEvent[]): Pick<MeetingRecord, 'status' | 'error' | 'errorCode'> {
  const last = news.findLast(({ type }) => RESTS[type]);
  if (!last) return meeting;
  return { status: RESTS[last.type]!, ...(last.type === 'meeting:error' ? { error: last.error, errorCode: last.errorCode } : {}) };
}

/** Writes down in the room what it has not heard yet. A long meeting that gets its first room is written down as one. */
async function hear(
  room: SharedState, meeting: MeetingRecord, save: (news: readonly MeetingEvent[]) => Promise<void>, append = appendRawForState,
): Promise<void> {
  const { heardUpTo } = room.meetingRoom!;
  const news = await readMeetingEvents(meeting.id, { fromSeq: heardUpTo + 1 });
  const known = new Set(room.messages.map(({ id }) => id));
  const messages = news.flatMap(event => roomMessageOf(meeting, event, room.author) ?? []).filter(({ id }) => !known.has(id));
  if (news.length) {
    room.messages.push(...messages);
    room.meetingRoom = { ...room.meetingRoom, heardUpTo: news.at(-1)!.seq };
    room.updatedAt = Math.max(room.updatedAt ?? 0, news.at(-1)!.timestamp);
    const asked = messages.findLast(({ agentMessage, meetingEvent }) => !agentMessage && !meetingEvent);
    if (asked) room.lastUserMessageAt = asked.timestamp;
  }
  await save(news);
  const told = messages.map(message => ({ type: 'message' as const, message }));
  await append(room, told);
}

const saveRoom = (room: SharedState) => persistConversationState(`conversations/${room.conversationId!}` as StorageKey, room);

async function hearAtRest(meeting: MeetingRecord): Promise<void> {
  await withConversationExecutionLock(meeting.id, async () => {
    const saved = await savedRoom(meeting.id);
    const room = await roomFor(meeting, saved);
    await hear(room, meeting, async news => {
      comeToRest(room, restAfter(meeting, news));
      await saveRoom(room);
      getConversationStates().set(meeting.id, room);
      await markTerminal(meeting.id, room, async () => undefined);
    }, saved ? appendRawForState : appendAsOne);
  });
}

/** Brings the room up to date with its meeting, and makes it when there is none. */
export function bringToRoom(meetingId: string): Promise<void> {
  return inLane(meetingId, async () => {
    const meeting = await getMeeting(meetingId);
    if (!meeting || await hasNoRoom(meeting)) return;
    const room = roomOfWork(meetingId);
    await (room ? hear(room, meeting, () => saveRoom(room)) : hearAtRest(meeting));
  });
}

/** The names in the events of a meeting changed: its room shows them as they are now. */
export function writeRoomAnew(meeting: MeetingRecord): Promise<void> {
  return inLane(meeting.id, async () => {
    const write = async (room: SharedState | undefined) => {
      if (!room?.meetingRoom || isConversationDeleted(meeting.id)) return;
      const events = (await readMeetingEvents(meeting.id)).filter(({ seq }) => seq <= room.meetingRoom!.heardUpTo);
      await replaceConversationTranscript(room, events.flatMap(event => roomMessageOf(meeting, event, room.author) ?? []));
    };
    const live = roomOfWork(meeting.id);
    await (live ? write(live) : withConversationExecutionLock(meeting.id, async () => write(await savedRoom(meeting.id))));
  });
}

/** Whoever needs the room now finds it as far as it got; what is missing comes with the next news or the next start. */
export const bringToRoomSoon = (meetingId: string): void => void bringToRoom(meetingId).catch(error =>
  log.warn(`The chat of meeting ${meetingId} did not hear its news yet.`, error));

meetingEventBus.tellNews('meeting-rooms', bringToRoomSoon);

/** Shows that the meeting works. The caller holds the room until `work` is over. */
async function runInRoom(meeting: MeetingRecord, work: Promise<unknown>, stop: () => void, begun: () => void): Promise<void> {
  const { id } = meeting;
  const room = await roomFor(meeting, await savedRoom(id));
  const { signal, release } = await registerCancellableRun({ conversationId: id });
  const emit = executionEventBus.emitterFor(id);
  const hearSafely = (now: MeetingRecord, save: Parameters<typeof hear>[2]) => hear(room, now, save).catch(error =>
    log.warn(`The chat of meeting ${id} is not saved yet.`, error));
  signal.addEventListener('abort', stop, { once: true });
  try {
    Object.assign(room, { status: 'running', startedBy: meeting.startedBy, isCancelled: false, lastError: undefined, lastResponse: undefined, updatedAt: Date.now() });
    initializeRecovery(room, `${id}:${room.updatedAt}`);
    getConversationStates().set(id, room);
    emit({ type: 'run:start', flowId: '' });
    await hearSafely(meeting, () => saveRoom(room));
    begun();
    await work.catch(() => undefined);
  } finally {
    signal.removeEventListener('abort', stop);
    await inLane(id, async () => {
      const ended = await getMeeting(id).catch(() => null) ?? meeting;
      await hearSafely(ended, async news => {
        comeToRest(room, restAfter(ended, news));
        await saveRoom(room);
      });
      release();
      emit({ type: 'run:done', status: room.status === 'completed' ? 'completed' : 'error' });
      await markTerminal(id, room, async () => undefined);
    });
  }
}

/**
 * Shows in the room that its meeting works until `work` is over. Stop in the chat, or deleting it, calls `stop`.
 * Returns once the room says so. Work that comes while the work before it still ends waits for that outside of the lane:
 * the end is written down in the lane too.
 */
export async function workInRoom(meetingId: string, work: Promise<unknown>, stop: () => void): Promise<void> {
  const meeting = await getMeeting(meetingId);
  if (!meeting || await hasNoRoom(meeting)) return;
  await new Promise<void>((begun, failed) => {
    oneAfterTheOther(works, workspaceCacheKey('meeting-room-work', meetingId), async () => {
      let over: Promise<void> | undefined;
      await inLane(meetingId, () => new Promise<void>((shown, notShown) => {
        over = withConversationExecutionLock(meetingId, () => runInRoom(meeting, work, stop, shown));
        over.catch(notShown);
      }));
      begun();
      await over;
    }).catch(failed);
  });
}

const SAID_EVERY_MS = 1_000;

/**
 * Shows in the room that somebody who takes part works on an answer, with the last line of it, from the moment the
 * work begins. The result says that it is over.
 */
export function showTurnInRoom(
  meetingId: string, turnId: string, { id, name, conversationId }: Pick<MeetingParticipant, 'id' | 'name' | 'conversationId'>,
): (answered: boolean) => void {
  if (!roomOfWork(meetingId)) return () => undefined;
  const emit = executionEventBus.emitterFor(meetingId);
  const lane = { depth: 1, laneRun: turnId, laneIndex: 0, laneCount: 1, subflowId: id, laneTitle: name, laneConversationId: conversationId };
  let begun = false;
  let line = '';
  let lastSaidAt = 0;
  const stop = executionEventBus.subscribe(conversationId, event => {
    if (event.depth) return;
    if (event.type === 'run:start' && !begun) {
      begun = true;
      emit({ type: 'subflow:start', ...lane });
    }
    if (event.type === 'recovery:retry') emit({ ...event, ...lane });
    if (event.type === 'model:start') line = '';
    if (event.type !== 'model:delta' || !event.delta) return;
    line = `${line}${event.delta}`.split(/\r?\n/).findLast(part => part.trim()) ?? '';
    if (!line || Date.now() - lastSaidAt < SAID_EVERY_MS) return;
    lastSaidAt = Date.now();
    emit({ type: 'tool:progress', toolCallId: `${turnId}:0`, name: 'subflow', progress: 0, message: line });
  });
  return answered => {
    stop();
    if (begun) emit({ type: 'subflow:done', ...lane, status: answered ? 'completed' : 'error' });
  };
}

const looked = new Set<string>();

/**
 * Once, for the meetings from before, one after the other: puts wrong dates right, makes the rooms that are not there
 * yet and brings those up to date that missed something.
 */
export function lookAfterOldMeetings(putDateRight: (meetingId: string) => Promise<void>): void {
  const workspace = workspaceCacheKey('meeting-rooms');
  if (looked.has(workspace)) return;
  looked.add(workspace);
  void (async () => {
    if (await isEncryptionLocked()) {
      looked.delete(workspace);
      return;
    }
    const chats = await openWholeConversationIndex();
    for (const { id, mode, lastEventSeq, completedAt, updatedAt } of await listMeetings()) {
      if (completedAt !== undefined && completedAt !== updatedAt) {
        await putDateRight(id).catch(error => log.warn(`The date of meeting ${id} could not be put right yet.`, error));
      }
      if (mode === 'consult' || chats.get(id)?.meetingHeardUpTo === lastEventSeq) continue;
      await bringToRoom(id).catch(error => log.warn(`The chat of meeting ${id} could not be made yet.`, error));
    }
  })().catch(error => {
    looked.delete(workspace);
    log.warn('The chats of the meetings could not be looked at yet.', error);
  });
}
