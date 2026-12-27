import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { loadConversationMetadataReadOnly } from '@/backend/execution/flow/loadConversationState';
import { stricterLevel, type ApprovalLevel } from '@/shared/types/approval';
import type { MeetingRecord } from '@/shared/types/meeting';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/meeting/levelOfMeeting');

/** Nothing when there is no such chat or it says nothing. One that cannot be read may have said "Ask first". */
async function chosenIn(conversationId: string | undefined): Promise<ApprovalLevel | undefined> {
  if (!conversationId) return undefined;
  try {
    const chat = await loadConversationMetadataReadOnly(conversationId, { throwOnReadError: true });
    return chat && (chat.requireApproval !== undefined || chat.broughtIn) ? approvalLevelOf(chat) : undefined;
  } catch (error) {
    log.warn('A chat cannot be read, so its meeting asks before every tool', { conversationId, error });
    return 'ask';
  }
}

/**
 * When those who take part ask the person: as it was chosen for the meeting, or for the chat it began in. Who is only
 * asked for an opinion looks around freely, and asks in that chat before everything else.
 */
export async function levelOfMeeting({ id, mode, origin }: Pick<MeetingRecord, 'id'> & Partial<Pick<MeetingRecord, 'mode' | 'origin'>>): Promise<ApprovalLevel> {
  const level = await chosenIn(id) ?? await chosenIn(origin?.conversationId) ?? 'never';
  return mode === 'consult' ? stricterLevel('looks', level) : level;
}
