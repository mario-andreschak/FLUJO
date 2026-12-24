import type { StatusState } from '@/frontend/components/ui';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import {
  agoText,
  dayAndTime,
  reasonOf,
  sentence,
  unknownProblemOf,
  waitsForText,
  type AutomationNames,
  type Fix,
  type Words,
} from '@/frontend/utils/automationText';
import type { AutomationReason, RunRecord } from '@/shared/types/plannedExecution';

export interface Shown {
  /** Missing for what is neither good nor bad, such as the next start. */
  state?: StatusState;
  text: string;
  /** The second line: why, or how it went last time. */
  detail?: string;
  fix?: Fix;
  /** What a program said. The page shows it only behind "Details". */
  technical?: string;
}

/** How one run ended. */
export function runState(record: RunRecord, words: Words, names: AutomationNames): Shown {
  const { t } = words;
  const reason = record.reason && reasonOf(record.reason, words, names);
  const facts = { detail: reason?.text, fix: reason?.fix, technical: record.error };
  switch (record.status) {
    case 'completed': return { state: 'done', text: t('automations.run.done') };
    case 'capped': return { state: 'done', text: t('automations.run.capped'), detail: t(`automations.run.capped.${record.cappedReason ?? 'maxTurns'}`) };
    case 'needs_approval': return { ...facts, state: 'needs-you', text: t('automations.state.needsYou'), detail: t('automations.state.asksFirst') };
    case 'skipped': return { ...facts, text: t('automations.run.skipped'), detail: facts.detail ?? record.error };
    case 'error': return record.interrupted
      ? { state: 'failed', text: t('automations.run.interrupted'), detail: t('automations.run.interrupted.why') }
      : { ...facts, state: 'failed', text: t('automations.run.failed'), detail: facts.detail ?? t('automations.run.noReason') };
  }
}

const LAST = { completed: 'lastDone', capped: 'lastCapped', skipped: 'lastSkipped', error: 'lastFailed', needs_approval: 'lastFailed' } as const;

/** Problems of one start. The automation itself still waits for the next one. */
const GOES_ON: ReadonlySet<AutomationReason['kind']> = new Set(['events-lost', 'gave-up', 'condition-not-met', 'condition-unanswered', 'condition-limit', 'not-saved']);

/** What the list says about an automation: what it does now, and how it went last time. */
export function automationState(
  { execution, status, lastRun, missing }: PlannedExecutionListEntry,
  now: number,
  words: Words,
  names: AutomationNames,
): Shown {
  const { t, tp } = words;
  const { trigger } = execution;
  const last = lastRun
    ? t('automations.state.last', { result: t(`automations.state.${LAST[lastRun.status]}`), ago: agoText(lastRun.finishedAt ?? lastRun.firedAt, now, words) })
    : undefined;
  const waiting = status.waitingStarts ? tp('automations.state.starts', status.waitingStarts) : undefined;
  if (status.running) {
    const since = status.runningSince && sentence(agoText(status.runningSince, now, words));
    return { state: 'working', text: t('automations.state.working'), detail: [since, waiting].filter(Boolean).join(' · ') || undefined };
  }
  if (missing) return {
    state: 'failed',
    text: t('automations.state.cannotStart'),
    detail: t(missing === 'agent' ? 'automations.reason.agentDeleted' : 'automations.reason.appDeleted'),
    fix: { label: t(missing === 'agent' ? 'automations.fix.agent' : 'automations.fix.otherApp') },
  };
  if (!execution.enabled) return { text: t('automations.state.off'), detail: last };
  if (status.startProblem?.kind === 'reconnecting') return { text: t('automations.reason.reconnecting'), detail: last };
  if (status.lastTriggerError) {
    const { text, fix } = status.startProblem ? reasonOf(status.startProblem, words, names) : unknownProblemOf(trigger, words, names);
    if (status.startProblem && GOES_ON.has(status.startProblem.kind)) return { state: 'failed', text, detail: last, fix, technical: status.lastTriggerError };
    return { state: 'failed', text: t('automations.state.cannotStart'), detail: text, fix, technical: status.lastTriggerError };
  }
  if (lastRun?.status === 'needs_approval') return runState(lastRun, words, names);
  if (lastRun?.status === 'error') {
    const ago = agoText(lastRun.finishedAt ?? lastRun.firedAt, now, words);
    return {
      ...runState(lastRun, words, names),
      text: sentence(t(lastRun.interrupted ? 'automations.state.stoppedAgo' : 'automations.state.failedAgo', { ago })),
    };
  }
  if (status.notArmedReason === 'paused') return { state: 'paused', text: t('automations.state.paused'), detail: last };
  if (status.blockedByExclusive) return { text: t('automations.state.waitsInLine'), detail: last };
  if (waiting) return { text: waiting, detail: last };
  if (status.nextRun) return { text: t('automations.state.next', { when: dayAndTime(status.nextRun, now, words) }), detail: last };
  return { text: waitsForText(trigger, words, names) ?? t('automations.state.noNext'), detail: last };
}
