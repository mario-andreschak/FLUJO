import { formatNumber } from './core';
import type { SupportedLocale } from './locales';

const signOf = (locale: SupportedLocale, number: number, options: Intl.NumberFormatOptions) =>
  formatNumber(locale, number, options).replace(/\d/g, '').charAt(0);

const inPattern = (sign: string) => /\s/.test(sign) ? '\\s' : `\\${sign}`;

/**
 * The number a person typed the way their language writes it: 200.000 and 0,7 in German, 200,000 and 0.7 in English.
 * A sign that cannot separate thousands separates the decimals, whichever keyboard it came from.
 */
export function parseLocalizedNumber(locale: SupportedLocale, typed: string): number | undefined {
  const group = inPattern(signOf(locale, 1_000_000, { useGrouping: true }));
  const decimal = inPattern(signOf(locale, 0.5, {}));
  const text = typed.trim();
  const isGrouped = new RegExp(`^-?[1-9]\\d{0,2}(?:${group}\\d{3})+(?:${decimal}\\d+)?$`).test(text);
  const plain = (isGrouped ? text.replace(new RegExp(group, 'g'), '') : text).replace(',', '.');
  return /^-?(?:\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : undefined;
}
