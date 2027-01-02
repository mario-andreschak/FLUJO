import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { stateName } from '../store/stateName';
import { sayDayOf } from '../store/timeWords';
import type { ListFilter } from './listView';
import { sourceNames } from './rowFacts';

export const viewNames: Record<NonNullable<ListFilter['view']>, TranslationKey> = {
  active: 'chat.list.filter.active',
  archived: 'chat.list.menu.archived',
  all: 'chat.list.filter.withArchived',
  deleted: 'chat.list.menu.deleted',
};

export const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;

type Words = Pick<ReturnType<typeof useI18n>, 't' | 'formatDay' | 'formatNearTime'>;

export const sayPeriod = (days: NonNullable<ListFilter['days']>, { t }: Pick<Words, 't'>): string =>
  days === 1 ? t('chat.talk.today') : t('chat.list.filter.days', { count: days });

function sayDays({ days, from, to }: ListFilter, today: number, words: Words) {
  const { t, formatDay } = words;
  if (days) return sayPeriod(days, words);
  const [first, last] = [from, to].map(time => time && formatDay(time, { now: today }));
  if (first && last) return `${first} – ${last}`;
  return first ? t('chat.since.date', { date: first }) : last && t('chat.list.filter.until', { date: last });
}

/** Which chats a filter lets through, in a few words. */
export function sayFilter(filter: ListFilter, today: number, words: Words): string {
  const { t } = words;
  const { view, state, source, agent, ai, folder, machine, only, newsFrom } = filter;
  return [
    view && t(viewNames[view]),
    state && t(stateName[state]),
    source && t(sourceNames()[source]!),
    agent,
    ai,
    folder && folderName(folder),
    machine,
    only && t('chat.list.menu.connected'),
    newsFrom !== undefined && sayDayOf(newsFrom, today, words),
    sayDays(filter, today, words),
  ].filter(Boolean).join(', ');
}
