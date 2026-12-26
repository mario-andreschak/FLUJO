import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { stricterLevel } from '@/backend/services/approvals/needsApproval';
import type { ApprovalLevel } from '@/shared/types/approval';
import type { MeetingRecord } from '@/shared/types/meeting';

async function chosenIn(conversationId: string | undefined): Promise<ApprovalLevel | undefined> {
  const chat = conversationId ? await loadConversationState(conversationId) : undefined;
  return chat && (chat.requireApproval !== undefined || chat.broughtIn) ? approvalLevelOf(chat) : undefined;
}

/**
 * When those who take part ask the person: as it was chosen for the meeting, or for the chat it began in. Who is only
 * asked for an opinion looks around freely, and asks in that chat before everything else.
 */
export async function levelOfMeeting({ id, mode, origin }: Pick<MeetingRecord, 'id'> & Partial<Pick<MeetingRecord, 'mode' | 'origin'>>): Promise<ApprovalLevel> {
  const level = await chosenIn(id) ?? await chosenIn(origin?.conversationId) ?? 'never';
  return mode === 'consult' ? stricterLevel('looks', level) : level;
}
