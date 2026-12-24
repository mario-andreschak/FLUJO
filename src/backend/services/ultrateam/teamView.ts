import type { TeamEvent } from 'flujo-factory/team';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { readUltrateamSummaryView } from './teamFleetSummary';
import { busyUltrateamMembers, recentUltrateamEvents, withUltrateamBoard } from './teamRunner';
import type { UltrateamRecord } from './teamStore';

/**
 * What a team looks like right now (#1706 step 5): its members and what each is
 * doing, the board's tasks in four columns, and the latest messages. Read from
 * the team's FACTORY board, so it is the same after a restart.
 */

const MESSAGES_SHOWN = 50;

export async function viewUltrateam(
  record: UltrateamRecord,
  options: { detail?: 'full' | 'summary' } = {},
): Promise<UltrateamView> {
  const view = await withUltrateamBoard(
    record.teamId,
    (team) => readUltrateamSummaryView(record, team, busyUltrateamMembers(record.teamId)),
  );
  if (options.detail === 'summary') return view;
  const messages = (await recentUltrateamEvents(record.teamId))
    .filter((event): event is Extract<TeamEvent, { type: 'message_sent' }> => event.topic === 'message' && event.type === 'message_sent')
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
  return { ...view, messages };
}
