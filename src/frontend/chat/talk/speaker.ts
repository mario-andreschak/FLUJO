import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';

/** Who speaks when it is neither the person nor the AI that answers here. */
export function speakerOf(
  { agentMessage, triggerEvent, goalTurn, flujoNotice }: FlujoChatMessage,
  t: I18nContextValue['t'],
): string | undefined {
  if (agentMessage?.kind === 'voice') return agentMessage.senderName;
  if (agentMessage) {
    const sender = agentMessage.senderName ?? t('chat.messages.agent');
    return t(agentMessage.kind === 'completion' ? 'chat.messages.agentCompletion' : 'chat.messages.agentMessage', { sender });
  }
  if (triggerEvent) {
    return t('chat.messages.triggerEvent', { server: triggerEvent.executionName ?? triggerEvent.serverName });
  }
  if (goalTurn) return t('chat.messages.goalTurn', { round: goalTurn.round });
  return flujoNotice && t('chat.messages.flujoNotice');
}
