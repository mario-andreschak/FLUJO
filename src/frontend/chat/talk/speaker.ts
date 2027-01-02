import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { WriterOfTurn } from '@/shared/types/chatPage';
import { ownStepName } from '@/utils/shared/stepNames';
import type { TalkPart, TalkTurn } from './types';

/** Who speaks when it is neither the person nor the AI that answers here. */
export function speakerOf(
  { agentMessage, triggerEvent, goalTurn, flujoNotice }: FlujoChatMessage,
  { t, formatList }: Pick<I18nContextValue, 't' | 'formatList'>,
): string | undefined {
  if (agentMessage?.kind === 'voice' || agentMessage?.kind === 'opinion') return agentMessage.senderName;
  if (agentMessage?.kind === 'asked') return t('chat.messages.youAsked', { names: formatList(agentMessage.asked ?? []) });
  if (agentMessage) {
    const sender = agentMessage.senderName ?? t('chat.messages.agent');
    const { kind, toFamily, mentioned } = agentMessage;
    if (kind === 'completion') return t('chat.messages.agentCompletion', { sender });
    if (toFamily) return t(mentioned ? 'chat.messages.agentMessageToAllWithMention' : 'chat.messages.agentMessageToAll', { sender });
    return t(mentioned ? 'chat.messages.agentMessageWithMention' : 'chat.messages.agentMessage', { sender });
  }
  if (triggerEvent) {
    return t('chat.messages.triggerEvent', { server: triggerEvent.executionName ?? triggerEvent.serverName });
  }
  if (goalTurn) return t('chat.messages.goalTurn', { round: goalTurn.round });
  return flujoNotice && t('chat.messages.flujoNotice');
}

export const nameOfStep = (by: WriterOfTurn | undefined, step: string): string => ownStepName(by?.steps?.[step]);

/** Who writes this message, as it was called then: the step of the agent, else the agent or the AI. */
export function nameOfWriter(by: WriterOfTurn | undefined, { processNodeId = '', stepName }: FlujoChatMessage): string | undefined {
  return nameOfStep(by, processNodeId) || by?.name || ownStepName(stepName) || undefined;
}

const namesIn = (parts: readonly TalkPart[]) => parts.flatMap(part => part.kind === 'text' && part.by ? [{ id: part.id, name: part.by }] : []);

/** The names above the texts, by their ids. A name stands only where somebody else goes on. */
export function namesAbove(parts: readonly TalkPart[], spokeBefore: string | undefined): ReadonlyMap<string, string> {
  const names = namesIn(parts);
  return new Map(names.flatMap(({ id, name }, index) =>
    name === (index > 0 ? names[index - 1].name : spokeBefore) ? [] : [[id, name] as const]));
}

/** Who spoke last before each turn. Where older messages are missing, nothing says that it was somebody else. */
export function spokeBeforeEach(turns: readonly TalkTurn[]): Array<string | undefined> {
  let last: string | undefined;
  return turns.map(({ parts, gapBefore }) => {
    const names = namesIn(parts);
    const before = gapBefore ? names[0]?.name : last;
    last = names.at(-1)?.name ?? before;
    return before;
  });
}
