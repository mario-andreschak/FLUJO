import { machineProblem } from '@/frontend/components/Fleet/problemWords';
import type { StatusState } from '@/frontend/components/ui';
import type { Translator } from '@/frontend/i18n/core';
import type { UltrateamView, UltrateamViewMember, UltrateamViewTask } from '@/shared/types/ultrateam';

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const teamStatusText = (team: UltrateamView, t: Translator): string =>
  t(team.status === 'paused' && team.pausedBy === 'chat-stopped' ? 'ultrateam.status.pausedChat' : `ultrateam.status.${team.status}`);

export const TEAM_STATES: Record<UltrateamView['status'], StatusState> = {
  working: 'working', finished: 'done', paused: 'paused', stopped: 'paused', failed: 'failed',
};

type MemberState = UltrateamViewMember['state'] | 'paused' | 'finishing';

/** In a paused team nobody waits for work, and who still works ends the step they are at. */
export function memberState(team: Pick<UltrateamView, 'status'>, { state }: Pick<UltrateamViewMember, 'state'>): MemberState {
  if (team.status !== 'paused') return state;
  return state === 'working' ? 'finishing' : state === 'waiting' ? 'paused' : state;
}

/** Missing for a member that has nothing to do now. */
export const MEMBER_STATES: Partial<Record<MemberState, StatusState>> = {
  working: 'working', finishing: 'working', done: 'done', failed: 'failed', stopped: 'paused', paused: 'paused',
};

export const TEST_STATES: Record<NonNullable<UltrateamViewTask['tests']>, StatusState | undefined> = {
  waiting: undefined, asking: 'needs-you', declined: undefined, running: 'working', passed: 'done', failed: 'failed',
};

/** How far a checklist is; undefined without one. */
export function checklistText(items: UltrateamViewTask['checklistItems'], t: Translator): string | undefined {
  const counted = items?.filter(({ status }) => status !== 'cancelled') ?? [];
  return counted.length ? t('chat.todo.progress', { done: counted.filter(({ status }) => status === 'done').length, total: counted.length }) : undefined;
}

/** What went wrong last for a member, on the machine its turns run on. */
export function lastErrorWords({ lastError = '', lastProblem }: UltrateamViewMember, machine: string, t: Translator): string {
  if (lastProblem === 'DISK_FULL') return t('ultrateam.member.diskFull', { machine });
  return lastProblem ? `${machineProblem(lastProblem, machine, t)} ${t('ultrateam.member.triesAgain')}` : t('ultrateam.member.lastError', { error: lastError });
}

/** How many of the tasks are done: the same words wherever a team is shown. */
export function tasksDoneText({ tasks }: Pick<UltrateamView, 'tasks'>, t: Translator): string | undefined {
  return doneText({ done: tasks.filter(({ column }) => column === 'done').length, total: tasks.length }, t);
}

export const doneText = ({ done, total }: { done: number; total: number }, t: Translator): string | undefined =>
  (total ? t('chat.card.tasksDone', { done, count: total }) : undefined);

/** Go on takes up a team that was paused, and one that was stopped. */
export const canGoOn = ({ status }: Pick<UltrateamView, 'status'>): boolean => status === 'paused' || status === 'stopped';

export const isTeamLive = ({ status }: Pick<UltrateamView, 'status'>): boolean => status === 'working' || status === 'paused';

export function shortTime(at: string | number, formatDate: (date: Date, options?: Intl.DateTimeFormatOptions) => string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : formatDate(date, { timeStyle: 'short' });
}
