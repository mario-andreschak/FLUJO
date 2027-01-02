'use client';

import { memo, useState } from 'react';
import isEqual from 'lodash/isEqual';
import Link from 'next/link';
import { Typography } from '@mui/material';
import StarRounded from '@mui/icons-material/StarRounded';
import AllowanceLine from '@/frontend/components/shared/AllowanceLine';
import { CutText, Face, MoreMenu, SecondButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonaCard } from '@/shared/types/enduringAgent';
import { AgentCardProvider, useAgentFeedback, useThisAgent, type UndoOffer } from '../AgentContext';
import ProblemNote from '../ProblemNote';
import GoalSheet from '../tasks/GoalSheet';
import NewTaskSheet from '../tasks/NewTaskSheet';
import { useTaskActions } from '../tasks/useTaskActions';
import type { LoadedAgent } from '../useAgent';
import { useAgentActions } from '../useAgentActions';
import { Counts, DoneLately, Goals, NeedsYou, Next, Now } from './CardParts';
import styles from './AllAgents.module.css';

export interface AgentCardProps extends Pick<LoadedAgent, 'change'> {
  card: PersonaCard;
  offerUndo: (undo: UndoOffer) => void;
  onDelete: (agent: PersonaCard['persona']) => void;
}

function Content({ card, onDelete }: Pick<AgentCardProps, 'card' | 'onDelete'>) {
  const { t } = useI18n();
  const { persona, hrefTo } = useThisAgent();
  const { start } = useTaskActions();
  const { status, main, more, sheet } = useAgentActions({ onDelete: () => onDelete(persona) });
  const [giving, setGiving] = useState<'task' | 'goal'>();
  const stop = () => setGiving(undefined);
  return (
    <>
      <header className={styles.head}>
        <Face name={persona.name} picture={persona.presentation?.avatarUrl} size={40} />
        <div>
          <h3>
            <Link href={hrefTo({ tab: 'overview' })}><CutText variant="inherit" lines={2}>{persona.name}</CutText></Link>
            {persona.favorite && <StarRounded titleAccess={t('ui.list.starred')} fontSize="inherit" />}
          </h3>
          {card.role && <CutText component="p" variant="body2" color="textSecondary">{card.role}</CutText>}
        </div>
        {status ? <StatusLabel state={status.state} label={t(status.key)} /> : <Typography component="span" variant="body2" color="textSecondary">{t('allAgents.resting')}</Typography>}
      </header>
      {persona.mission && <CutText component="p" lines={2} color="textSecondary">{persona.mission}</CutText>}
      <NeedsYou card={card} />
      <Now card={card} />
      <Next next={card.next} toCome={card.toCome} />
      <Goals goals={card.goals} />
      <DoneLately last={card.last} />
      <footer className={styles.foot}>
        <Counts counts={card.counts} />
        <AllowanceLine entity={{ kind: 'personas', id: persona.id }} />
        <div className={styles.actions}>
          {main}
          <SecondButton onClick={() => setGiving('task')}>{t('allAgents.giveTask')}</SecondButton>
          <MoreMenu
            label={t('agentPage.more', { name: persona.name })}
            items={[{ key: 'goal', label: t('agentPage.goal.give'), onSelect: () => setGiving('goal') }, ...more]}
          />
          {sheet}
        </div>
      </footer>
      <NewTaskSheet isForNow title={t('allAgents.taskFor', { name: persona.name })} open={giving === 'task'} onClose={stop} onAdded={(task) => { stop(); void start(task); }} />
      <GoalSheet title={t('allAgents.goalFor', { name: persona.name })} open={giving === 'goal'} onClose={stop} />
    </>
  );
}

/** One agent with memory at one look. What it asks, needs or does is settled here; everything else is on its page. */
export default memo(function AgentCard({ card, change, offerUndo, onDelete }: AgentCardProps) {
  const { problem, forgetProblem, act } = useAgentFeedback(change, offerUndo);
  return (
    <AgentCardProvider persona={card.persona} state={card.state} change={change} act={act} offerUndo={offerUndo} from="all">
      <article aria-label={card.persona.name} className={styles.card}>
        {problem && <ProblemNote problem={problem} onClose={forgetProblem} />}
        <Content card={card} onDelete={onDelete} />
      </article>
    </AgentCardProvider>
  );
}, isEqual);
