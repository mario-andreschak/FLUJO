// What the person said themselves, and not what their agent read somewhere.
import { userText } from '@/backend/execution/flow/compaction/standingInstructions';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { isFromPerson } from '@/shared/utils/talkTurns';

import { getPersonaActivity } from './store';

const LETTERS = '[\\p{L}\\p{M}\\p{N}]';

/** The whole sentences in which these words stand one after the other, so that no "not" before them is lost. */
export function sentencesWith(words: string, text: string): string | undefined {
  const said = text.normalize('NFC');
  const wanted = words.normalize('NFC').match(new RegExp(`${LETTERS}+`, 'gu'));
  if (!wanted) return undefined;
  const found = new RegExp(`(?<!${LETTERS})${wanted.join('[^\\p{L}\\p{M}\\p{N}]+')}(?!${LETTERS})`, 'iu').exec(said);
  if (!found) return undefined;
  const end = found.index + found[0].length;
  const sentences = [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(said)];
  const from = sentences.findLast(({ index }) => index <= found.index)!.index;
  const last = sentences.find(({ index, segment }) => index + segment.length >= end)!;
  const leadIn = /^[^:：]*(?::\s+|：\s*)/u.exec(said.slice(from, found.index))?.[0].length ?? 0;
  return said.slice(from + leadIn, last.index + last.segment.length).trim();
}

/** The texts of the person that this work is about: what they wrote in the chat, or the message of their automation. */
async function textsOfPerson(personaId: string, activityId: string, conversationId?: string): Promise<string[]> {
  const { kind, sourceId } = (await getPersonaActivity(personaId, activityId))?.source ?? {};
  if ((kind === 'schedule' || kind === 'trigger') && sourceId) {
    const { getSchedulerService } = await import('@/backend/services/scheduler');
    const automation = await getSchedulerService().get(sourceId.split(':')[0]);
    return automation ? [automation.prompt] : [];
  }
  if (kind !== 'chat' || !conversationId) return [];
  const [chat, index] = await Promise.all([loadConversationStateReadOnly(conversationId), openConversationIndex()]);
  const texts = (chat?.messages ?? []).filter(isFromPerson)
    .map((message) => message.written ?? userText(message))
    .filter((text) => !text.startsWith(COMPACTION_SUMMARY_MARKER));
  // An automation began this chat with its message and what it read. Only the newest message is surely the person's.
  return index.get(conversationId)?.plannedExecutionId ? texts.slice(-1) : texts.reverse();
}

/** What the person wrote where these words stand. Nothing when they never wrote them. */
export async function saidByPerson(
  words: string, { personaId, activityId, conversationId }: { personaId: string; activityId: string; conversationId?: string },
): Promise<string | undefined> {
  const texts = await textsOfPerson(personaId, activityId, conversationId);
  for (const text of texts) {
    const said = sentencesWith(words, text);
    if (said) return said;
  }
  return undefined;
}
