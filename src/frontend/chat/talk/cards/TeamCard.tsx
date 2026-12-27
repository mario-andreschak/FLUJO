'use client';

import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import { canGoOn, isTeamLive, memberState, tasksDoneText, teamStatusText } from '@/frontend/components/Ultrateam/teamText';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions, useChatWork } from '../../store/react';
import type { TalkTarget } from '../types';
import { LineCard, Mark, Working } from './Card';
import { WorkButtons, type WorkAction } from './WorkButtons';
import styles from './Cards.module.css';

/** A team of AIs that works for this chat. */
export function TeamCard({ id, chatId, teamId, onShow }: {
  id: string;
  chatId: string;
  teamId: string;
  onShow: (target: TalkTarget) => void;
}) {
  const { t } = useI18n();
  const { actOnTeam } = useChatActions();
  const team = useChatWork(chatId, 'teams')?.find(other => other.teamId === teamId);
  if (!team) return null;
  const act = (action: 'pause' | 'resume' | 'stop') => () => actOnTeam(chatId, teamId, { action });
  const actions: WorkAction[] = [
    ...(team.status === 'working' ? [{ name: 'chat.card.pause' as const, run: act('pause') }] : []),
    ...(canGoOn(team) ? [{ name: 'chat.card.goOn' as const, run: act('resume') }] : []),
    ...(isTeamLive(team) ? [{ name: 'chat.card.stop' as const, run: act('stop') }] : []),
    { name: 'chat.card.showAll', run: () => onShow({ kind: 'team', teamId }) },
  ];
  return (
    <LineCard
      id={id}
      mark={team.status === 'working' ? <Working /> : <Mark icon={GroupsOutlined} />}
      words={t('chat.card.team', { goal: team.title ?? team.goal })}
      side={[teamStatusText(team, t), tasksDoneText(team, t)].filter(Boolean).join(' · ')}
    >
      <ul className={styles.list}>
        {team.members.map(({ name, state, lastError }) => (
          <li key={name} className={styles.row}>
            <div dir="auto">{state === 'failed' && lastError ? <Reason says={name} fold={t('chat.page.errorDetails')}>{lastError}</Reason> : name}</div>
            <span className={styles.side}>{t(`ultrateam.member.${memberState(team, { state })}`)}</span>
          </li>
        ))}
      </ul>
      <WorkButtons actions={actions} />
    </LineCard>
  );
}
