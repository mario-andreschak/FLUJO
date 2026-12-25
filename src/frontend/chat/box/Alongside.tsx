'use client';

import { shortGoalText, chatGoalStateText } from '@/frontend/components/Chat/chatGoalText';
import { CutText, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatWork } from '../store/react';
import styles from './Above.module.css';

export type AlongsidePart = 'goal' | 'team' | 'workflow';

interface AlongsideProps {
  chatId: string;
  /** Opens the details of a part. Without it the line only tells. */
  onOpen?: (part: AlongsidePart) => void;
}

const isLive = ({ status }: { status: string }) => status === 'working' || status === 'running' || status === 'paused';

/** One line for everything that goes on in the chat beyond its talk. */
export function Alongside({ chatId, onOpen }: AlongsideProps) {
  const { t, tp } = useI18n();
  const goal = useChatWork(chatId, 'goal');
  const team = useChatWork(chatId, 'teams')?.find(isLive);
  const workflows = useChatWork(chatId, 'workflows')?.filter(isLive) ?? [];
  const parts: Array<{ part: AlongsidePart; text: string }> = [];
  if (goal && goal.state !== 'achieved') {
    parts.push({
      part: 'goal',
      text: goal.state === 'active' && goal.rounds > 0
        ? t('chat.box.goal', { goal: shortGoalText(goal.text), round: goal.rounds })
        : t('chat.box.goalState', { goal: shortGoalText(goal.text), state: chatGoalStateText(goal, t) }),
    });
  }
  if (team) {
    const members = team.members.filter(member => member.state !== 'retired').length;
    const done = team.tasks.filter(task => task.column === 'done').length;
    parts.push({
      part: 'team',
      text: team.tasks.length
        ? t('chat.box.teamWithTasks', { members, done, total: team.tasks.length })
        : t('chat.box.team', { members }),
    });
  }
  if (workflows.length) {
    const helpers = workflows.reduce((sum, run) => sum + run.helperCount, 0);
    parts.push({ part: 'workflow', text: tp('chat.box.workflow', helpers) });
  }
  if (!parts.length) return null;
  return (
    <div className={styles.alongside} role="group" aria-label={t('chat.box.alongside')}>
      {parts.map(({ part, text }) => onOpen
        ? <QuietButton key={part} className={styles.part} onClick={() => onOpen(part)}><CutText variant="inherit">{text}</CutText></QuietButton>
        : <CutText key={part} variant="inherit" className={styles.part}>{text}</CutText>)}
    </div>
  );
}
