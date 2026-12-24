import { promises as fs } from 'node:fs';
import path from 'node:path';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { meetingEngine } from '@/backend/execution/meeting';
import { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { getMeeting, saveMeeting } from '@/backend/services/meetings/store';
import { waitUntil } from './waitFor';

/**
 * The computer lost power now: a little later FLUJO starts again with the files as they were, and nothing in memory.
 * The locks of a FLUJO that is gone hold nobody up; this process lives on, so they are left out.
 * `copy` is the new data folder. `letGo` ends what still runs in the old FLUJO.
 */
export async function afterPowerLoss(
  meetingId: string,
  copy: string,
  letGo: () => Promise<unknown> = () => meetingEngine.cancel(meetingId),
): Promise<MeetingEngine> {
  const filter = (source: string) => path.basename(source) !== '.runtime-locks';
  await waitUntil(() => fs.cp(process.env.FLUJO_DATA_DIR!, copy, { recursive: true, filter }).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }));
  await letGo();
  await waitUntil(() => !meetingEngine.isRunning(meetingId));
  FlowExecutor.conversationStates.clear();
  delete (globalThis as { __flujoMeetingNotes?: unknown }).__flujoMeetingNotes;
  process.env.FLUJO_DATA_DIR = copy;
  const meeting = (await getMeeting(meetingId))!;
  if (meeting.personaReservationIntent) {
    Object.assign(meeting.personaReservationIntent, { createdAt: 1, updatedAt: 1, expiresAt: 2 });
    await saveMeeting(meeting);
  }
  return new MeetingEngine({ isolateProcessRuntime: true });
}
