import { SUPPORTED_LOCALES, type TranslationKey, type TranslationValues } from '@/frontend/i18n';
import { translate } from '@/frontend/i18n/messages';
import { ownWords } from '@/frontend/i18n/ownWords';
import { OWN_TEXTS } from '@/shared/ownTexts';

describe('texts FLUJO writes into chats and tasks itself', () => {
  it.each(SUPPORTED_LOCALES.map(({ code }) => code))('are shown in %s', (locale) => {
    const t = (key: TranslationKey, values?: TranslationValues) => translate(locale, key, values);
    for (const english of Object.values(OWN_TEXTS)) {
      const shown = ownWords(`${english} Continue any independent work.`, t);
      expect(shown).not.toContain(english);
      expect(shown).not.toMatch(/^own\./);
    }
  });

  it('leaves what somebody else wrote as it is', () => {
    const t = (key: TranslationKey) => translate('de', key);
    expect(ownWords('Ask Anna for the numbers.', t)).toBe('Ask Anna for the numbers.');
    expect(ownWords(undefined, t)).toBeUndefined();
  });
});
