import type { I18nContextValue } from '@/frontend/contexts/I18nContext';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { endedWords, sayEnded } from '@/frontend/utils/waitingWords';
import type {
  AutomationReason,
  FileWatchEvent,
  FlowEventTriggerConfig,
  RunCause,
  RunRecord,
  TriggerConfig,
} from '@/shared/types/plannedExecution';
import { rhythmOf, type DayOfMonth } from '@/utils/shared/cron';
import type { Timetable } from '@/utils/shared/timetable';
import { ownTimeZone } from '@/utils/shared/timeZone';

export type Words = Pick<I18nContextValue, 't' | 'tp' | 'locale' | 'formatDate' | 'formatRelative' | 'formatList'>;

/** What the ids in an automation are called. */
export interface AutomationNames {
  agent: (flowId: string) => string | undefined;
  automation: (id: string) => string | undefined;
  app: (name: string) => string;
  /** The time zone of the computer where FLUJO runs, for a schedule that names none. */
  timezone?: string;
}

export interface Fix {
  label: string;
  /** It is solved where the agent of the automation is set up. */
  isAtAgent?: true;
  /** Where it is solved. Missing when it is solved in the automation itself. */
  href?: string;
}

export interface Reason {
  text: string;
  /** What helps. */
  help?: string;
  fix?: Fix;
  /** The same work can simply be tried once more. */
  canTryAgain?: boolean;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const sentence = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);

/** "3 hours ago" */
export function agoText(at: string, now: number, { formatRelative }: Pick<Words, 'formatRelative'>): string {
  const minutes = Math.round((Date.parse(at) - now) / MINUTE);
  if (minutes === 0) return formatRelative(0, 'second');
  if (Math.abs(minutes) < 60) return formatRelative(minutes, 'minute');
  if (Math.abs(minutes) < DAY / MINUTE) return formatRelative(Math.round(minutes / 60), 'hour');
  return formatRelative(Math.round(minutes * MINUTE / DAY), 'day');
}

/** "8:00 AM" or "08:00", as the language writes it. */
export const clockText = (at: Date | string | number, { formatDate }: Pick<Words, 'formatDate'>) => formatDate(at, { timeStyle: 'short' });

const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();

/** "tomorrow 08:00", or the date for a day that is further away. */
export function dayAndTime(at: string, now: number, words: Pick<Words, 'formatDate' | 'formatRelative'>): string {
  const date = new Date(at);
  const days = Math.round((midnight(date) - midnight(new Date(now))) / DAY);
  const day = Math.abs(days) <= 1 ? words.formatRelative(days, 'day') : words.formatDate(date, {
    weekday: 'short', day: 'numeric', month: 'short',
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
  });
  return `${day} ${clockText(date, words)}`;
}

/** 4 January 1970 was a Sunday. */
export const weekdayName = (day: number, { formatDate }: Pick<Words, 'formatDate'>) => formatDate(new Date(1970, 0, 4 + day), { weekday: 'long' });

/** This browser's time zone when it is another one than the given. One zone can have several names. */
export function ownZoneIfNot(timezone: string | undefined): string | undefined {
  const own = ownTimeZone();
  return timezone && own !== Intl.DateTimeFormat(undefined, { timeZone: timezone }).resolvedOptions().timeZone ? own : undefined;
}

/** Where "the first" of a weekday has another ending. */
const FEMININE_DAYS: Partial<Record<Words['locale'], readonly number[]>> = { it: [0], pt: [1, 2, 3, 4, 5] };

function dayOfMonthText(on: DayOfMonth, words: Words): string {
  if (typeof on !== 'object') return on === 'last' ? words.t('automations.when.lastDay') : words.t('automations.when.dayNumber', { day: on });
  const ending = FEMININE_DAYS[words.locale]?.includes(on.weekday) ? 'f' : 'm';
  return words.t(`automations.when.nth.${on.nth}.${ending}`, { day: weekdayName(on.weekday, words) });
}

export function rhythmText({ cron: pattern, timezone, everyWeeks }: Timetable, words: Words): string {
  const { t, tp } = words;
  const rhythm = rhythmOf(pattern);
  const time = (at: string) => {
    const [hour, minute] = at.split(':').map(Number);
    return clockText(new Date(2000, 0, 1, hour, minute), words);
  };
  const say = () => {
    if (!rhythm) return t('automations.when.pattern', { pattern });
    if ('count' in rhythm) return tp(`automations.when.${rhythm.every}`, rhythm.count);
    switch (rhythm.every) {
      case 'week': {
        const day = words.formatList(rhythm.on.map(on => weekdayName(on, words)));
        return everyWeeks && everyWeeks.count > 1 ? tp('automations.when.weeks', everyWeeks.count, { day, time: time(rhythm.at) }) : t('automations.when.week', { day, time: time(rhythm.at) });
      }
      case 'month': return t('automations.when.month', { day: dayOfMonthText(rhythm.on, words), time: time(rhythm.at) });
      case 'year': return t('automations.when.year', { day: words.formatDate(new Date(2000, rhythm.month - 1, rhythm.day), { day: 'numeric', month: 'long' }), time: time(rhythm.at) });
      case 'once': return t('automations.when.once', { day: words.formatDate(new Date(`${rhythm.on}T00:00`), { dateStyle: 'medium' }), time: time(rhythm.at) });
      default: return t(`automations.when.${rhythm.every}`, { time: time(rhythm.at) });
    }
  };
  return timezone && ownZoneIfNot(timezone) ? t('automations.when.zone', { when: say(), zone: timezone }) : say();
}

const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1);

const FILE_SENTENCE = { add: 'automations.when.fileAdded', unlink: 'automations.when.fileDeleted', change: 'automations.when.fileChanged' } as const;

function websiteOf(url: string): string | undefined {
  return URL.canParse(url) ? new URL(url).hostname : undefined;
}

function otherAgentText({ source, on = [] }: FlowEventTriggerConfig, { t }: Pick<Words, 't'>, names: AutomationNames): string {
  if (source.topic !== undefined) return t('automations.when.signal', { topic: source.topic });
  const agent = (source.executionId ? names.automation(source.executionId) : source.flowName ?? names.agent(source.personaId ?? source.flowId ?? ''))
    ?? t('automations.when.someAgent');
  const ends = on.length === 1 ? { completed: 'done', error: 'failed' }[on[0]] as 'done' | 'failed' : 'ended';
  return t(`automations.when.${ends}`, { agent });
}

/** What starts an automation, in one short sentence. */
export function whenText(trigger: TriggerConfig, words: Words, names: AutomationNames): string {
  const { t } = words;
  switch (trigger.type) {
    case 'schedule': return rhythmText({ ...trigger, timezone: trigger.timezone ?? names.timezone }, words);
    case 'webhook': return t('automations.when.called');
    case 'file-watch': {
      const only: FileWatchEvent = trigger.events.length === 1 ? trigger.events[0] : 'change';
      return t(FILE_SENTENCE[only], { place: lastPart(trigger.path) ?? t('automations.when.someFolder') });
    }
    case 'mcp-poll': return t('automations.when.toolChanged', { tool: trigger.toolName, app: names.app(trigger.serverName) || t('automations.when.someApp') });
    case 'mcp-event': {
      const app = names.app(trigger.serverName) || t('automations.when.someApp');
      return trigger.source === 'claude-channel' ? t('automations.when.message', { app }) : t('automations.when.event', { app, event: trigger.eventName });
    }
    case 'url-watch': return t('automations.when.website', { website: websiteOf(trigger.url) ?? t('automations.when.someWebsite') });
    case 'flow-event': return otherAgentText(trigger, words, names);
  }
}

/** What it waits for while nothing happens. A schedule says its next start instead. */
export function waitsForText(trigger: TriggerConfig, { t }: Pick<Words, 't'>, names: AutomationNames): string | undefined {
  switch (trigger.type) {
    case 'schedule': return undefined;
    case 'webhook': return t('automations.waits.call');
    case 'file-watch': return t('automations.waits.file');
    case 'mcp-poll':
    case 'mcp-event': return t('automations.waits.app', { app: names.app(trigger.serverName) });
    case 'url-watch': return t('automations.waits.website');
    case 'flow-event': return t('automations.waits.agent');
  }
}

const DUE = { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' } as const;

/** What started a run. A run from before FLUJO kept this has only its saved text. */
export function causeText({ cause, triggerSummary }: Pick<RunRecord, 'cause' | 'triggerSummary'>, words: Pick<Words, 't' | 'tp' | 'formatDate'>, names: AutomationNames): string {
  const { t, tp } = words;
  if (!cause) return triggerSummary;
  const { kind, count = 1 } = cause;
  switch (kind) {
    case 'file': return cause.change ? t(`automations.cause.file.${cause.change}`) : tp('automations.cause.files', count);
    case 'mcp-poll': return appChangeText(cause, count, { t, tp }, names);
    case 'mcp-event': {
      const app = names.app(cause.from ?? '') || t('automations.when.someApp');
      return cause.event ? t('automations.cause.event', { app, event: cause.event }) : tp('automations.cause.messages', count, { app });
    }
    case 'flow-event':
      if (!cause.from) return t('automations.cause.flow-event');
      return cause.ended ? t(`automations.cause.ended.${cause.ended}`, { agent: cause.from }) : t('automations.cause.signal', { topic: cause.from });
    case 'schedule-catchup': return cause.due ? t('automations.cause.late', { when: words.formatDate(cause.due, DUE) }) : t('automations.cause.schedule-catchup');
    default: return t(`automations.cause.${kind}`);
  }
}

function appChangeText({ from = '', found = 'change' }: RunCause, count: number, { t, tp }: Pick<Words, 't' | 'tp'>, names: AutomationNames): string {
  const app = names.app(from) || t('automations.when.someApp');
  return found === 'new-entries' ? tp('automations.cause.new-entries', count, { app }) : t(`automations.cause.${found}`, { app });
}

export type AppTrouble = 'app-off' | 'app-signed-out' | 'app-silent';

/** Why an app cannot be asked, with the way to the app. */
export function appReason(problem: AppTrouble, id: string, app: string, t: Words['t']): { text: string; fix: Required<Pick<Fix, 'label' | 'href'>> } {
  return {
    text: t(`automations.reason.${problem}`, { app }),
    fix: { label: t('automations.fix.app', { app }), href: magicLinkPath({ kind: 'mcp-server', id }) },
  };
}

/** Why a run did not happen or an automation cannot start, and where that is solved. */
export function reasonOf(reason: AutomationReason, { t, tp, locale }: Pick<Words, 't' | 'tp' | 'locale'>, names: AutomationNames): Reason {
  const change: Fix = { label: t('automations.fix.edit') };
  switch (reason.kind) {
    case 'ended': {
      const ended = endedWords({ lastError: reason.error, source: 'automation' }, { t, locale })!;
      const isSignIn = ['authentication', 'authorization', 'configuration'].includes(reason.error.errorClass ?? '');
      return {
        text: sayEnded(ended), help: ended.help, canTryAgain: ended.isHelpToTryAgain,
        fix: isSignIn ? { label: t('chat.card.openAi'), href: reason.modelId ? magicLinkPath({ kind: 'model', id: reason.modelId }) : '/models' }
          : { label: t(ended.isInAgent ? 'chat.setup.openAgent' : 'chat.card.useOtherAi'), isAtAgent: true },
      };
    }
    case 'ai-signed-out':
    case 'ai-limit': return {
      text: t(`automations.reason.${reason.kind}`),
      fix: reason.modelId ? { label: t('automations.fix.ai'), href: magicLinkPath({ kind: 'model', id: reason.modelId }) }
        : reason.kind === 'ai-limit' ? { label: t('automations.fix.usage'), href: '/statistics' } : { label: t('automations.fix.ai'), href: '/models' },
    };
    case 'app-missing': return {
      text: t('automations.reason.app-missing', { app: names.app(reason.app) }),
      fix: { label: t('automations.fix.otherApp'), ...(reason.agentId ? { href: magicLinkPath({ kind: 'flow', id: reason.agentId }) } : {}) },
    };
    case 'app-off':
    case 'app-silent':
    case 'app-signed-out': return appReason(reason.kind, reason.app, names.app(reason.app), t);
    case 'app-refused': return { text: t('automations.reason.app-refused', { app: names.app(reason.app) }), fix: change };
    case 'host-only': return { text: t('problem.HOST_ACCESS_REQUIRED') };
    case 'folder-gone': return { text: t('automations.reason.folder-gone', { folder: lastPart(reason.folder) ?? reason.folder }), fix: { label: t('automations.fix.folder') } };
    case 'stopped': return { text: t('automations.run.stopped.why') };
    case 'agent-gone': return { text: t('automations.reason.agent-gone'), fix: { label: t('automations.fix.agent') } };
    case 'condition-not-met': {
      const text = t('automations.reason.condition-not-met');
      return { text: reason.because ? t('automations.reason.because', { reason: text, because: reason.because }) : text };
    }
    case 'condition-limit':
    case 'chain-limit': return { text: tp(`automations.reason.${reason.kind}`, reason.limit), fix: change };
    case 'keeps-failing': return { text: tp('automations.reason.keeps-failing', reason.tries) };
    case 'website-status': return { text: t('automations.reason.website-status', { status: reason.status }), fix: change };
    case 'folder-not-allowed': return { text: t('automations.reason.folder-not-allowed'), fix: change };
    case 'website-silent': return { text: t('automations.reason.website-silent'), fix: change };
    default: return { text: t(`automations.reason.${reason.kind}`) };
  }
}

/** The best a page can say when FLUJO kept no reason; the saved text stands behind "What happened". */
export function unknownProblemOf(trigger: TriggerConfig, { t }: Pick<Words, 't'>, names: AutomationNames): Reason {
  if ('serverName' in trigger) return appReason('app-silent', trigger.serverName, names.app(trigger.serverName), t);
  return { text: t(`automations.reason.unknown.${trigger.type}`), fix: { label: t('automations.fix.edit') } };
}
