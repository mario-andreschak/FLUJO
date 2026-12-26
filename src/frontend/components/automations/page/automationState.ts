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
import { waitsWords } from '@/frontend/utils/workWords';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import type { AutomationReason, PlannedExecutionStatus, RunRecord } from '@/shared/types/plannedExecution';

export interface Shown {
  /** Missing for what is neither good nor bad, such as the next start. */
  state?: StatusState;
  text: string;
  /** The second line: why, or how it went last time. */
  detail?: string;
  fix?: Fix;
  /** What a program said. The page shows it only behind "What happened". */
  technical?: string;
}

/** A run that had to ask although nobody could answer has a reason: it has ended. */
const waitsForAnswer = ({ status, reason }: RunRecord) => status === 'needs_approval' && !reason;

const isStopped = ({ reason }: RunRecord) => reason?.kind === 'stopped';

/** How one run ended. */
export function runState(record: RunRecord, words: Words, names: AutomationNames): Shown {
  const { t } = words;
  const reason = record.reason && reasonOf(record.reason, words, names);
  const facts = { detail: reason?.text, fix: reason?.fix, technical: record.error };
  if (waitsForAnswer(record)) return {
    state: 'needs-you',
    text: t('automations.state.needsYou'),
    detail: t(record.pausedInDebugger ? 'automations.state.inDebugger' : 'automations.state.asksFirst'),
    fix: { label: t('automations.run.openChat'), href: magicLinkPath({ kind: 'conversation', id: record.conversationId }) },
  };
  switch (record.status) {
    case 'completed': return { state: 'done', text: t('automations.run.done') };
    case 'capped': return { state: 'done', text: t('automations.run.capped'), detail: t(`automations.run.capped.${record.cappedReason ?? 'maxTurns'}`) };
    case 'skipped': return { ...facts, text: t('automations.run.skipped'), detail: facts.detail ?? record.error };
    case 'needs_approval':
    case 'error': if (isStopped(record)) return { text: t('automations.run.stopped'), detail: reason?.text };
      return record.interrupted
      ? { state: 'failed', text: t('automations.run.interrupted'), detail: t('automations.run.interrupted.why') }
      : { ...facts, state: 'failed', text: t('automations.run.failed'), detail: facts.detail ?? t('automations.run.noReason') };
  }
}

const LAST = { completed: 'lastDone', capped: 'lastCapped', skipped: 'lastSkipped', error: 'lastFailed', needs_approval: 'lastFailed' } as const;
const lastWord = (run: RunRecord) => waitsForAnswer(run) ? 'lastAsks' : isStopped(run) ? 'lastStopped' : LAST[run.status];
const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;

const waitsForOther = ({ exclusiveHolderName: name }: PlannedExecutionStatus, { t }: Words) =>
  name ? t('automations.state.waitsFor', { name }) : t('automations.state.waitsInLine');

/** Problems of one start. The automation itself still waits for the next one. */
const GOES_ON: ReadonlySet<AutomationReason['kind']> = new Set(['events-lost', 'gave-up', 'condition-not-met', 'condition-unanswered', 'condition-limit', 'not-saved', 'goes-on', 'tries-again']);

/** What the list says about an automation: what it does now, and how it went last time. */
export function automationState(
  { execution, status, lastRun, now: runs = [], missing, mayNotRun, appProblem }: PlannedExecutionListEntry,
  now: number,
  words: Words,
  names: AutomationNames,
): Shown {
  const { t, tp } = words;
  const { trigger } = execution;
  const last = lastRun
    ? t('automations.state.last', { result: t(`automations.state.${lastWord(lastRun)}`), ago: agoText(lastRun.finishedAt ?? lastRun.firedAt, now, words) })
    : undefined;
  const { waitingStarts, oldestWaitingAt } = status;
  const waiting = !waitingStarts ? undefined
    : oldestWaitingAt ? tp('automations.state.startsSince', waitingStarts, { when: dayAndTime(oldestWaitingAt, now, words) })
      : tp('automations.state.starts', waitingStarts);
  /** Starts in line begin as soon as it may work again, so they count more than how it went last time. */
  const below = waiting ?? last;
  if (status.running) {
    const since = status.runningSince && sentence(t('automations.state.begun', { ago: agoText(status.runningSince, now, words) }));
    const waits = runs.find(run => run.waits && waitsWords(run.waits, words))?.waits;
    return { state: 'working', text: t('automations.state.working'), detail: joined(since, waits && waitsWords(waits, words), waiting) };
  }
  if (status.waitsForExclusive) return { text: waitsForOther(status, words), detail: below };
  if (missing) return {
    state: 'failed',
    text: t('automations.state.cannotStart'),
    detail: joined(t(missing.kind === 'app' ? 'automations.reason.appDeleted' : 'automations.reason.agentDeleted'), waiting),
    fix: { label: t(missing.kind === 'app' ? 'automations.fix.otherApp' : 'automations.fix.agent') },
  };
  const needs = appProblem && reasonOf(appProblem, words, names);
  if (!execution.enabled) return { text: t('automations.state.off'), detail: joined(needs?.text, below), fix: needs?.fix };
  if (mayNotRun) {
    const { who, name } = mayNotRun;
    const why = name ? t(`automations.state.waits.${who}`, { name }) : t(`automations.state.waits.no.${who}`);
    return { state: 'paused', text: t('automations.state.waits'), detail: joined(why, waiting) };
  }
  if (status.startProblem?.kind === 'reconnecting') return { text: t('automations.reason.reconnecting'), detail: below };
  if (status.lastTriggerError) {
    const { text, fix } = status.startProblem ? reasonOf(status.startProblem, words, names) : unknownProblemOf(trigger, words, names);
    if (status.startProblem && GOES_ON.has(status.startProblem.kind)) return { state: 'failed', text, detail: below, fix, technical: status.lastTriggerError };
    return { state: 'failed', text: t('automations.state.cannotStart'), detail: joined(text, waiting), fix, technical: status.lastTriggerError };
  }
  if (lastRun && !isStopped(lastRun) && lastRun.reason?.kind !== 'agent-gone' && (lastRun.status === 'needs_approval' || lastRun.status === 'error')) {
    const run = runState(lastRun, words, names);
    const shown = { ...run, detail: joined(run.detail, waiting) };
    if (waitsForAnswer(lastRun)) return shown;
    const ago = agoText(lastRun.finishedAt ?? lastRun.firedAt, now, words);
    return {
      ...shown,
      text: sentence(t(lastRun.interrupted ? 'automations.state.stoppedAgo' : 'automations.state.failedAgo', { ago })),
    };
  }
  if (status.notArmedReason === 'paused') return { state: 'paused', text: t('automations.state.paused'), detail: below };
  if (status.blockedByExclusive) return { text: waitsForOther(status, words), detail: below };
  if (waiting) return { text: waiting, detail: last };
  const next = status.nextRun ? t('automations.state.next', { when: dayAndTime(status.nextRun, now, words) })
    : waitsForText(trigger, words, names) ?? t('automations.state.noNext');
  return needs ? { state: 'failed', text: next, detail: joined(needs.text, last), fix: needs.fix } : { text: next, detail: last };
}
