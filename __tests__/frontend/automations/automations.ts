import { formatDate, formatDay, formatDayAndTime, formatNearTime, formatRelative } from '@/frontend/i18n/core';
import { translate, translatePlural } from '@/frontend/i18n/messages';
import type { SupportedLocale } from '@/frontend/i18n/locales';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { AutomationNames, Words } from '@/frontend/utils/automationText';
import type { PlannedExecution, PlannedExecutionStatus, ShownRun } from '@/shared/types/plannedExecution';

export const wordsIn = (locale: SupportedLocale): Words => ({
  locale,
  formatList: values => new Intl.ListFormat(locale).format(values),
  t: (key, values) => translate(locale, key, values),
  tp: (key, count, values) => translatePlural(locale, key, count, values),
  formatDate: (date, options) => formatDate(locale, date, options),
  formatDay: (date, options) => formatDay(locale, date, options),
  formatDayAndTime: (date, options) => formatDayAndTime(locale, date, options),
  formatNearTime: (date, options) => formatNearTime(locale, date, options),
  formatRelative: (value, unit) => formatRelative(locale, value, unit),
});

export const names: AutomationNames = {
  agent: id => ({ research: 'Research assistant', write: 'Writer' })[id],
  automation: id => ({ morning: 'Morning mail' })[id],
  app: name => ({ gmail: 'Gmail', 'gmail-on-m-1': 'Gmail · Studio' })[name] ?? name,
};

export const NOW = Date.parse('2026-12-24T12:00:00Z');
export const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

export const automation = (id: string, more: Partial<PlannedExecution> = {}): PlannedExecution => ({
  id, name: id, enabled: true, flowId: 'research', prompt: '', tell: 'always', trigger: { type: 'schedule', cron: '0 8 * * *' }, createdAt: minutesAgo(10_000), updatedAt: minutesAgo(10_000), ...more,
});

export const run = (runId: string, more: Partial<ShownRun> = {}): ShownRun => ({
  runId, firedAt: minutesAgo(180), finishedAt: minutesAgo(178), status: 'completed', triggerSummary: 'saved text', ...more,
} as ShownRun);

export const entry = (id: string, more: Partial<PlannedExecution> = {}, facts: Partial<Omit<PlannedExecutionListEntry, 'status'>> & { status?: Partial<PlannedExecutionStatus> } = {}): PlannedExecutionListEntry => ({
  lastRun: null, ...facts, execution: automation(id, more), status: { armed: true, running: false, ...facts.status } as PlannedExecutionStatus,
});
