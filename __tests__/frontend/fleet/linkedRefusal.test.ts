/** @jest-environment ./jest.environment.jsdom.cjs */
import { lockedThere } from '@/backend/services/fleet/errors';
import { problemFromAnswer } from '@/frontend/components/Fleet/api';
import { problemWords } from '@/frontend/components/Fleet/problemWords';
import type { Translator } from '@/frontend/i18n/core';
import { translate } from '@/frontend/i18n/messages';
import { RequestError } from '@/frontend/utils/request';

afterEach(() => { document.documentElement.lang = ''; });

it('says the exact reason of a linked computer in the language of the page', () => {
  document.documentElement.lang = 'de';
  const t: Translator = (key, values) => translate('de', key, values);
  const answer = { problem: { code: 'VERSION_MISMATCH', message: 'raw', at: 'x', refusal: { code: 'older-flujo-teams', values: { name: 'Studio' } } } };
  const sentence = t('problem.older-flujo-teams', { name: 'Studio' });
  expect(sentence).toContain('Studio');
  expect(problemWords(problemFromAnswer(409, answer, '', t), t, 'de')).toEqual({ title: sentence, details: ['raw'] });
  expect(new RequestError(answer, 409).told).toBe(sentence);
});

it('a linked computer that is locked does not close this one, which opens its lock at 423', () => {
  expect(lockedThere().status).not.toBe(423);
});
