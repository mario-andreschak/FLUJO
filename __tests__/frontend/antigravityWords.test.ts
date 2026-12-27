/** @jest-environment ./jest.environment.jsdom.cjs */
import { antigravityRunSays } from '@/frontend/components/models/antigravityProblemText';
import { SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import { endedWords } from '@/frontend/utils/waitingWords';
import { ANTIGRAVITY_PROBLEM_CODES } from '@/shared/types/model/antigravityProblems';
import { wordsIn } from './automations/automations';

it.each(SUPPORTED_LOCALES)('says in every language why Antigravity could not answer ($code)', ({ code }) => {
  const { t } = wordsIn(code);
  for (const problem of ANTIGRAVITY_PROBLEM_CODES) {
    expect({ problem, says: antigravityRunSays({ code: problem, message: 'raw' }, t) }).toEqual({ problem, says: expect.stringMatching(/^[^{}]{5,}$/) });
  }
});

it('a chat says what to do about Antigravity itself, and tells a used-up plan like that of any AI', () => {
  const { t } = wordsIn('de');
  const title = (code: string, errorClass: 'provider' | 'rate_limit') => endedWords({ lastError: { message: 'raw', code, errorClass }, source: 'chat' }, { t, locale: 'de' })?.title;
  expect(title('agy_outdated', 'provider')).toMatch(/„agy update“/);
  expect(title('quota_exhausted', 'rate_limit')).toBe(t('chat.card.error.rate_limit'));
});
