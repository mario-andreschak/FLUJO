"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  formatDate as formatLocalizedDate,
  formatDay as formatLocalizedDay,
  formatDayAndTime as formatLocalizedDayAndTime,
  formatNearTime as formatLocalizedNearTime,
  formatList as formatLocalizedList,
  formatNumber as formatLocalizedNumber,
  formatRelative as formatLocalizedRelative,
  type HumanDateOptions,
  type NearTimeOptions,
  type TranslationValues,
} from '@/frontend/i18n/core';
import { bringWords, translate, translatePlural, watchWords, wordsOf, type Words } from '@/frontend/i18n/loadedWords';
import type { PluralTranslationKey, TranslationKey } from '@/frontend/i18n/messages';
import {
  DEFAULT_LOCALE,
  detectBrowserLocale,
  getLocaleInfo,
  LOCALE_STORAGE_KEY,
  resolveLocale,
  type LocaleInfo,
  type SupportedLocale,
} from '@/frontend/i18n/locales';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';

export interface I18nContextValue {
  locale: SupportedLocale;
  localeInfo: LocaleInfo;
  /** What the person chose. `locale` follows as soon as the words of this language are here. */
  chosenLocale: SupportedLocale;
  setLocale: (locale: SupportedLocale) => void;
  t: (key: TranslationKey, values?: TranslationValues) => string;
  tp: (key: PluralTranslationKey, count: number, values?: TranslationValues) => string;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
  formatDate: (value: Date | number | string, options?: Intl.DateTimeFormatOptions) => string;
  formatDay: (value: Date | number | string, options?: HumanDateOptions) => string;
  formatDayAndTime: (value: Date | number | string, options?: HumanDateOptions) => string;
  formatNearTime: (value: Date | number | string, options?: NearTimeOptions) => string;
  formatList: (values: Iterable<string>, options?: Intl.ListFormatOptions) => string;
  /** "yesterday", "in 2 hours" */
  formatRelative: (value: number, unit: Intl.RelativeTimeFormatUnit) => string;
}

const defaultValue: I18nContextValue = {
  locale: DEFAULT_LOCALE,
  localeInfo: getLocaleInfo(DEFAULT_LOCALE),
  chosenLocale: DEFAULT_LOCALE,
  setLocale: () => {},
  t: (key, values) => translate(DEFAULT_LOCALE, key, values),
  tp: (key, count, values) => translatePlural(DEFAULT_LOCALE, key, count, values),
  formatNumber: (value, options) => formatLocalizedNumber(DEFAULT_LOCALE, value, options),
  formatDate: (value, options) => formatLocalizedDate(DEFAULT_LOCALE, value, options),
  formatDay: (value, options) => formatLocalizedDay(DEFAULT_LOCALE, value, options),
  formatDayAndTime: (value, options) => formatLocalizedDayAndTime(DEFAULT_LOCALE, value, options),
  formatNearTime: (value, options) => formatLocalizedNearTime(DEFAULT_LOCALE, value, options),
  formatList: (values, options) => formatLocalizedList(DEFAULT_LOCALE, values, options),
  formatRelative: (value, unit) => formatLocalizedRelative(DEFAULT_LOCALE, value, unit),
};

const I18nContext = createContext<I18nContextValue>(defaultValue);

function initialBrowserLocale(): SupportedLocale {
  try {
    return resolveLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY)) ?? detectBrowserLocale();
  } catch {
    return detectBrowserLocale();
  }
}

/**
 * The page in the language of the person. Until its words are here there is the `fallback`, and while the words of
 * another language are on their way the page keeps the one it has.
 */
export function I18nProvider({ children, fallback = null }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const browserLocale = useBrowserValue<SupportedLocale | null>(initialBrowserLocale, null);
  const [newChoice, setLocaleState] = useState<SupportedLocale | null>(null);
  const chosenLocale = newChoice ?? browserLocale;
  const words = useSyncExternalStore(watchWords, () => chosenLocale && wordsOf(chosenLocale), () => null);
  const [shown, setShown] = useState<{ locale: SupportedLocale; words: Words } | null>(null);
  if (chosenLocale && words && (shown?.locale !== chosenLocale || shown.words !== words)) setShown({ locale: chosenLocale, words });
  const locale = shown?.locale;

  const setLocale = useCallback((nextLocale: SupportedLocale) => {
    setLocaleState(nextLocale);
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, nextLocale);
    } catch {
      // The UI can still change language when storage is blocked or unavailable.
    }
  }, []);

  useEffect(() => {
    if (chosenLocale && !words) bringWords(chosenLocale);
  }, [chosenLocale, words]);

  useEffect(() => {
    if (!locale) return;
    const info = getLocaleInfo(locale);
    document.documentElement.lang = info.languageTag;
    document.documentElement.dir = info.direction;
    document.documentElement.dataset.locale = locale;
  }, [locale]);

  useEffect(() => {
    const syncAcrossTabs = (event: StorageEvent) => {
      if (event.key !== LOCALE_STORAGE_KEY) return;
      setLocaleState(resolveLocale(event.newValue) ?? detectBrowserLocale());
    };
    window.addEventListener('storage', syncAcrossTabs);
    return () => window.removeEventListener('storage', syncAcrossTabs);
  }, []);

  const value = useMemo<I18nContextValue | null>(() => {
    if (!shown || !chosenLocale) return null;
    const { locale } = shown;
    return {
      locale,
      localeInfo: getLocaleInfo(locale),
      chosenLocale,
      setLocale,
      t: (key, values) => translate(locale, key, values),
      tp: (key, count, values) => translatePlural(locale, key, count, values),
      formatNumber: (number, options) => formatLocalizedNumber(locale, number, options),
      formatDate: (date, options) => formatLocalizedDate(locale, date, options),
      formatDay: (date, options) => formatLocalizedDay(locale, date, options),
      formatDayAndTime: (date, options) => formatLocalizedDayAndTime(locale, date, options),
      formatNearTime: (date, options) => formatLocalizedNearTime(locale, date, options),
      formatList: (values, options) => formatLocalizedList(locale, values, options),
      formatRelative: (value, unit) => formatLocalizedRelative(locale, value, unit),
    };
  }, [shown, chosenLocale, setLocale]);

  return value ? <I18nContext.Provider value={value}>{children}</I18nContext.Provider> : fallback;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export default I18nContext;
