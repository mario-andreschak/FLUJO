import type { TeamEvent } from 'flujo-factory/team';
import type { UltrateamView, UltrateamViewMessage } from '@/shared/types/ultrateam';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import { listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';
import { addHandIn } from './handIn';
import { addTaskChanges } from './taskChanges';
import { readUltrateamSummaryView } from './teamFleetSummary';
import { busyUltrateamMembers, recentUltrateamEvents, runningTestsState, withUltrateamBoard } from './teamRunner';
import type { UltrateamRecord } from './teamStore';

/**
 * What a team looks like right now (#1706 step 5): its members and what each is
 * doing, and the board's tasks in four columns. Read from the team's FACTORY
 * board, so it is the same after a restart.
 */

const MESSAGES_SHOWN = 50;

/** `changesOf` names a task to show with everything that was changed about it, and with what was handed in for it: `file` whole, or all of it as far as it is short. */
export async function viewUltrateam(record: UltrateamRecord, changesOf?: string, file?: string): Promise<UltrateamView> {
  const view = await withUltrateamBoard(record.teamId, async (team) => {
    const { view } = await readUltrateamSummaryView(record, team, busyUltrateamMembers(record.teamId), runningTestsState);
    if (changesOf) {
      await addTaskChanges(view, record, team, changesOf);
      await addHandIn(view, team, changesOf, file);
    }
    return view;
  });
  const folder = await folderOfChat(record.conversationId) ?? null;
  return { ...view, folder, waitingCalls: listPendingToolCalls(record.conversationId).map((call) => call.id) };
}

/** What the members wrote to each other last. */
export async function latestTeamMessages(teamId: string): Promise<UltrateamViewMessage[]> {
  return (await recentUltrateamEvents(teamId))
    .filter((event): event is Extract<TeamEvent, { type: 'message_sent' }> => event.topic === 'message' && event.type === 'message_sent')
    // A team message is one row per recipient on the board; show it once.
    .filter((event, index, all) => !event.groupId || all.findIndex((other) => other.groupId === event.groupId) === index)
    .slice(-MESSAGES_SHOWN)
    .map((event) => ({
      messageId: event.groupId ?? event.messageId,
      from: event.from,
      to: event.audience === 'team' ? 'team' : event.to,
      text: event.text,
      ...(event.kind ? { kind: event.kind } : {}),
      ...(event.mentions?.length ? { mentions: event.mentions } : {}),
      ...(event.replyTo ? { replyTo: event.replyTo } : {}),
      at: event.at,
    }));
}
