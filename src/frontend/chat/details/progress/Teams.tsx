'use client';

import { useCallback } from 'react';
import { QuietButton } from '@/frontend/components/ui';
import { readChatTeams } from '@/frontend/components/Ultrateam/api';
import { canGoOn, isTeamLive, tasksDoneText, teamStatusText } from '@/frontend/components/Ultrateam/teamText';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { Buttons, Card, LongList, Section, Took, Trouble, Waiting, type MarkState } from '../pieces';
import { useChatActions } from '../../store/react';
import { useDetails } from '../place';
import { useDoing } from '../useDoing';
import { hasNothing, useChangesOf, useServerCopy, type ServerCopy } from '../useServerCopy';

const stateOf: Record<UltrateamView['status'], MarkState> = {
  working: 'working', paused: 'paused', finished: 'done', stopped: 'stopped', failed: 'failed',
};

function Team({ chatId, team, onChanged }: { chatId: string; team: UltrateamView; onChanged: () => void }) {
  const { t, tp } = useI18n();
  const { openItem } = useDetails();
  const { actOnTeam } = useChatActions();
  const { isBusy, problem, start } = useDoing();
  const isLive = isTeamLive(team);
  const working = team.members.filter(member => member.state === 'working').length;
  const failed = team.members.filter(member => member.state === 'failed');
  const act = (action: 'pause' | 'resume' | 'stop') => void start(() => actOnTeam(chatId, team.teamId, { action })).then(onChanged);
  const facts = [
    teamStatusText(team, t),
    isLive && working > 0 && tp('chat.details.team.working', working),
    tasksDoneText(team, t),
    ...failed.map(({ name }) => t('chat.details.team.memberFailed', { name })),
  ];
  return (
    <li>
      <Card
        state={team.waitingCalls?.length ? 'needs-you' : stateOf[team.status]}
        title={team.title ?? team.goal}
        detail={facts.filter(Boolean).join(' · ')}
        side={<Took from={team.createdAt} to={isLive ? undefined : team.finishedAt ?? team.createdAt} />}
        onOpen={() => openItem({ kind: 'team', id: team.teamId, title: team.title ?? t('chat.details.team.title') })}
      >
        {(isLive || canGoOn(team)) && (
          <Buttons>
            {canGoOn(team)
              ? <QuietButton size="small" disabled={isBusy} onClick={() => act('resume')}>{t('chat.card.goOn')}</QuietButton>
              : <QuietButton size="small" disabled={isBusy} onClick={() => act('pause')}>{t('chat.card.pause')}</QuietButton>}
            {isLive && <QuietButton size="small" disabled={isBusy} onClick={() => act('stop')}>{t('chat.card.stop')}</QuietButton>}
          </Buttons>
        )}
        {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
      </Card>
    </li>
  );
}

export function useTeams(chatId: string) {
  const read = useCallback(() => readChatTeams(chatId), [chatId]);
  return useServerCopy(read, useChangesOf(chatId, 'team'));
}

/** The AI teams of this chat. One line each; a press shows members, board and messages. */
export function Teams({ chatId, copy }: { chatId: string; copy: ServerCopy<UltrateamView[]> }) {
  const { t } = useI18n();
  if (hasNothing(copy)) return null;
  return (
    <Section title={t('chat.details.team.title')} section="team">
      <Waiting copy={copy} />
      <LongList items={copy.value ?? []} render={team => <Team key={team.teamId} chatId={chatId} team={team} onChanged={copy.reload} />} />
    </Section>
  );
}
