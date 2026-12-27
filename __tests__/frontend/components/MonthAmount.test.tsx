import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MonthAmountNotice from '@/frontend/components/MonthAmountNotice';
import MonthAmountSettings from '@/frontend/components/Settings/MonthAmountSettings';
import { todayIn } from '@/frontend/services/statistics';
import type { MonthSpending } from '@/shared/types/monthAmount';

jest.mock('next/navigation', () => jest.requireActual('./chatList/navigation'));

const mockRequest = jest.fn();
jest.mock('@/frontend/utils/request', () => ({
  ...jest.requireActual('@/frontend/utils/request'), request: (...args: unknown[]) => mockRequest(...args),
}));

const BERLIN = { usd: 20, timeZone: 'Europe/Berlin' };

/** A FLUJO that keeps the amount. */
async function show(part: React.ReactElement, saved: Partial<MonthSpending> = {}) {
  let spending: MonthSpending = { month: todayIn(BERLIN.timeZone).slice(0, 7), usd: 21.5, isForYou: true, ...saved };
  mockRequest.mockReset().mockImplementation(async (_address: string, method?: string, body?: { usd?: number | null; pausesAutomations?: true; isSeen?: true }) => {
    if (method === 'PUT') {
      const { usd, pausesAutomations, isSeen } = body!;
      spending = isSeen ? { ...spending, isNews: undefined } : { ...spending, amount: usd ? { ...BERLIN, usd, pausesAutomations } : undefined };
    }
    return spending;
  });
  let shown!: ReturnType<typeof render>;
  await act(async () => { shown = render(part); });
  return shown;
}
let pages = 0;
const nextPage = () => act(async () => window.history.pushState(null, '', `/page-${pages += 1}`));
beforeEach(() => window.localStorage.clear());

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
  await nextPage();
  expect(screen.getByRole('status')).toHaveTextContent(/You have spent .*21\.50.* this month, as far as they say\. .*20.*Everything goes on\./);
  expect(screen.getByRole('link', { name: 'Change the amount' })).toHaveAttribute('href', '/settings?section=monthAmount');
  fireEvent.click(screen.getByRole('button', { name: 'OK' }));
  await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  expect(sent()).toEqual([expect.objectContaining({ isSeen: true })]);
});

it('comes with a page and never into one that is being read', async () => {
  const { unmount } = await show(<MonthAmountNotice />, { amount: BERLIN, isNews: true });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  unmount();
  mockRequest.mockReturnValue(new Promise(() => {}));
  const { unmount: close } = render(<MonthAmountNotice />);
  expect(screen.getByRole('status')).toHaveTextContent(/21\.50/);
  close();
  await show(<MonthAmountNotice />, { amount: BERLIN });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  await nextPage();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});

it('says that automations rest when the person wanted that, and tells nobody else', async () => {
  await show(<MonthAmountNotice />, { amount: { ...BERLIN, pausesAutomations: true }, isNews: true });
  await nextPage();
  expect(screen.getByRole('status')).toHaveTextContent('Your automations rest until next month, as you wanted.');
});

it.each([{ isNews: undefined }, { isForYou: false }])('stays quiet with %j', async (saved) => {
  await show(<MonthAmountNotice />, { amount: BERLIN, isNews: true, ...saved });
  await nextPage();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
});
