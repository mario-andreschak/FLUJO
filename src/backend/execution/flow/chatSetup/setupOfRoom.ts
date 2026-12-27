import { isDeepStrictEqual } from 'node:util';
import { getMeeting } from '@/backend/services/meetings/store';
import { folderOfChat, isSameFolder, placeInFolder, withFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { MeetingParticipant, MeetingPlan, MeetingRecord } from '@/shared/types/meeting';
import { changeAtRest } from '../conversationChange';
import { withConversationExecutionLock } from '../conversationExecutionLock';
import { loadConversationState } from '../loadConversationState';
import type { SharedState } from '../types';
import type { SavedChat } from './setupOfChat';
import { ChatSetupError } from './types';

const seatOf = ({ id, name, flowId, personaId, modelId, fleet, a2a, behaviorSlotKey, behaviorName }: MeetingParticipant): MeetingPlan['participants'][number] => ({
  id, name,
  ...(personaId ? { personaId } : flowId ? { flowId } : fleet ? { fleet } : a2a ? { a2a } : { modelId }),
  ...(behaviorSlotKey ? { behaviorSlotKey } : {}),
  ...(behaviorName ? { behaviorName } : {}),
});

/** How a meeting stands now, as the person could set it up again. */
export function planOf({ participants, moderatorParticipantId, policy, parentMeetingId }: MeetingRecord): MeetingPlan {
  const { roundMode: _round, entryMode: _entry, ...ways } = policy;
  return {
    participants: participants.filter(({ status }) => status !== 'left').map(seatOf),
    ...(moderatorParticipantId ? { moderatorParticipantId } : {}),
    policy: ways,
    ...(parentMeetingId ? { parentMeetingId } : {}),
  };
}

/** Everybody in a meeting works with what they have themselves; the chat only says who they are and in which folder. */
export async function setupOfRoom(conversationId: string, chat: SavedChat): Promise<ChatSetup> {
  const [meeting, folder] = await Promise.all([getMeeting(conversationId), folderOfChat(conversationId)]);
  return {
    answerer: { kind: 'meeting', id: 'meeting', name: '' },
    apps: [],
    ...(folder ? { folder } : {}),
    level: 'never',
    meeting: meeting ? planOf(meeting) : chat.meetingRoom?.plan ?? { participants: [] },
  };
}

async function changePlan(conversationId: string, plan: MeetingPlan): Promise<void> {
  if (await getMeeting(conversationId)) {
    const { meetingEngine } = await import('@/backend/execution/meeting');
    await meetingEngine.changePlan(conversationId, plan);
    return;
  }
  await withConversationExecutionLock(conversationId, async () => {
    const room = await loadConversationState(conversationId, { throwOnReadError: true });
    if (!room?.meetingRoom) return;
    await changeAtRest(conversationId, room, () => {
      room.meetingRoom = { ...room.meetingRoom!, plan, ...(plan.participants.some(({ personaId }) => personaId) ? { withMemory: true } : {}) };
    });
  });
}

/** Whoever comes into a meeting or leaves it does so from the next round on, also while it goes on. */
export async function changeSetupOfRoom(conversationId: string, room: SharedState, now: ChatSetup, wanted: ChatSetup): Promise<SharedState> {
  if (!wanted.meeting) throw new ChatSetupError('Several take part in this chat. Begin a new chat to talk with only one of them.', 400, 'chat-has-several');
  if (!isSameFolder(now.folder, wanted.folder)) {
    await withFolderOfChat(conversationId, wanted.folder ? await placeInFolder(wanted.folder.path) : null, async () => undefined);
  }
  if (!isDeepStrictEqual(now.meeting, wanted.meeting)) await changePlan(conversationId, wanted.meeting);
  return await loadConversationState(conversationId) ?? room;
}
