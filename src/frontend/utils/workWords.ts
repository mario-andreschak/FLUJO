import { fleetErrorWords, machineOfError } from '@/frontend/components/Chat/fleetTexts';
import { awayWords, isAway, machineProblem } from '@/frontend/components/Fleet/problemWords';
import { changeTime } from '@/frontend/components/MachineChanges/changeWords';
import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { FleetErrorText } from '@/shared/fleetModels';
import type { ChatRun } from '@/shared/types/chatPage';

export type Waits = Pick<ChatRun, 'retryAt' | 'there' | 'waitsFor' | 'app' | 'automation' | 'agent'>;

/** Why a machine that is on does not answer: it is locked, or its clock is wrong. */
function problemThere(there: FleetErrorText | undefined, t: I18nContextValue['t'], locale: I18nContextValue['locale']): string | undefined {
  if (there?.code === 'locked') return machineProblem('LOCKED', there.machineName, t);
  if (there?.code !== 'fleet-problem' || isAway(there.problem)) return undefined;
  return awayWords({ code: there.problem, machine: there.machineName, clockAheadMs: there.clockAheadMs }, t, locale);
}

/** What keeps the AI from going on, and when it goes on. `undefined` while it works. */
export function waitsWords({ retryAt, there, waitsFor, app, automation, agent }: Waits, { t, formatNearTime, locale }: Pick<I18nContextValue, 't' | 'formatNearTime' | 'locale'>): string | undefined {
  if (retryAt) {
    const goesOn = isAway(machineOfError(there)?.code) ? t('chat.talk.goesOnWhenBack') : t('chat.talk.retry', { time: changeTime(retryAt, formatNearTime) });
    return [fleetErrorWords(there, t, locale)?.message, goesOn].filter(Boolean).join(' ');
  }
  if (waitsFor === 'machine') {
    const problem = problemThere(there, t, locale);
    if (problem) return `${problem} ${t('chat.talk.goesOnWhenSolved')}`;
  }
  if (automation) return t('chat.talk.state.automationNamed', { name: automation });
  return waitsFor && t(`chat.talk.state.${waitsFor}`, { app: app ?? '', name: agent ?? '' });
}
