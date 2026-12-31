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
  type Reason,
  type Words,
} from '@/frontend/utils/automationText';
import type { TranslationKey } from '@/frontend/i18n';
import type { GoneKind, GoneThing } from '@/shared/types/gone';
import { waitsWords } from '@/frontend/utils/workWords';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { agentHref } from '@/frontend/components/AgentWithMemory/agentPlace';
import { isSwitchedOn, restsUntilLater, rightAfter, type PlannedExecution, type PlannedExecutionStatus, type RunRecord } from '@/shared/types/plannedExecution';
import { nextStarts } from '@/utils/shared/timetable';

export interface Shown {
  /** Missing for what is neither good nor bad, such as the next start. */
  state?: StatusState;
  text: string;
  /** The second line: why. */
  detail?: string;
  /** The next start, when the first line says something else. */
  next?: string;
  /** How it went last time. */
  last?: string;
  fix?: Fix;
  canTryAgain?: boolean;
  /** What a program said. The page shows it only behind "What happened". */
  technical?: string;
}

/** A run that had to ask although nobody could answer has a reason: it has ended. */
const waitsForAnswer = ({ status, reason }: RunRecord) => status === 'needs_approval' && !reason;

const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' · ') || undefined;

const isStopped = ({ reason }: RunRecord) => reason?.kind === 'stopped';

/** Where the agent of an automation has its AI. Missing when the automation names the AI itself. */
const placeOfAi = ({ personaId, modelId, flowId }: PlannedExecution): string | undefined => {
  if (personaId) return agentHref(personaId, { tab: 'setup' });
  return modelId ? undefined : magicLinkPath({ kind: 'flow', id: flowId });
};

/** Whether a start was left out that a person may want to make up for. */
export const isMissed = ({ status, reason }: RunRecord): boolean => status === 'skipped' && reason?.kind !== 'condition-not-met';

/** How one run of an automation ended. */
export function runState(record: RunRecord, words: Words, names: AutomationNames, execution?: PlannedExecution): Shown {
  const { t } = words;
  const reason = record.reason && reasonOf(record.reason, words, names);
  const facts = {
    detail: reason && joined(reason.text, reason.help),
    fix: reason?.fix?.isAtAgent && execution ? { ...reason.fix, href: placeOfAi(execution) } : reason?.fix,
    technical: record.error,
    ...(reason?.canTryAgain ? { canTryAgain: true } : {}),
  };
  if (waitsForAnswer(record)) return {
    state: 'needs-you',
    text: t('automations.state.needsYou'),
    detail: t(record.pausedInDebugger ? 'automations.state.inDebugger' : 'automations.state.asksFirst'),
    fix: { label: t('automations.run.openChat'), href: magicLinkPath({ kind: 'conversation', id: record.conversationId }) },
  };
  switch (record.status) {
    case 'completed': return { state: 'done', text: t('automations.run.done') };
    case 'capped': return { state: 'done', text: t('automations.run.capped'), detail: t(`automations.run.capped.${record.cappedReason ?? 'maxTurns'}`) };
    case 'skipped': return { ...facts, text: t('automations.run.leftOut'), detail: facts.detail ?? record.error };
    case 'needs_approval':
    case 'error': if (isStopped(record)) return { text: t('automations.run.stopped'), detail: reason?.text };
      return record.interrupted
      ? { state: 'failed', text: t('automations.run.interrupted'), detail: t('automations.run.interrupted.why') }
      : { ...facts, state: 'failed', text: t('automations.run.failed'), detail: facts.detail ?? t('automations.run.noReason') };
  }
}

const LAST = { completed: 'lastDone', capped: 'lastCapped', skipped: 'lastSkipped', error: 'lastFailed', needs_approval: 'lastFailed' } as const;
const lastWord = (run: RunRecord) => waitsForAnswer(run) ? 'lastAsks' : isStopped(run) ? 'lastStopped' : LAST[run.status];

const waitsForOther = ({ exclusiveHolderName: name }: PlannedExecutionStatus, { t }: Words) =>
  name ? t('automations.state.waitsFor', { name }) : t('automations.state.waitsInLine');

/** The start that the pause leaves out, when it leaves out only that one. */
function leftOutStart({ trigger, pausedUntil }: PlannedExecution, now: number): string | undefined {
  const start = trigger.type === 'schedule' ? nextStarts(trigger, 1, new Date(now))[0]?.toISOString() : undefined;
  return start && rightAfter(start) === pausedUntil ? start : undefined;
}

/** "Next: Tue 9:00 · Mon 9:00 left out". */
function nextText({ execution, status }: PlannedExecutionListEntry, now: number, words: Words): string | undefined {
  if (!status.nextRun) return undefined;
  const { t } = words;
  const leftOut = leftOutStart(execution, now);
  return joined(
    t('automations.state.next', { when: dayAndTime(status.nextRun, now, words) }),
    leftOut && t('automations.state.leftOut', { when: dayAndTime(leftOut, now, words) }),
  );
}

const AGENT_MISSING = { reason: 'automations.reason.agentDeleted', fix: 'automations.fix.agent' } as const;
const AWAITED_MISSING = { ...AGENT_MISSING, reason: 'automations.reason.awaitedDeleted' } as const;
const MISSING_WORDS: Partial<Record<GoneKind, { reason: TranslationKey; fix: TranslationKey }>> = {
  app: { reason: 'automations.reason.appDeleted', fix: 'automations.fix.otherApp' },
  ai: { reason: 'automations.reason.aiDeleted', fix: 'automations.fix.otherAi' },
};

const isWorkerOf = ({ flowId, personaId }: PlannedExecution, { id }: GoneThing) => id === (personaId ?? flowId);

/** What the list says about an automation: what it does now, and how it went last time. */
export function automationState(entry: PlannedExecutionListEntry, now: number, words: Words, names: AutomationNames): Shown {
  const { execution, status, lastRun, now: runs = [], missing, mayNotRun, appProblem } = entry;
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
  const below = waiting ? { detail: waiting } : last ? { last } : {};
  const isPaused = status.notArmedReason === 'paused';
  const next = status.nextRun && !isPaused ? { next: nextText(entry, now, words) } : {};
  const failed = (problem: Reason, technical?: string): Shown => ({
    state: 'failed', text: problem.text, detail: joined(problem.help, waiting), ...next, ...(last ? { last } : {}), fix: problem.fix, technical,
  });

  const asking = runs.find(({ asks }) => asks);
  const inDebugger = asking?.pausedInDebugger || (asking?.runId === lastRun?.runId && lastRun?.pausedInDebugger);
  if (asking && isSwitchedOn(execution, now) && !isPaused) return {
    state: 'needs-you',
    text: t('automations.state.needsYou'),
    detail: joined(t(inDebugger ? 'automations.state.inDebugger' : 'automations.state.asksFirst'), waiting),
    ...next,
    ...(asking.conversationId ? { fix: { label: t('automations.run.openChat'), href: magicLinkPath({ kind: 'conversation', id: asking.conversationId }) } } : {}),
  };
  if (status.running) {
    const since = status.runningSince && sentence(t('automations.state.begun', { ago: agoText(status.runningSince, now, words) }));
    const waits = runs.find(run => run.waits && waitsWords(run.waits, words))?.waits;
    return { state: 'working', text: t('automations.state.working'), detail: joined(since, waits && waitsWords(waits, words)?.replace(/[.。]$/, ''), waiting) };
  }
  if (status.waitsForExclusive) return { text: waitsForOther(status, words), ...below };
  if (missing && !missing.goesOnWith) {
    const { reason, fix } = MISSING_WORDS[missing.kind] ?? (isWorkerOf(execution, missing) ? AGENT_MISSING : AWAITED_MISSING);
    return { state: 'failed', text: t(reason), detail: waiting, fix: { label: t(fix) } };
  }
  const needs = appProblem && reasonOf(appProblem, words, names);
  if (!execution.enabled) return { text: t('automations.state.off'), detail: joined(needs?.text, waiting), ...(last && !waiting ? { last } : {}), fix: needs?.fix };
  if (mayNotRun) {
    const { who, name } = mayNotRun;
    const why = name ? t(`automations.state.waits.${who}`, { name }) : t(`automations.state.waits.no.${who}`);
    return { state: 'paused', text: t('automations.state.waits'), detail: joined(why, waiting) };
  }
  if (status.startProblem?.kind === 'reconnecting') return { text: t('automations.reason.reconnecting'), ...below };
  if (status.lastTriggerError) {
    return failed(status.startProblem ? reasonOf(status.startProblem, words, names) : unknownProblemOf(trigger, words, names), status.lastTriggerError);
  }
  if (needs) return failed(needs);
  if (lastRun && !isStopped(lastRun) && lastRun.reason?.kind !== 'agent-gone' && (lastRun.status === 'needs_approval' || lastRun.status === 'error')) {
    const run = runState(lastRun, words, names, execution);
    const shown: Shown = { ...run, detail: joined(run.detail, waiting), ...next };
    if (waitsForAnswer(lastRun)) return shown;
    const ago = agoText(lastRun.finishedAt ?? lastRun.firedAt, now, words);
    return {
      ...shown,
      text: sentence(t(lastRun.interrupted ? 'automations.state.stoppedAgo' : 'automations.state.failedAgo', { ago })),
    };
  }
  if (isPaused) return { state: 'paused', text: t('automations.state.paused'), ...below };
  if (restsUntilLater(execution, now) && !leftOutStart(execution, now)) return {
    state: 'paused', text: t('automations.state.pausedUntil', { when: dayAndTime(execution.pausedUntil!, now, words) }), ...next, ...below,
  };
  if (status.blockedByExclusive) return { text: waitsForOther(status, words), ...below };
  if (waiting) return { text: waiting, ...(last ? { last } : {}) };
  return { text: next.next ?? waitsForText(trigger, words, names) ?? t('automations.state.noNext'), ...(last ? { last } : {}) };
}
