import type { StatusState } from '@/frontend/components/ui';
import type { Translator } from '@/frontend/i18n/core';
import type { UltrateamView, UltrateamViewMember, UltrateamViewTask } from '@/shared/types/ultrateam';

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const teamStatusText = (team: UltrateamView, t: Translator): string =>
  t(team.status === 'paused' && team.pausedBy === 'chat-stopped' ? 'ultrateam.status.pausedChat' : `ultrateam.status.${team.status}`);

export function teamStatusColor(status: UltrateamView['status']): 'success' | 'info' | 'warning' | 'default' | 'error' {
  return status === 'working' ? 'success' : status === 'finished' ? 'info' : status === 'paused' ? 'warning' : status === 'failed' ? 'error' : 'default';
}

export const TEAM_STATES: Record<UltrateamView['status'], StatusState> = {
  working: 'working', finished: 'done', paused: 'paused', stopped: 'paused', failed: 'failed',
};

/** Missing for a member that has nothing to do now. */
export const MEMBER_STATES: Partial<Record<UltrateamViewMember['state'], StatusState>> = {
  working: 'working', done: 'done', failed: 'failed', stopped: 'paused',
};

export const TEST_STATES: Record<NonNullable<UltrateamViewTask['tests']>, StatusState | undefined> = {
  waiting: undefined, asking: 'needs-you', declined: undefined, running: 'working', passed: 'done', failed: 'failed',
};

/** How far a checklist is; undefined without one. */
export function checklistText(items: UltrateamViewTask['checklistItems'], t: Translator): string | undefined {
  const counted = items?.filter(({ status }) => status !== 'cancelled') ?? [];
  return counted.length ? t('chat.todo.progress', { done: counted.filter(({ status }) => status === 'done').length, total: counted.length }) : undefined;
}

export const isTeamLive = ({ status }: Pick<UltrateamView, 'status'>): boolean => status === 'working' || status === 'paused';

export function shortTime(at: string | number, formatDate: (date: Date, options?: Intl.DateTimeFormatOptions) => string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : formatDate(date, { timeStyle: 'short' });
}
