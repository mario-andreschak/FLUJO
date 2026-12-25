/** @jest-environment ./jest.environment.jsdom.cjs */
import { renderHook } from '@testing-library/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { useDuration } from '@/frontend/hooks/useDuration';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

it('says a duration in the two largest units it has', () => {
  const { result } = renderHook(useDuration, { wrapper: I18nProvider });
  const said = [42_900, 3 * MINUTE + 5_000, 2 * HOUR, 2 * HOUR + 5 * MINUTE, 24 * HOUR, 264 * HOUR + 32 * MINUTE, 50 * HOUR].map(result.current);
  expect(said).toEqual(['42 sec', '3 min', '2 hr', '2 hr 5 min', '1 day', '11 days', '2 days 2 hr']);
});
