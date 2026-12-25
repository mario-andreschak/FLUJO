import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { getMeeting } from '@/backend/services/meetings/store';
import { MIN_MEETING_PARTICIPANTS, type MeetingPlan } from '@/shared/types/meeting';
import { withMembers } from '@/shared/utils/meetingPlan';
import { createLogger } from '@/utils/logger';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import type { SharedState } from '../../flow/types';
import { meetingEngine } from '../index';
import { AWAY, type PersonsMessage } from '../MeetingEngine';
import { isDeleted } from '../participantTargets';
import { bringToRoom } from './meetingRoom';

const log = createLogger('backend/execution/meeting/room/roomDelivery');

/** False when the meeting has just ended. */
export async function sayWhileItWorks(meetingId: string, message: PersonsMessage): Promise<boolean> {
  if (!await meetingEngine.tell(meetingId, { message })) return false;
  await bringToRoom(meetingId);
  return true;
}

/** The plan without whoever was deleted since it was made, as long as enough are left. */
async function withoutDeleted(plan: MeetingPlan): Promise<{ plan: MeetingPlan; gone: MeetingPlan['participants'] }> {
  const gone = (await Promise.all(plan.participants.map(async seat => (await isDeleted(seat) ? [seat] : [])))).flat();
  const there = plan.participants.filter(seat => !gone.includes(seat));
  return gone.length && there.length >= MIN_MEETING_PARTICIPANTS ? { plan: withMembers(plan, there), gone } : { plan, gone: [] };
}

async function beginMeeting({ conversationId, title, meetingRoom }: SharedState, { id, content, files }: PersonsMessage): Promise<void> {
  if (!meetingRoom?.plan) throw new Error('The meeting of this chat is gone. Begin a new one.');
  const { plan, gone } = await withoutDeleted(meetingRoom.plan);
  const about = content.trim() || files?.map(({ name }) => name).join(', ') || '';
  await meetingEngine.create({
    ...plan, id: conversationId, title: title || buildConversationTitle(about), openingPrompt: about, openingFiles: files, openingMessageId: id,
  });
  for (const { id: seat, name } of gone) {
    await meetingEventBus.emit(conversationId!, {
      type: 'participant:error', audience: 'public', participantId: seat, participantName: name,
      error: AWAY.gone, errorCode: 'gone', eventId: `${conversationId}:gone:${seat}`,
    });
  }
  await meetingEngine.start(conversationId!);
}

/** Begins the meeting with this message, or lets it go on with it. Returns once the message stands in its chat. */
export async function bringIntoMeeting(room: SharedState, message: PersonsMessage, stop: AbortSignal): Promise<void> {
  const id = room.conversationId!;
  const cancel = () => void meetingEngine.cancel(id).catch(error => log.warn(`Meeting ${id} could not be stopped.`, error));
  stop.addEventListener('abort', cancel, { once: true });
  try {
    const meeting = await getMeeting(id);
    if (!meeting) await beginMeeting(room, message);
    else if (meeting.status === 'draft' && meeting.openingMessageId === message.id) await meetingEngine.start(id);
    else await meetingEngine.hear(id, { message });
    await bringToRoom(id);
  } finally {
    stop.removeEventListener('abort', cancel);
  }
}
