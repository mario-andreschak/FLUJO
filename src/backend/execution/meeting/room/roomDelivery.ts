import { getMeeting } from '@/backend/services/meetings/store';
import { createLogger } from '@/utils/logger';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';
import type { SharedState } from '../../flow/types';
import { meetingEngine } from '../index';
import type { PersonsMessage } from '../MeetingEngine';
import { bringToRoom } from './meetingRoom';

const log = createLogger('backend/execution/meeting/room/roomDelivery');

/** False when the meeting has just ended. */
export async function sayWhileItWorks(meetingId: string, message: PersonsMessage): Promise<boolean> {
  if (!await meetingEngine.tell(meetingId, { message })) return false;
  await bringToRoom(meetingId);
  return true;
}

async function beginMeeting({ conversationId, title, meetingRoom }: SharedState, { id, content, files }: PersonsMessage): Promise<void> {
  const plan = meetingRoom?.plan;
  if (!plan) throw new Error('The meeting of this chat is gone. Begin a new one.');
  const about = content.trim() || files?.map(({ name }) => name).join(', ') || '';
  await meetingEngine.create({
    ...plan, id: conversationId, title: title || buildConversationTitle(about), openingPrompt: about, openingFiles: files, openingMessageId: id,
  });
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
