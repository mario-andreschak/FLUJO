import { act, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider, useI18n } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY, type SupportedLocale } from '@/frontend/i18n/locales';
import { wordsIn } from '@/frontend/i18n/messages';
import { answerOf } from '../../helpers/browserParts';

jest.mock('@/frontend/i18n/loadedWords', () => jest.requireActual('../../../src/frontend/i18n/loadedWords'));

const SETTINGS = { en: 'Settings', de: 'Einstellungen', es: 'Configuración', 'zh-CN': '设置', fr: 'Paramètres' } as const;

let answer: (locale: SupportedLocale) => Promise<Response>;
const asked: string[] = [];
let choose: (locale: SupportedLocale) => void;
const seen: string[] = [];

function Page() {
  const { t, setLocale, chosenLocale } = useI18n();
  choose = setLocale;
  seen.push(t('settings.title'));
  return <main data-chosen={chosenLocale}>{t('settings.title')}</main>;
}

const show = () => render(<I18nProvider fallback={<p>opening</p>}><Page /></I18nProvider>);

beforeEach(() => {
  asked.length = 0;
  seen.length = 0;
  localStorage.clear();
  answer = async locale => answerOf(wordsIn(locale));
  global.fetch = jest.fn(async (address: string) => {
    const locale = /words\/([\w-]+)\.json/.exec(address)![1] as SupportedLocale;
    asked.push(locale);
    return answer(locale);
  }) as unknown as typeof fetch;
});

it('shows the opening until the words of the person are here, and never another language or a key', async () => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  let arrive = () => {};
  answer = () => new Promise(resolve => { arrive = () => resolve(answerOf(wordsIn('de'))); });
  show();
  expect(screen.getByText('opening')).toBeInTheDocument();
  expect(asked).toEqual(['de']);
  await act(async () => arrive());
  expect(await screen.findByText(SETTINGS.de)).toBeInTheDocument();
  expect(new Set(seen)).toEqual(new Set([SETTINGS.de]));
  expect(document.documentElement.lang).toBe('de');
});

it('keeps the language it has while the line is cut, and switches when it is back', async () => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  show();
  await screen.findByText(SETTINGS.de);
  answer = async () => { throw new TypeError('Failed to fetch'); };
  act(() => choose('zh-CN'));
  await waitFor(() => expect(asked.filter(locale => locale === 'zh-CN')).toHaveLength(1));
  expect(screen.getByText(SETTINGS.de)).toHaveAttribute('data-chosen', 'zh-CN');
  expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-CN');

  answer = async locale => answerOf(wordsIn(locale));
  act(() => { window.dispatchEvent(new Event('online')); });
  expect(await screen.findByText(SETTINGS['zh-CN'])).toBeInTheDocument();
  expect(new Set(seen)).toEqual(new Set([SETTINGS.de, SETTINGS['zh-CN']]));
});

it('asks again by itself when FLUJO does not answer', async () => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'es');
  const answers = [answerOf(undefined, 503), answerOf(wordsIn('es'))];
  answer = async () => answers.shift()!;
  show();
  expect(await screen.findByText(SETTINGS.es, {}, { timeout: 5_000 })).toBeInTheDocument();
  expect(asked).toEqual(['es', 'es']);
});

it('follows a choice made in another tab', async () => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  show();
  await screen.findByText(SETTINGS.de);
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: LOCALE_STORAGE_KEY, newValue: 'fr' })); });
  expect(await screen.findByText(SETTINGS.fr)).toBeInTheDocument();
});

it('shows a word the newer FLUJO has no more in the language the page had', async () => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  show();
  await screen.findByText(SETTINGS.de);
  const { 'settings.title': _gone, ...others } = wordsIn('it');
  answer = async () => answerOf(others);
  act(() => choose('it'));
  await waitFor(() => expect(document.documentElement.lang).toBe('it'));
  expect(seen).not.toContain('settings.title');
});
