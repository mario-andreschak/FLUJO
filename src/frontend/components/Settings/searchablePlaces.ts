import type { SupportedLocale, Translator } from '@/frontend/i18n';
import { PLACE_IN_ROW } from '@/frontend/i18n/schema';
import { ELSEWHERE, GROUPS, PLACES, type SettingsPlace } from './places';
import type { SearchedPlace } from './searching';
import { SEARCH_WORDS, splitWords } from './searchWords';

export type FoundPlace = typeof PLACES[number] | typeof ELSEWHERE[number];

/** Every setting, and what people look for here although it stands somewhere else, with the words that lead there. */
export function searchablePlaces(t: Translator, locale: SupportedLocale, appNames: readonly string[] = []): { item: FoundPlace; words: SearchedPlace }[] {
  return [...PLACES, ...ELSEWHERE].map(item => {
    const { id, title, group, description, labels = [], names = [] }: Partial<SettingsPlace> & Pick<FoundPlace, 'id' | 'title'> = item;
    const everywhere = SEARCH_WORDS[id].map(splitWords);
    const here = everywhere[PLACE_IN_ROW[locale]];
    const keys = [GROUPS.find(one => one.id === group)?.title, description, ...labels].filter(key => key !== undefined);
    return {
      item,
      words: {
        title: t(title),
        about: [here.about, ...names, ...(id === 'mcpStartup' ? appNames : [])].join(' '),
        also: [here.also, ...keys.map(key => t(key))].join(' '),
        everywhere,
      },
    };
  });
}
