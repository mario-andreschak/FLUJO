import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { sayDayOf, startOfDay } from '@/frontend/chat/store/timeWords';
import { useStateText } from '@/frontend/components/models/page/modelState';
import { usePlanWords } from '@/frontend/components/usage/usePlanWords';
import I18nContext, { useI18n, type I18nContextValue } from '@/frontend/contexts/I18nContext';
import type { SupportedLocale } from '@/frontend/i18n';
import { formatDay, formatDayAndTime, formatNearTime, formatNumber } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';

const LATE = new Date(2026, 11, 27, 22, 0).getTime();
const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();

function inLanguage<T>(locale: SupportedLocale, use: () => T): T {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <I18nContext.Provider value={{
      ...useI18n(), locale,
      t: (key, values) => translate(locale, key, values),
      formatNumber: (value, options) => formatNumber(locale, value, options),
      formatDay: (value, options) => formatDay(locale, value, options, []),
      formatDayAndTime: (value, options) => formatDayAndTime(locale, value, options, []),
      formatNearTime: (value, options) => formatNearTime(locale, value, options, []),
    } satisfies I18nContextValue}
    >{children}</I18nContext.Provider>
  );
  return renderHook(use, { wrapper: Wrapper }).result.current;
}

const plain = (text?: string) => text?.replace(/\s/g, ' ');

it.each<[SupportedLocale, string, string, string, string]>([
  ['en', 'full again at 11:00 PM', 'full again on Dec 28, 2:00 AM', 'Used up until Dec 28', 'Since Dec 26'],
  ['es', 'completo de nuevo a las 23:00', 'completo de nuevo el 28 dic, 2:00', 'Agotado hasta el 28 dic', 'Desde el 26 dic'],
  ['de', 'wieder voll um 23:00', 'wieder voll am 28. Dez., 2:00', 'Aufgebraucht bis 28. Dez.', 'Seit 26. Dez.'],
  ['fr', 'de nouveau complet à 23:00', 'de nouveau complet : 28 déc., 2:00', 'Épuisé jusqu’au 28 déc.', 'Depuis le 26 déc.'],
  ['it', 'di nuovo pieno alle 23:00', 'di nuovo pieno: 28 dic, 2:00', 'Esaurito fino a 28 dic', 'Dal 26 dic'],
  ['pt', 'completo de novo às 23:00', 'completo de novo: 28 de dez., 2:00', 'Esgotado até 28 de dez.', 'Desde 26 de dez.'],
  ['zh-CN', '23:00 恢复全部额度', '12月28日 2:00 恢复全部额度', '已用完，12月28日恢复', '自12月26日起'],
])('names today by its clock and any other day by its date in %s', (locale, tonight, afterMidnight, usedUp, since) => {
  const said = inLanguage(locale, () => {
    const { fullAgain } = usePlanWords([], LATE);
    const full = (resetAt: string) => fullAgain({ id: 'week', label: 'Week', remainingPercent: 0, resetAt });
    const stateText = useStateText();
    return [
      full(at(27, 23)), full(at(28, 2)), stateText({ kind: 'usedUp', until: at(28, 2) }, LATE),
      sayDayOf(Date.parse(at(26, 14)), startOfDay(LATE), useI18n()),
    ];
  });
  expect(said.map(plain)).toEqual([tonight, afterMidnight, usedUp, since]);
});
