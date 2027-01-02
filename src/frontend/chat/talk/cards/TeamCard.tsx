'use client';

import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import { memberState, tasksDoneText, teamStatusText } from '@/frontend/components/Ultrateam/teamText';
import { Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions, useChatWork } from '../../store/react';
import { steerTeam } from '../../store/steering';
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
  const store = useChatActions();
  const team = useChatWork(chatId, 'teams')?.find(other => other.teamId === teamId);
  if (!team) return null;
  const actions: WorkAction[] = [
    ...steerTeam(store, chatId, team),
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
