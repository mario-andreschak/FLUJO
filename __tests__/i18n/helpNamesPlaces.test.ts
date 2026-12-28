import type { TranslationKey } from '@/frontend/i18n';
import type { SupportedLocale } from '@/frontend/i18n/locales';
import { catalogs } from '../helpers/catalogs';

/** Help tells people where to go. The place has to carry that name in their language too. */
const PLACES: ReadonlyArray<readonly [help: TranslationKey, place: TranslationKey]> = [
  ['help.guide.chatText', 'frame.settings'],
  ['help.guide.chatText', 'settings.section.notifications'],
  ['help.guide.machineText', 'frame.machines'],
  ['help.guide.daysText', 'chat.list.group.needsYou'],
];

it.each(Object.keys(catalogs) as SupportedLocale[])('%s: Help names each place as it is called there', (locale) => {
  const words = catalogs[locale];
  expect(PLACES.filter(([help, place]) => !words[help].includes(words[place])).map(([help, place]) => `${help} does not say “${words[place]}”`)).toEqual([]);
});
