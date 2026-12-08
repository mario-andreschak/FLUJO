/** @jest-environment jsdom */

import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import NotFound from '@/app/not-found';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { catalogs } from '@/frontend/i18n/messages';
import { LOCALE_STORAGE_KEY, type SupportedLocale } from '@/frontend/i18n/locales';

const locales: SupportedLocale[] = ['en', 'es', 'de', 'fr', 'it', 'pt', 'zh-CN'];

afterEach(() => window.localStorage.clear());

it.each(locales)('an unknown address says so in %s and leads back to the start page (#1509)', async (locale) => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  render(<I18nProvider><NotFound /></I18nProvider>);
  expect(await screen.findByRole('heading', { level: 1, name: catalogs[locale]['notFound.title'] })).toBeInTheDocument();
  expect(screen.getByText(catalogs[locale]['notFound.body'])).toBeInTheDocument();
  expect(screen.getByRole('link', { name: catalogs[locale]['notFound.home'] })).toHaveAttribute('href', '/');
});
