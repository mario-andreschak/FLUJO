/** @jest-environment ./jest.environment.jsdom.cjs */

import { fireEvent, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { closeBrowser, hoursAgo, menuOf, openBrowser, openPage, pass, serverWith } from './listPage';

jest.mock('next/navigation', () => jest.requireActual('./navigation'));

beforeEach(() => openBrowser());
afterEach(() => {
  jest.restoreAllMocks();
  closeBrowser();
});

const click = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await pass(); };

it('says of which automation a person hears no more, and does not hide when taking that back did not work', async () => {
  await openPage(serverWith({ id: 'Open invoices', createdAt: hoursAgo(1), source: 'schedule', plannedExecutionId: 'mail', automation: { tell: 'always', newest: 'Open invoices' } }));
  const update = jest.spyOn(plannedExecutionsService, 'update').mockResolvedValue({ success: true });
  await menuOf('Open invoices');
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Never' }));
  await pass();
  expect(update).toHaveBeenLastCalledWith('mail', { tell: 'never' });
  expect(screen.getByText('You no longer hear from “Open invoices”. It keeps running under Automations.')).toBeInTheDocument();

  update.mockResolvedValue({ success: false });
  await click('Undo');
  expect(update).toHaveBeenLastCalledWith('mail', { tell: 'always' });
  expect(screen.getByText('That could not be saved.')).toBeInTheDocument();
  update.mockResolvedValue({ success: true });
  await click('Undo');
  expect(update).toHaveBeenCalledTimes(3);
  expect(screen.queryByText('That could not be saved.')).not.toBeInTheDocument();
});
