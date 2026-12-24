/**
 * Dashboard tickets section (issue #379).
 *
 * Regression focus: the section renders on the app's home page, so ANY runtime
 * throw here takes the whole dashboard down (and took the HomeSetupJourney
 * suite with it, because its generic `fetch` stub answers `{}` for every
 * request). The list payload must therefore be treated as untrusted at runtime:
 * `items` defaults to `[]`, `total` to the item count, and a malformed ticket
 * record must render instead of throwing.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const listTickets = jest.fn();
const deleteTicket = jest.fn();
const updateTicket = jest.fn();

const restoreTrash = jest.fn();
const listTrash = jest.fn();
jest.mock('@/frontend/services/trash', () => ({
  trashService: {
    restore: (...args: unknown[]) => restoreTrash(...args),
    list: (...args: unknown[]) => listTrash(...args),
  },
}));

jest.mock('@/frontend/services/ticket', () => ({
  ticketService: {
    listTickets: (...args: unknown[]) => listTickets(...args),
    deleteTicket: (...args: unknown[]) => deleteTicket(...args),
    updateTicket: (...args: unknown[]) => updateTicket(...args),
  },
}));

jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({ t: (key: string) => key, formatDate: String }),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), verbose: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { TicketsSection } from '@/frontend/components/Tickets/TicketsSection';

const ticket = (overrides: Record<string, unknown> = {}) => ({
  id: 'ticket-1',
  message: 'Please review the deploy',
  labels: ['ops'],
  status: 'open',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  deleteTicket.mockResolvedValue({ undoId: 'undo-1' });
  restoreTrash.mockResolvedValue(undefined);
  listTrash.mockResolvedValue([]);
});

describe('TicketsSection', () => {
  it('opens the full list filtered to the label a link names (#1701: run history links to problem tickets)', async () => {
    window.history.replaceState(null, '', '/?tickets=problem-report');
    listTickets.mockResolvedValue({ items: [ticket({ labels: ['problem-report', 'credential'] })], total: 1, hasMore: false });
    try {
      render(<TicketsSection />);
      await waitFor(() => expect(listTickets).toHaveBeenCalledWith(expect.objectContaining({ label: 'problem-report' })));
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('asks for only the dashboard-sized slice of open tickets', async () => {
    listTickets.mockResolvedValue({ items: [ticket()], total: 1, hasMore: false });

    render(<TicketsSection />);

    await waitFor(() => expect(screen.getByText('Please review the deploy')).toBeInTheDocument());
    expect(listTickets).toHaveBeenCalledWith({ status: 'open', limit: 4 });
    expect(screen.getByText('tickets.section.title')).toBeInTheDocument();
  });

  it('shows no spinner or empty box while the first check is still running', async () => {
    let answer: (value: unknown) => void = () => undefined;
    listTickets.mockReturnValue(new Promise(resolve => { answer = resolve; }));

    const { container } = render(<TicketsSection />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    answer({ items: [ticket()], total: 1, hasMore: false });
    await waitFor(() => expect(screen.getByText('Please review the deploy')).toBeInTheDocument());
  });

  it('renders nothing once it knows there are no tickets', async () => {
    listTickets.mockResolvedValue({ items: [], total: 0, hasMore: false });

    const { container } = render(<TicketsSection />);

    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it.each([
    ['an undefined body', undefined],
    ['an empty object', {}],
    ['a null items field', { items: null, total: 3 }],
    ['a non-array items field', { items: 'nope', total: 'many' }],
  ])('tolerates a malformed list payload: %s', async (_label, payload) => {
    listTickets.mockResolvedValue(payload);

    const { container } = render(<TicketsSection />);

    // No throw, no crash of the surrounding dashboard.
    await waitFor(() => expect(listTickets).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).not.toContain('tickets.toast.loadFailed'));
  });

  it('renders a ticket that is missing its labels array', async () => {
    listTickets.mockResolvedValue({ items: [{ id: 'ticket-2', message: 'no labels here', status: 'open' }], total: 1 });

    render(<TicketsSection />);

    await waitFor(() => expect(screen.getByText('no labels here')).toBeInTheDocument());
  });

  it('moves a ticket to trash immediately and restores it with Undo', async () => {
    listTickets.mockResolvedValue({ items: [ticket()], total: 1, hasMore: false });
    render(<TicketsSection />);
    await waitFor(() => expect(screen.getByText('Please review the deploy')).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText('tickets.action.delete'));
    await waitFor(() => expect(deleteTicket).toHaveBeenCalledWith('ticket-1'));
    fireEvent.click(await screen.findByText('trash.undo'));
    await waitFor(() => expect(restoreTrash).toHaveBeenCalledWith('undo-1'));
  });

  it('stays reachable without open tickets while deleted ones can be restored', async () => {
    listTickets.mockResolvedValue({ items: [], total: 0, hasMore: false });
    listTrash.mockResolvedValue([{ id: 'undo-1', kind: 'ticket', itemId: 'ticket-1', label: 'Review', deletedAt: 1, expiresAt: 2 }]);
    render(<TicketsSection />);
    fireEvent.click(await screen.findByLabelText('trash.more'));
    fireEvent.click(await screen.findByText('trash.recentlyDeleted'));
    expect(await screen.findByText('Review')).toBeInTheDocument();
    fireEvent.click(screen.getByText('trash.restore'));
    await waitFor(() => expect(restoreTrash).toHaveBeenCalledWith('undo-1'));
  });

  it('shows a localized error and no stale list when loading fails', async () => {
    listTickets.mockRejectedValue(new Error('boom'));

    render(<TicketsSection />);

    await waitFor(() => expect(screen.getByText('tickets.toast.loadFailed')).toBeInTheDocument());
  });
});
