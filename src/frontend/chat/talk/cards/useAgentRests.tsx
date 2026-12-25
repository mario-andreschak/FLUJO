'use client';

import { MainButton } from '@/frontend/components/ui';
import type { AgentState } from '@/frontend/chat/api';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { TranslationKey } from '@/frontend/i18n';
import { useChatActions, useChatStore } from '../../store/react';
import { useDoing } from '../useDoing';
import { AskCard } from './Card';

const RESTS: Partial<Record<AgentState, { says: TranslationKey; button: TranslationKey }>> = {
  disabled: { says: 'chat.agentOff', button: 'agentPage.turnOn' },
  sleeping: { says: 'chat.agentPaused', button: 'agentPage.turnOn' },
  error: { says: 'chat.agentFailed', button: 'agentPage.stuck.repair' },
};

/** The agent with memory of this chat does not work now: messages to it wait until somebody turns it on. */
export function useAgentRests(chatId: string) {
  const { t } = useI18n();
  const { stateOfAgent, wakeAgent } = useChatActions();
  const agent = useChatStore(state => {
    const answerer = state.chats.get(chatId)?.setup?.answerer;
    return answerer?.kind === 'memory' ? answerer : undefined;
  });
  const id = agent?.id ?? null;
  const { value: state, readAgain } = useReading(id && `state of ${id}`, () => stateOfAgent(id!), ['personas']);
  const { isBusy, problem, run } = useDoing();

  const rests = agent && state && RESTS[state];
  if (!rests) return undefined;
  const wake = () => run(async () => {
    await wakeAgent(agent.id, state);
    await readAgain();
  });
  return (
    <AskCard
      tone={state === 'error' ? 'failed' : 'plain'}
      title={t(rests.says, { name: agent.name })}
      problem={problem}
      buttons={<MainButton disabled={isBusy} onClick={() => void wake()}>{t(rests.button)}</MainButton>}
    />
  );
}
