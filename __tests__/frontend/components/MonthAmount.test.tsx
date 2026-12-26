import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MonthAmountNotice from '@/frontend/components/MonthAmountNotice';
import MonthAmountSettings from '@/frontend/components/Settings/MonthAmountSettings';
import type { MonthSpending } from '@/shared/types/monthAmount';

const mockRequest = jest.fn();
jest.mock('@/frontend/utils/request', () => ({
  ...jest.requireActual('@/frontend/utils/request'), request: (...args: unknown[]) => mockRequest(...args),
}));

const BERLIN = { usd: 20, timeZone: 'Europe/Berlin' };

/** A FLUJO that keeps the amount. */
async function show(part: React.ReactElement, saved: Partial<MonthSpending> = {}) {
  let spending: MonthSpending = { month: '2026-12', usd: 21.5, isForYou: true, ...saved };
  mockRequest.mockReset().mockImplementation(async (_address: string, method?: string, body?: { usd?: number | null; pausesAutomations?: true; isSeen?: true }) => {
    if (method === 'PUT') {
      const { usd, pausesAutomations, isSeen } = body!;
      spending = isSeen ? { ...spending, isNews: undefined } : { ...spending, amount: usd ? { ...BERLIN, usd, pausesAutomations } : undefined };
    }
    return spending;
  });
  await act(async () => { render(part); });
}
const sent = () => mockRequest.mock.calls.filter(([, method]) => method === 'PUT').map(([, , body]) => body);

it('keeps an amount per month, which stops nothing unless the person wants that', async () => {
  await show(<MonthAmountSettings />);
  const amount = screen.getByRole('textbox', { name: 'Tell me when a month costs more than' });
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  fireEvent.change(amount, { target: { value: 'a lot' } });
  fireEvent.blur(amount);
  expect(screen.getByText('Enter an amount, for example 20.')).toBeInTheDocument();
  expect(sent()).toEqual([]);
  fireEvent.change(amount, { target: { value: '7,50' } });
  fireEvent.blur(amount);
  await waitFor(() => expect(sent()).toEqual([expect.objectContaining({ usd: 7.5 })]));
  const pauses = await screen.findByRole('switch', { name: 'Pause automations then' });
  expect(pauses).not.toBeChecked();
  fireEvent.click(pauses);
  await waitFor(() => expect(sent()).toContainEqual(expect.objectContaining({ usd: 7.5, pausesAutomations: true })));
  await waitFor(() => expect(pauses).toBeChecked());
});

it('says once that the amount is spent, that everything goes on, and where to change it', async () => {
  await show(<MonthAmountNotice />, { amount: BERLIN, isNews: true });
  expect(screen.getByRole('status')).toHaveTextContent(/You have spent .*21\.50.* this month, as far as they say\. .*20.*Everything goes on\./);
  expect(screen.getByRole('link', { name: 'Change the amount' })).toHaveAttribute('href', '/settings?section=monthAmount');
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  expect(sent()).toEqual([expect.objectContaining({ isSeen: true })]);
});

it('says that automations rest when the person wanted that, and tells nobody else', async () => {
  await show(<MonthAmountNotice />, { amount: { ...BERLIN, pausesAutomations: true }, isNews: true });
  expect(screen.getByRole('status')).toHaveTextContent('Your automations rest until next month, as you wanted.');
});

it.each([{ isNews: undefined }, { isForYou: false }])('stays quiet with %j', async (saved) => {
  await show(<MonthAmountNotice />, { amount: BERLIN, isNews: true, ...saved });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
