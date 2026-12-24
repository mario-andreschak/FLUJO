import { parseLocalizedNumber } from '@/frontend/i18n/parseNumber';

it.each([
  ['de', '200.000', 200_000], ['de', '0,7', 0.7], ['de', '0.7', 0.7], ['de', '1.000,5', 1_000.5], ['de', '12.5', 12.5],
  ['en', '200,000', 200_000], ['en', '1,000.5', 1_000.5], ['en', '0,7', 0.7], ['en', '200000', 200_000],
  ['fr', '200 000', 200_000], ['fr', '200\u202f000', 200_000], ['fr', '0,7', 0.7],
  ['es', '200.000', 200_000], ['it', '-1', -1], ['pt', '200.000', 200_000], ['zh-CN', '200,000', 200_000],
] as const)('%s: %s is %d', (locale, typed, number) => {
  expect(parseLocalizedNumber(locale, typed)).toBe(number);
});

it.each(['', 'many', '1.2.3', '1,00,0', '--1', '2 apples'])('"%s" is no number', typed => {
  expect(parseLocalizedNumber('en', typed)).toBeUndefined();
  expect(parseLocalizedNumber('de', typed)).toBeUndefined();
});
