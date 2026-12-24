/** @jest-environment jsdom */

import { render, screen } from '@testing-library/react';
import CardPickerGrid from '@/frontend/components/shared/CardPickerGrid';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY, SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import { catalogs } from '@/frontend/i18n/messages';

beforeEach(() => window.localStorage.clear());

it.each(SUPPORTED_LOCALES)('says what is missing in a picker and how to repair it in $code', ({ code }) => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, code);
  render(<I18nProvider>
    <CardPickerGrid items={[{ key: 'missing', content: <div>Authored app</div>, missing: true, onRepair: jest.fn() }]} />
  </I18nProvider>);
  const catalog = catalogs[code];
  expect(screen.getByText(catalog['cardPicker.missing'])).toBeInTheDocument();
  expect(screen.getByRole('button', { name: catalog['cardPicker.repair'] })).toBeInTheDocument();
  expect(Object.hasOwn(catalog, 'cardPicker.missing')).toBe(true);
  expect(Object.hasOwn(catalog, 'cardPicker.repair')).toBe(true);
});
