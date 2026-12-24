'use client';

import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import { helpersByPhase } from '@/frontend/components/Chat/WorkflowDock';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { WorkflowHelperState, WorkflowRunView } from '@/shared/types/workflow';
import { useChatActions, useChatStore } from '../../store/react';
import { textOf } from '../messageContent';
import type { TalkStep, TalkTarget } from '../types';
import { LineCard, Mark, Working } from './Card';
import { useLive } from './live';
import { WorkButtons, type WorkAction } from './WorkButtons';
import styles from './Cards.module.css';

const states = {
  running: 'chat.card.working',
  paused: 'chat.card.paused',
  completed: 'chat.card.finished',
  failed: 'chat.card.failed',
  stopped: 'chat.card.stopped',
} as const satisfies Record<WorkflowRunView['status'], string>;

const helperStates = {
  waiting: 'chat.card.waits',
  running: 'chat.card.working',
  completed: 'chat.card.finished',
  failed: 'chat.card.failed',
  cancelled: 'chat.card.stopped',
} as const satisfies Record<WorkflowHelperState, string>;

function isAlive({ status }: WorkflowRunView): boolean {
  return status === 'running' || status === 'paused';
}

/** The run this step started: its result names it, and until there is one it is the first that began after the call. */
function runOf(step: TalkStep, runs: readonly WorkflowRunView[]): WorkflowRunView | undefined {
  const id = step.result && /"runId"\s*:\s*"([^"]+)"/.exec(textOf(step.result))?.[1];
  if (id) return runs.find(({ runId }) => runId === id);
  if (step.state !== 'working') return undefined;
  return runs.filter(({ createdAt }) => createdAt >= step.startedAt).sort((a, b) => a.createdAt - b.createdAt)[0];
}

/** A workflow with many helpers: how far it is, its phases on demand, and the buttons to steer it. */
export function WorkflowCard({ id, chatId, step, onShow }: {
  id: string;
  chatId: string;
  step: TalkStep;
  onShow: (target: TalkTarget) => void;
}) {
  const { t } = useI18n();
  const { workflows, actOnWorkflow } = useChatActions();
  const runId = useChatStore(state => state.chats.get(chatId)?.run?.id);
  const { value: runs = [], readAgain } = useLive(
    () => workflows(chatId),
    known => step.state === 'working' || known.some(isAlive),
    `${runId} ${step.state}`,
  );
  const run = runOf(step, runs);
  if (!run) return null;
  const act = (action: 'pause' | 'continue' | 'stop') => async () => {
    await actOnWorkflow(chatId, run.runId, action);
    await readAgain();
  };
  const actions: WorkAction[] = [
    ...(run.status === 'running' ? [{ name: 'chat.card.pause' as const, run: act('pause') }] : []),
    ...(run.status === 'paused' ? [{ name: 'chat.card.goOn' as const, run: act('continue') }] : []),
    ...(isAlive(run) ? [{ name: 'chat.card.stop' as const, run: act('stop') }] : []),
    { name: 'chat.card.showAll', run: () => onShow({ kind: 'workflow', runId: run.runId }) },
  ];
  const done = run.helpers.filter(({ state }) => state === 'completed').length;
  return (
    <LineCard
      id={id}
      mark={run.status === 'running' ? <Working /> : <Mark icon={AccountTreeOutlined} />}
      words={t('chat.card.workflow', { name: run.name })}
      side={[t(states[run.status]), t('chat.card.helpersDone', { done, count: run.helperCount })].join(' · ')}
    >
      {run.status !== 'running' && run.pauseReason && <p className={styles.small}>{run.pauseReason}</p>}
      {run.error && <p className={styles.problem}>{run.error}</p>}
      {run.saveProblem && <p className={styles.problem}>{t(`storage.notSaved.${run.saveProblem}`)}</p>}
      {helpersByPhase(run).map(({ phase, helpers }) => (
        <div key={phase}>
          {phase && <p className={styles.group}>{phase}</p>}
          <ul className={styles.list}>
            {helpers.map(helper => (
              <li key={helper.position} className={styles.row}>
                <span dir="auto">{helper.label ?? t('chat.card.helperNumber', { number: helper.position })}</span>
                <span className={styles.side}>{t(helperStates[helper.state])}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <WorkButtons actions={actions} />
    </LineCard>
  );
}
