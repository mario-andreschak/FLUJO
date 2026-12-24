'use client';

import { useCallback, useEffect, useState } from 'react';
import { MainButton } from '@/frontend/components/ui';
import type { AgentState } from '@/frontend/chat/api';
import { useI18n } from '@/frontend/contexts/I18nContext';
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
  const news = useChatStore(state => state.rows.get(chatId)?.updatedAt);
  const [state, setState] = useState<AgentState>();
  const { isBusy, problem, run } = useDoing();
  const id = agent?.id;

  const look = useCallback(async () => {
    if (id !== undefined) setState(await stateOfAgent(id));
  }, [id, stateOfAgent]);
  useEffect(() => {
    const lookAgain = () => { look().catch(() => undefined); };
    lookAgain();
    window.addEventListener('focus', lookAgain);
    return () => window.removeEventListener('focus', lookAgain);
  }, [look, news]);

  const rests = agent && state && RESTS[state];
  if (!rests) return undefined;
  const wake = () => run(async () => {
    await wakeAgent(agent.id, state);
    await look();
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
