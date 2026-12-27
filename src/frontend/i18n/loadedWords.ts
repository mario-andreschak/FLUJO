import { createAsking } from '@/frontend/chat/store/asking';
import { earlyAnswerOr } from '@/frontend/utils/earlyAnswers';
import { createTranslate } from './core';
import type { SupportedLocale } from './locales';
import { WORD_FILES } from './wordFiles';

export type Words = Readonly<Record<string, string>>;

const loaded = new Map<SupportedLocale, Words>();
const coming = new Map<SupportedLocale, Promise<void>>();
const watchers = new Set<() => void>();
const asking = createAsking();

/** After an update the words may miss one an open page still shows. Then the language it had before has it. */
export const wordOf = (locale: SupportedLocale, key: string): string | undefined =>
  loaded.get(locale)?.[key] ?? [...loaded.values()].find(words => key in words)?.[key];

export const { translate, translatePlural } = createTranslate(wordOf);

export const wordsOf = (locale: SupportedLocale): Words | undefined => loaded.get(locale);

export function watchWords(watcher: () => void): () => void {
  watchers.add(watcher);
  window.addEventListener('online', asking.wake);
  return () => {
    watchers.delete(watcher);
    if (watchers.size === 0) window.removeEventListener('online', asking.wake);
  };
}

async function read(locale: SupportedLocale): Promise<Words> {
  const address = WORD_FILES[locale];
  const response = await earlyAnswerOr(address, () => fetch(address));
  if (!response.ok) throw new Error(`The words of ${locale} could not be loaded (${response.status}).`);
  return await response.json() as Words;
}

/** Tries until the words of this language are here. */
export function bringWords(locale: SupportedLocale): void {
  if (loaded.has(locale) || coming.has(locale)) return;
  coming.set(locale, asking.until(() => read(locale), { isFinal: () => false }).then(words => {
    loaded.set(locale, words);
    coming.delete(locale);
    for (const watcher of watchers) watcher();
  }));
}
