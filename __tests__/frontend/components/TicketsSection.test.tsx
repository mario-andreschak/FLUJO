/**
 * The tickets on Start (issue #379). A throw here takes the first page of the app down, so what the server answers is
 * treated as untrusted: `items` defaults to `[]`, `total` to the item count, and a malformed ticket still renders.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const listTickets = jest.fn();
const deleteTicket = jest.fn();
const updateTicket = jest.fn();
const createTicket = jest.fn();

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
    createTicket: (...args: unknown[]) => createTicket(...args),
  },
}));

jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({ t: (key: string, { count }: { count?: number } = {}) => count === undefined ? key : `${key} ${count}`, formatDay: String, formatDayAndTime: String }),
}));

jest.mock('@/frontend/components/ui/RichText', () => ({
  RichText: ({ text }: { text: string }) => {
    const React = jest.requireActual<typeof import('react')>('react');
    return React.createElement('div', { 'data-rich-text': '' }, text);
  },
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), verbose: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { TicketsSection, useOpenTickets } from '@/frontend/components/Tickets/TicketsSection';
import { installChangeStream } from '../../helpers/changeStream';

const onAsk = jest.fn();
const Tickets = ({ isKnownHere = true }: { isKnownHere?: boolean }) => <TicketsSection tickets={useOpenTickets()} isKnownHere={isKnownHere} onAsk={onAsk} />;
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
  installChangeStream();
  deleteTicket.mockResolvedValue({ undoId: 'undo-1' });
  restoreTrash.mockResolvedValue(undefined);
  createTicket.mockResolvedValue(ticket({ id: 'mine' }));
  listTrash.mockResolvedValue([]);
});

describe('TicketsSection', () => {
  it('opens the full list filtered to the label a link names (#1701: run history links to problem tickets)', async () => {
    window.history.replaceState(null, '', '/?tickets=problem-report');
    listTickets.mockResolvedValue({ items: [ticket({ labels: ['problem-report', 'credential'] })], total: 1, hasMore: false });
    try {
      await act(async () => { render(<Tickets />); });
      await waitFor(() => expect(listTickets).toHaveBeenCalledWith(expect.objectContaining({ label: 'problem-report' })));
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });

  it('shows the newest open ticket and how many the list has that opens, also those that are done', async () => {
    listTickets.mockImplementation(async ({ status }) => ({ items: [ticket()], total: status === 'open' ? 7 : 12, hasMore: true }));

    render(<Tickets />);

    await waitFor(() => expect(screen.getByText('Please review the deploy')).toBeInTheDocument());
    expect(listTickets).toHaveBeenCalledWith({ status: 'open', limit: 1 });
    expect(screen.getByRole('button', { name: 'tickets.section.seeAll 12' })).toBeInTheDocument();
  });

  it('shows no spinner or empty box while the first check is still running', async () => {
    let answer: (value: unknown) => void = () => undefined;
    listTickets.mockReturnValue(new Promise(resolve => { answer = resolve; }));

    const { container } = render(<Tickets />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    answer({ items: [ticket()], total: 1, hasMore: false });
    await waitFor(() => expect(screen.getByText('Please review the deploy')).toBeInTheDocument());
  });

  it('lets a person write a ticket when none exists yet', async () => {
    listTickets.mockResolvedValue({ items: [], total: 0, hasMore: false });

    render(<Tickets />);
    fireEvent.click(await screen.findByRole('button', { name: 'tickets.action.create' }));
    fireEvent.change(await screen.findByLabelText('tickets.form.title'), { target: { value: 'Pay the plumber' } });
    fireEvent.change(screen.getByLabelText('tickets.form.message'), { target: { value: 'On Friday' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.create' }));

    await waitFor(() => expect(createTicket).toHaveBeenCalledWith({ title: 'Pay the plumber', message: 'On Friday', source: 'person' }));
  });

  it('has nothing to say on the first visit, and no heading over nothing later', async () => {
    listTickets.mockResolvedValue({ items: [], total: 0, hasMore: false });
    const { container, rerender } = render(<Tickets isKnownHere={false} />);
    await waitFor(() => expect(listTrash).toHaveBeenCalled());
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
    rerender(<Tickets />);
    expect(screen.getByRole('button', { name: 'tickets.action.create' })).toBeInTheDocument();
    expect(screen.queryByText('tickets.section.title')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /seeAll/ })).not.toBeInTheDocument();
  });

  it.each([
    ['an undefined body', undefined],
    ['an empty object', {}],
    ['a null items field', { items: null, total: 3 }],
    ['a non-array items field', { items: 'nope', total: 'many' }],
  ])('tolerates a malformed list payload: %s', async (_label, payload) => {
    listTickets.mockResolvedValue(payload);

    const { container } = render(<Tickets />);

    // No throw, no crash of the surrounding dashboard.
    await waitFor(() => expect(listTickets).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).not.toContain('tickets.toast.loadFailed'));
  });

  it('renders a ticket that is missing its labels array', async () => {
    listTickets.mockResolvedValue({ items: [{ id: 'ticket-2', message: 'no labels here', status: 'open' }], total: 1 });

    render(<Tickets />);

    await waitFor(() => expect(screen.getByText('no labels here')).toBeInTheDocument());
  });

  it('moves a ticket to trash immediately and restores it with Undo', async () => {
    listTickets.mockResolvedValue({ items: [ticket()], total: 1, hasMore: false });
    render(<Tickets />);
    await waitFor(() => expect(screen.getByText('Please review the deploy')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'tickets.action.more' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'tickets.action.delete' }));
    await waitFor(() => expect(deleteTicket).toHaveBeenCalledWith('ticket-1'));
    fireEvent.click(await screen.findByText('ui.undo'));
    await waitFor(() => expect(restoreTrash).toHaveBeenCalledWith('undo-1'));
  });

  it('stays reachable without open tickets while deleted ones can be restored', async () => {
    listTickets.mockResolvedValue({ items: [], total: 0, hasMore: false });
    listTrash.mockResolvedValue([{ id: 'undo-1', kind: 'ticket', itemId: 'ticket-1', label: 'Review', deletedAt: 1, expiresAt: 2 }]);
    render(<Tickets />);
    fireEvent.click(await screen.findByLabelText('trash.more'));
    fireEvent.click(await screen.findByText('trash.recentlyDeleted'));
    expect(await screen.findByText('Review')).toBeInTheDocument();
    fireEvent.click(screen.getByText('trash.restore'));
    await waitFor(() => expect(restoreTrash).toHaveBeenCalledWith('undo-1'));
  });

  it('says so when tickets cannot be read now, and shows them as soon as they can', async () => {
    listTickets.mockRejectedValueOnce(new Error('boom')).mockResolvedValue({ items: [ticket()], total: 1, hasMore: false });
    render(<Tickets />);
    expect(await screen.findByText('tickets.toast.loadFailed')).toBeInTheDocument();
    fireEvent.focus(window);
    expect(await screen.findByText('Please review the deploy')).toBeInTheDocument();
    expect(screen.queryByText('tickets.toast.loadFailed')).not.toBeInTheDocument();
  });

  it('opens all tickets from an address without a label, also when none is open, and closes them to ask about one', async () => {
    window.history.replaceState(null, '', '/?tickets=');
    listTickets.mockImplementation(async ({ status }: { status?: string }) => status
      ? { items: [], total: 0, hasMore: false }
      : { items: [ticket({ status: 'done', conversationId: 'chat-1' })], total: 1, hasMore: false });
    try {
      render(<Tickets />);
      fireEvent.click(await screen.findByText('tickets.action.askFlujo'));
      expect(onAsk).toHaveBeenCalledWith(expect.any(File), 'chat-1');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });
});
