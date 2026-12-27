import { runState } from '@/frontend/components/automations/page/automationState';
import { SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import { mcpRefusalText } from '@/frontend/utils/mcpRefusalText';
import { endedWords } from '@/frontend/utils/waitingWords';
import { HOST_ACCESS_REQUIRED } from '@/shared/types/accounts';
import { names, run, wordsIn } from './automations/automations';

it.each(SUPPORTED_LOCALES)('row, chat and automation say in the same words who can start something on the computer ($code)', ({ code }) => {
  const words = wordsIn(code);
  const sentence = words.t('people.app.host');
  expect(mcpRefusalText({ errorCode: HOST_ACCESS_REQUIRED }, words.t)).toBe(sentence);
  expect(endedWords({ lastError: { message: 'raw', code: HOST_ACCESS_REQUIRED, errorClass: 'unknown' }, source: 'chat' }, { ...words, locale: code })?.title).toBe(sentence);
  expect(runState(run('1', { status: 'error', reason: { kind: 'host-only' } }), words, names).detail).toBe(sentence);
});
