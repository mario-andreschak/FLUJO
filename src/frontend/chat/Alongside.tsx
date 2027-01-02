'use client';

import { useId } from 'react';
import sumBy from 'lodash/sumBy';
import uniq from 'lodash/uniq';
import { chatGoalStateText, shortGoalText } from '@/frontend/components/Chat/chatGoalText';
import { isTeamLive } from '@/frontend/components/Ultrateam/teamText';
import { CutText, QuietButton, Toolbar } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Trouble } from './details/pieces';
import { useDetails, type ProgressSection } from './details/place';
import { TodoList, useTodos } from './details/progress/Todos';
import { useDoing } from './details/useDoing';
import { useChatActions, useChatStore, useChatWork } from './store/react';
import { isWorkflowLive, steerGoal, steerTeam, steerWorkflow, type Steer } from './store/steering';
import styles from './Alongside.module.css';

/** The list stands open above the box, also after a reload, until the person closes it. */
const TODOS = 'todos-above-the-box';

interface Part {
  section: ProgressSection;
  text: string;
  steers: Steer[];
}

/** One line above the box for what goes on beside the talk: the to-do list, the goal, the team and the workflows. */
export function Alongside({ chatId }: { chatId: string }) {
  const { t, formatNumber } = useI18n();
  const store = useChatActions();
  const { open: openDetails } = useDetails();
  const { isBusy, problem, start } = useDoing();
  const listId = useId();
  const goal = useChatWork(chatId, 'goal');
  const team = useChatWork(chatId, 'teams')?.find(isTeamLive);
  const workflows = useChatWork(chatId, 'workflows')?.filter(isWorkflowLive) ?? [];
  const { todos, counted } = useTodos(chatId);
  const isListOpen = useChatStore(({ unfolded }) => unfolded.get(chatId)?.has(TODOS) ?? false) && todos.length > 0;
  const next = todos.find(({ status }) => status === 'in_progress') ?? todos.find(({ status }) => status === 'pending');
  const withPause = (text: string, isPaused: boolean) => (isPaused ? `${text} · ${t('chat.card.paused')}` : text);
  const parts: Part[] = [];
  if (goal && goal.state !== 'achieved') {
    parts.push({
      section: 'goal',
      text: goal.state === 'active' && goal.rounds > 0
        ? t('chat.box.goal', { goal: shortGoalText(goal.text), round: goal.rounds })
        : t('chat.box.goalState', { goal: shortGoalText(goal.text), state: chatGoalStateText(goal, t) }),
      steers: steerGoal(store, chatId, goal),
    });
  }
  if (team) {
    const members = team.members.filter(member => member.state !== 'retired').length;
    const done = team.tasks.filter(task => task.column === 'done').length;
    parts.push({
      section: 'team',
      text: withPause(team.tasks.length
        ? t('chat.box.teamWithTasks', { members, done, total: team.tasks.length })
        : t('chat.box.team', { members }), team.status === 'paused'),
      steers: steerTeam(store, chatId, team),
    });
  }
  if (workflows.length) {
    const progress = t('chat.todo.progress', {
      done: formatNumber(sumBy(workflows, ({ helpers }) => helpers.filter(({ state }) => state === 'completed').length)),
      total: formatNumber(sumBy(workflows, 'helperCount')),
    });
    parts.push({
      section: 'workflows',
      text: withPause(`${uniq(workflows.map(({ name }) => name)).join(', ')} · ${progress}`, workflows.every(({ status }) => status === 'paused')),
      steers: workflows.length === 1 ? steerWorkflow(store, chatId, workflows[0]) : [],
    });
  }
  if (!parts.length && !next && !isListOpen) return null;
  return (
    <>
      {isListOpen && <div id={listId} className={styles.list}><TodoList chatId={chatId} /></div>}
      <Toolbar className={styles.alongside} label={t('chat.box.alongside')}>
        {(next || isListOpen) && (
          <div className={styles.part}>
            <QuietButton
              className={styles.says}
              aria-expanded={isListOpen}
              aria-controls={isListOpen ? listId : undefined}
              onClick={() => store.unfold(chatId, TODOS, !isListOpen)}
            >
              <CutText variant="inherit">{next ? t('chat.box.todo', { ...counted, what: next.content }) : t('chat.todo.progress', counted)}</CutText>
            </QuietButton>
          </div>
        )}
        {parts.map(({ section, text, steers }) => (
          <div key={section} className={styles.part} data-section={section} role="group" aria-label={text}>
            <QuietButton className={styles.says} onClick={() => openDetails({ part: 'progress', section })}>
              <CutText variant="inherit">{text}</CutText>
            </QuietButton>
            {steers.map(({ name, run }, place) => (
              <QuietButton key={place} changes className={styles.steer} aria-disabled={isBusy} onClick={() => { if (!isBusy) void start(run); }}>{t(name)}</QuietButton>
            ))}
          </div>
        ))}
      </Toolbar>
      {problem && <Trouble says={t('chat.details.notDone')} detail={problem} />}
    </>
  );
}
