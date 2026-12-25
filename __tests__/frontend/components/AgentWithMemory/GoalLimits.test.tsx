/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { fireEvent, screen, within } from '@testing-library/react';
import { LOCALE_STORAGE_KEY, SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import { catalogs } from '../../../helpers/catalogs';
import { openAgent, serve } from './agentPageHarness';

jest.mock('next/navigation', () => jest.requireActual('./addressBar').navigation);
jest.mock('next/link', () => jest.requireActual('./addressBar').linkModule);
jest.mock('@/frontend/components/shared/AllowanceBar', () => ({ __esModule: true, default: () => null }));

beforeEach(() => { jest.restoreAllMocks(); });
afterEach(() => { window.localStorage.clear(); });

it.each(SUPPORTED_LOCALES)('explains a limit that is not possible in $code and lets the person correct it', async ({ code }) => {
  window.localStorage.setItem(LOCALE_STORAGE_KEY, code);
  const words = catalogs[code];
  serve();
  await openAgent('?area=tasks');
  fireEvent.click((await screen.findAllByRole('button', { name: words['agentPage.goal.give'] }))[0]);
  const sheet = within(await screen.findByRole('dialog', { name: words['agentPage.goal.give'] }));
  fireEvent.change(sheet.getAllByRole('textbox')[0], { target: { value: 'Reach more people' } });
  const start = sheet.getByRole('button', { name: words['agentPage.goal.start'] });
  expect(start).toBeEnabled();
  fireEvent.click(sheet.getByRole('button', { name: words['ui.moreOptions'] }));

  for (const { label, problem, bad, good } of [
    { label: 'agentPage.goal.pause', problem: 'personas.goal.cadenceInvalid', bad: '604801', good: '60' },
    { label: 'agentPage.goal.perDay', problem: 'personas.goal.dailyLimitInvalid', bad: '1.5', good: '' },
    { label: 'agentPage.goal.atMost', problem: 'personas.goal.maxRoundsInvalid', bad: '0', good: '' },
  ] as const) {
    const field = sheet.getByRole('spinbutton', { name: words[label] });
    fireEvent.change(field, { target: { value: bad } });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(expect.stringContaining(words[problem]));
    expect(start).toBeDisabled();
    fireEvent.change(field, { target: { value: good } });
    expect(field).toHaveAttribute('aria-invalid', 'false');
    expect(start).toBeEnabled();
  }
});
