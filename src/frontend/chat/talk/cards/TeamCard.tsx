'use client';

import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamView } from '@/shared/types/ultrateam';
import { useChatActions, useChatStore } from '../../store/react';
import type { TalkTarget } from '../types';
import { LineCard, Mark, Working } from './Card';
import { useLive } from './live';
import { WorkButtons, type WorkAction } from './WorkButtons';
import styles from './Cards.module.css';

const states = {
  working: 'chat.card.working',
  paused: 'chat.card.paused',
  finished: 'chat.card.finished',
  stopped: 'chat.card.stopped',
  failed: 'chat.card.failed',
} as const satisfies Record<UltrateamView['status'], string>;

const memberStates = {
  working: 'chat.card.working',
  waiting: 'chat.card.waits',
  done: 'chat.card.finished',
  stopped: 'chat.card.stopped',
  failed: 'chat.card.failed',
  retired: 'chat.card.left',
} as const satisfies Record<UltrateamView['members'][number]['state'], string>;

/** A team of AIs that works for this chat. */
export function TeamCard({ id, chatId, teamId, onShow }: {
  id: string;
  chatId: string;
  teamId: string;
  onShow: (target: TalkTarget) => void;
}) {
  const { t } = useI18n();
  const { teams, actOnTeam } = useChatActions();
  const runId = useChatStore(state => state.chats.get(chatId)?.run?.id);
  const { value: known, readAgain } = useLive(
    () => teams(chatId),
    all => all.some(team => team.teamId === teamId && team.status === 'working'),
    runId,
  );
  const team = known?.find(other => other.teamId === teamId);
  if (!team) return null;
  const act = (action: 'pause' | 'resume' | 'stop') => async () => {
    await actOnTeam(teamId, { action });
    await readAgain();
  };
  const actions: WorkAction[] = [
    ...(team.status === 'working' ? [{ name: 'chat.card.pause' as const, run: act('pause') }] : []),
    ...(team.status === 'paused' ? [{ name: 'chat.card.goOn' as const, run: act('resume') }] : []),
    ...(team.status === 'working' || team.status === 'paused'
      ? [{ name: 'chat.card.stop' as const, run: act('stop') }]
      : []),
    { name: 'chat.card.showAll', run: () => onShow({ kind: 'team', teamId }) },
  ];
  const done = team.tasks.filter(({ column }) => column === 'done').length;
  return (
    <LineCard
      id={id}
      mark={team.status === 'working' ? <Working /> : <Mark icon={GroupsOutlined} />}
      words={t('chat.card.team', { goal: team.title ?? team.goal })}
      side={[
        t(states[team.status]),
        ...(team.tasks.length ? [t('chat.card.tasksDone', { done, count: team.tasks.length })] : []),
      ].join(' · ')}
    >
      <ul className={styles.list}>
        {team.members.map(({ name, state, lastError }) => (
          <li key={name} className={styles.row}>
            <span dir="auto">{state === 'failed' && lastError ? `${name}: ${lastError}` : name}</span>
            <span className={styles.side}>{t(memberStates[state])}</span>
          </li>
        ))}
      </ul>
      <WorkButtons actions={actions} />
    </LineCard>
  );
}
