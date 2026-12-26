import { openingMessageRows } from '@/frontend/i18n/catalogs/opening';
import { SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import { PLACE_IN_ROW } from '@/frontend/i18n/schema';

/** Stands there before the words of the page do. It holds all languages, and `ONLY_OWN_LANGUAGE` shows one of them. */
export function OpeningWords() {
  return SUPPORTED_LOCALES.map(({ code, languageTag }) => (
    <span key={code} lang={languageTag} data-opening>{openingMessageRows['shell.loading'][PLACE_IN_ROW[code]]}</span>
  ));
}

export const ONLY_OWN_LANGUAGE = SUPPORTED_LOCALES
  .map(({ languageTag }) => `html[lang="${languageTag}"] [data-opening]:not([lang="${languageTag}"])`)
  .join(',')
  .concat('{display:none}');
