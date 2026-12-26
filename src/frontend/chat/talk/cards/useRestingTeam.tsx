'use client';

import { QuietButton } from '@/frontend/components/ui';
import { canGoOn, tasksDoneText, teamStatusText } from '@/frontend/components/Ultrateam/teamText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatTimeOf } from '@/shared/types/chatPage';
import { useChatActions, useChatStore, useChatWork } from '../../store/react';
import type { TalkTarget } from '../types';
import { useDoing } from '../useDoing';
import { AskCard } from './Card';

/** The last word about a team that was paused or stopped: how far it is, and that it can go on. */
export function useRestingTeam(chatId: string, onShow: (target: TalkTarget) => void) {
  const { t } = useI18n();
  const { actOnTeam } = useChatActions();
  const { isBusy, problem, run } = useDoing();
  const team = useChatWork(chatId, 'teams')?.at(-1);
  const wentOnWithout = useChatStore(state => {
    const row = state.rows.get(chatId);
    return Boolean(row?.run) || (team?.finishedAt !== undefined && row !== undefined && chatTimeOf(row) > team.finishedAt);
  });
  if (!team || !canGoOn(team) || wentOnWithout) return undefined;
  const goOn = () => run(() => actOnTeam(chatId, team.teamId, { action: 'resume' }));
  return (
    <AskCard
      tone="quiet"
      title={t('chat.card.teamRests', { state: teamStatusText(team, t), tasks: tasksDoneText(team, t) ?? '' })}
      problem={problem}
      buttons={(
        <>
          <QuietButton disabled={isBusy} onClick={() => void goOn()}>{t('chat.card.goOn')}</QuietButton>
          <QuietButton onClick={() => onShow({ kind: 'team', teamId: team.teamId })}>{t('chat.card.showAll')}</QuietButton>
        </>
      )}
    />
  );
}
